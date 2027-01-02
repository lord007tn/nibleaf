import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { auth } from '@nibleaf/auth/server';
import { createJob, QueueNames } from '@nibleaf/bullmq';
import { Prisma, prisma } from '@nibleaf/database';
import { type EmailLanguage, renderReaderInvitationEmail } from '@nibleaf/email';
import { createLogger } from '@nibleaf/logger';
import type {
  CreateAudienceBody,
  EmergencyRestoreBody,
  InviteReaderBody,
  InviteReadersBody,
  JwtAccessConfigBody,
  ProjectAccessModeBody,
  ReaderEmailDomainsBody,
  UpdateAudienceBody,
  UpdateReaderBody,
} from '@nibleaf/validators';
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { env } from '@/env';
import { badRequest, conflict, notFound } from '@/errors';
import { optionalSiteAccess } from '@/lib/access';
import type { HonoEnv } from '@/lib/hono/context';
import { assertPublicJwksUrl, claimAt, claimStrings, isJwtVerificationError, jwtReplayHash, verifyReaderJwt } from '@/lib/reader-jwt';
import { versionImporting } from './import-draft';

const log = createLogger({ module: 'reader-access' });

/**
 * Lock order. Every transaction that grants or revokes reader access takes row
 * locks in this order, so no two of them can deadlock:
 *
 *   project → JWT provider → access request → reader → invitations → sessions
 *
 * - JWT exchange: project (shared) → provider (shared, enabled = true) → reader →
 *   invitations and sessions on identity change → new session.
 * - Invitation activation: reader → invitation → new session.
 * - First sign-in through an allowed domain: project (shared, domain still
 *   allowed) → new reader; the session follows in its own transaction.
 * - Reader revocation: reader → invitations → sessions.
 * - Inviting a reader, new or again, and restoring one reader: project → reader →
 *   invitations → sessions. Inviting adds the new link last, in the same
 *   transaction. Approving an access request does the same, and answers the
 *   request after it locks the project: project → access request → reader → ….
 * - Sending an invitation again: project → reader (not revoked) → invitations →
 *   new link.
 * - Emergency revocation: provider (committed on its own), then project →
 *   provider → readers → invitations → sessions.
 * - Saving the JWT handoff: project → provider. Saving the allowed domains or
 *   the access requests setting updates the project row, so it takes the same
 *   lock. Each save lands before the emergency, which then turns it off, or
 *   after the emergency has committed.
 * - Restoring the readers of an emergency: project → readers → invitations →
 *   sessions.
 *
 * Everything that adds a reader or lifts a revocation locks the project first, so
 * an emergency either sees that reader and revokes it, or has already committed.
 *
 * Within one table, a revocation that updates several rows first locks them
 * with `ORDER BY "id" FOR UPDATE`, so two revocations over overlapping rows
 * acquire them in the same order. A revocation that still loses a deadlock or
 * write conflict is retried once.
 *
 * A grant writes conditionally on current state, and a revocation writes the
 * row a grant locks before it revokes sessions. Whichever commits first, the
 * revocation wins: either the grant's conditional write matches nothing, or the
 * revocation waits for the grant to commit and then revokes the new session.
 */
const INVITE_TTL_MS = 7 * 24 * 60 * 60_000;
const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60_000;
export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
export const newSecret = (): string => randomBytes(32).toString('base64url');
/** The stored identity of a JWT reader: its issuer and subject, kept apart so a
 *  subject that contains the issuer text can't collide with another reader.
 *  JSON keeps the pair unambiguous and is valid PostgreSQL text, which can't
 *  contain a NUL byte. */
export const jwtReaderIdentity = (issuer: string, subject: string): string => JSON.stringify([issuer, subject]);

/** The site session cookie. Readers and team members signed in on the site share it. */
const cookieName = (projectId: string): string => `nibleaf_reader_${projectId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
export const requestFingerprint = (ctx: Context<HonoEnv>) => ({
  ipHash: ctx.req.header('x-forwarded-for') ? sha256(ctx.req.header('x-forwarded-for') as string) : null,
  userAgentHash: ctx.req.header('user-agent') ? sha256(ctx.req.header('user-agent') as string) : null,
});

interface AuditEntry {
  projectId: string;
  action: string;
  readerId?: string | null;
  actorUserId?: string | null;
  metadata?: Record<string, unknown>;
  ipHash?: string | null;
}

const auditEntry = (data: AuditEntry) => ({
  projectId: data.projectId,
  action: data.action,
  readerId: data.readerId ?? null,
  actorUserId: data.actorUserId ?? null,
  metadata: data.metadata ? (data.metadata as Prisma.InputJsonValue) : undefined,
  ipHash: data.ipHash ?? null,
});

export const logAudit = (data: AuditEntry) => prisma.readerAuditLog.create({ data: auditEntry(data) }).catch(() => undefined);

const assertAudiences = async (projectId: string, audienceIds: string[], reason?: string): Promise<void> => {
  const unique = [...new Set(audienceIds)];
  const count = await prisma.audience.count({ where: { projectId, id: { in: unique } } });
  if (count !== unique.length) throw badRequest('One or more audiences do not belong to this site.', reason ? { reason } : undefined);
};

const pageGrants = async (projectId: string, pageIds: string[], db: Prisma.TransactionClient = prisma) => {
  const unique = [...new Set(pageIds)];
  if (unique.length === 0) return [{ projectId, pageId: null as string | null, scopeKey: 'SITE' }];
  const pages = await db.page.findMany({
    where: { projectId, id: { in: unique } },
    select: { branch: { select: { importStagingAt: true } } },
  });
  if (pages.length !== unique.length) throw badRequest('One or more pages do not belong to this site.');
  if (pages.some((page) => page.branch?.importStagingAt)) throw versionImporting();
  return unique.map((pageId) => ({ projectId, pageId, scopeKey: `PAGE:${pageId}` }));
};

export interface ViewerAccess {
  kind: 'public' | 'workspace' | 'reader';
  readerId?: string;
  /** null means every page; a Set means only those snapshot page ids. */
  allowedPageIds: Set<string> | null;
  /** Signed in on the site itself (its own cookie), so the site can offer Sign out. */
  siteSession?: boolean;
}

/** How long a site session may go unused before its last-seen time is refreshed. */
const SESSION_TOUCH_MS = 5 * 60_000;

/** A team member signed in on the site with an email code, while they are still a member. */
const siteMemberViewer = async (projectId: string, tokenHash: string): Promise<ViewerAccess | null> => {
  const session = await prisma.siteMemberSession.findFirst({
    where: { projectId, tokenHash, revokedAt: null, expiresAt: { gt: new Date() } },
    select: {
      id: true,
      userId: true,
      lastUsedAt: true,
      project: { select: { organizationId: true } },
      user: { select: { banned: true, suspendedAt: true } },
    },
  });
  // A suspended account loses site access with its existing sessions too.
  if (!session || session.user.banned || session.user.suspendedAt) return null;
  if (!(await optionalSiteAccess(session.userId, projectId))) return null;
  if (Date.now() - session.lastUsedAt.getTime() > SESSION_TOUCH_MS) {
    void prisma.siteMemberSession.update({ where: { id: session.id }, data: { lastUsedAt: new Date() } }).catch(() => undefined);
  }
  return { kind: 'workspace', allowedPageIds: null, siteSession: true };
};

const isSiteMemberSession = async (projectId: string, session: Awaited<ReturnType<typeof auth.api.getSession>>): Promise<boolean> =>
  session?.user?.id ? Boolean(await optionalSiteAccess(session.user.id, projectId)) : false;

/** Whether the request carries a dashboard session of a member of this site. */
export const isSiteMemberRequest = async (projectId: string, headers: Headers): Promise<boolean> =>
  isSiteMemberSession(projectId, await auth.api.getSession({ headers }).catch(() => null));

/** `isSiteMemberRequest`, but it throws when the session can't be looked up, for
 *  a caller that must not take that for "not a member". A visitor can't cause it:
 *  a malformed or unsigned cookie is no session (null), a session that is refused
 *  is a 4xx error, and only a cookie this server signed makes it read the
 *  database, whose failure is a 5xx (packages/auth/src/session-lookup.test.ts). */
export const isSiteMemberOrThrow = async (projectId: string, headers: Headers): Promise<boolean> =>
  isSiteMemberSession(
    projectId,
    await auth.api.getSession({ headers }).catch((error: { statusCode?: unknown }) => {
      if (typeof error?.statusCode === 'number' && error.statusCode < 500) return null;
      throw error;
    }),
  );

/** Central authorization boundary shared by pages, search, machine-readable
 * documents, changelog, assets, and metadata. A workspace member always retains
 * emergency/preview access to their own site. */
export const resolveViewerAccess = async (
  projectId: string,
  accessMode: 'PUBLIC' | 'WORKSPACE' | 'READERS',
  headers: Headers,
): Promise<ViewerAccess | null> => {
  if (accessMode === 'PUBLIC') return { kind: 'public', allowedPageIds: null };
  const rawCookie = headers.get('cookie') ?? '';
  const hasSiteCookie = new RegExp(`(?:^|;\\s*)${cookieName(projectId)}=`).test(rawCookie);
  // A dashboard member who also signed in on the site can still sign out of it there.
  if (await isSiteMemberRequest(projectId, headers))
    return { kind: 'workspace', allowedPageIds: null, ...(hasSiteCookie ? { siteSession: true } : {}) };

  const match = rawCookie.match(new RegExp(`(?:^|;\\s*)${cookieName(projectId)}=([^;]+)`));
  let token: string | null = null;
  try {
    token = match?.[1] ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
  if (!token) return null;
  const tokenHash = sha256(token);
  // A team member signed in on the site itself (a custom domain never sees the
  // dashboard session) reads in both private modes; readers only in READERS.
  const member = await siteMemberViewer(projectId, tokenHash);
  if (member) return member;
  if (accessMode === 'WORKSPACE') return null;

  const session = await prisma.readerSession.findFirst({
    where: { projectId, tokenHash, revokedAt: null, expiresAt: { gt: new Date() }, reader: { revokedAt: null, status: 'ACTIVE' } },
    select: {
      id: true,
      readerId: true,
      lastUsedAt: true,
      reader: { select: { audiences: { select: { audience: { select: { grants: { select: { pageId: true } } } } } } } },
    },
  });
  if (!session) return null;
  const grants = session.reader.audiences.flatMap((membership) => membership.audience.grants);
  if (Date.now() - session.lastUsedAt.getTime() > SESSION_TOUCH_MS) {
    void Promise.all([
      prisma.readerSession.update({ where: { id: session.id }, data: { lastUsedAt: new Date() } }),
      prisma.reader.update({ where: { id: session.readerId }, data: { lastSeenAt: new Date() } }),
    ]).catch(() => undefined);
  }
  return {
    kind: 'reader',
    readerId: session.readerId,
    siteSession: true,
    allowedPageIds: grants.some((grant) => grant.pageId === null) ? null : new Set(grants.flatMap((grant) => (grant.pageId ? [grant.pageId] : []))),
  };
};

export const setSessionCookie = (ctx: Context<HonoEnv>, projectId: string, token: string, expiresAt: Date): void => {
  setCookie(ctx, cookieName(projectId), token, {
    httpOnly: true,
    secure: env.APP_URL.startsWith('https://'),
    sameSite: 'Lax',
    path: '/',
    expires: expiresAt,
  });
  ctx.header('Cache-Control', 'private, no-store');
};

const emergencyRevocations = (client: Prisma.TransactionClient, projectId: string) =>
  client.readerAuditLog.findMany({ where: { projectId, action: 'EMERGENCY_REVOKE' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });

/** The stored status of a reader an emergency revoked. It names the emergency's
 *  log entry, so the readers it can restore are exactly the ones it revoked:
 *  revoking, restoring or inviting one of them by hand replaces the status.
 *  Access never depends on it; `revokedAt` decides. */
const EMERGENCY_STATUS = 'REVOKED:';
const emergencyStatus = (emergencyId: string): string => `${EMERGENCY_STATUS}${emergencyId}`;

/** The reader as the dashboard knows it: INVITED, ACTIVE or REVOKED. */
const withPlainStatus = <T extends { status: string }>(reader: T): T =>
  reader.status.startsWith(EMERGENCY_STATUS) ? { ...reader, status: 'REVOKED' } : reader;

/** The latest emergency that still has readers to restore, and how many. */
const latestRestorable = <T extends { id: string }>(emergencies: readonly T[], readersByStatus: ReadonlyMap<string, number>) => {
  for (const entry of emergencies) {
    const readers = readersByStatus.get(emergencyStatus(entry.id));
    if (readers) return { entry, readers };
  }
  return null;
};

export const listReaderAccess = async (projectId: string) => {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { accessMode: true, readerEmailDomains: true, readerAccessRequests: true },
  });
  if (!project) throw notFound('project', { id: projectId });
  const [readers, audiences, jwt, recentAudit, emergencies, accessRequests] = await Promise.all([
    prisma.reader.findMany({
      where: { projectId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        email: true,
        name: true,
        status: true,
        activatedAt: true,
        revokedAt: true,
        lastSeenAt: true,
        createdAt: true,
        audiences: { select: { audience: { select: { id: true, name: true } } } },
        invitations: { where: { revokedAt: null, acceptedAt: null, deliveryFailedAt: { not: null } }, select: { id: true }, take: 1 },
        _count: { select: { sessions: { where: { revokedAt: null, expiresAt: { gt: new Date() } } } } },
      },
    }),
    prisma.audience.findMany({
      where: { projectId },
      orderBy: { name: 'asc' },
      include: { grants: { select: { pageId: true } }, _count: { select: { readers: true } } },
    }),
    prisma.jwtAccessProvider.findUnique({ where: { projectId } }),
    prisma.readerAuditLog.findMany({ where: { projectId }, orderBy: { createdAt: 'desc' }, take: 100 }),
    emergencyRevocations(prisma, projectId),
    prisma.readerAccessRequest.findMany({
      where: { projectId, status: 'PENDING' },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: { id: true, email: true, name: true, note: true, createdAt: true },
    }),
  ]);
  const readersByStatus = new Map<string, number>();
  for (const { status } of readers) readersByStatus.set(status, (readersByStatus.get(status) ?? 0) + 1);
  const restorable = latestRestorable(emergencies, readersByStatus);
  const recent = new Set(recentAudit.map((entry) => entry.id));
  return {
    accessMode: project.accessMode,
    readerEmailDomains: project.readerEmailDomains,
    readerAccessRequests: project.readerAccessRequests,
    accessRequests,
    readers: readers.map(({ invitations, ...reader }) => ({ ...withPlainStatus(reader), invitationDeliveryFailed: invitations.length > 0 })),
    audiences,
    jwt,
    // An emergency revocation's entry says what it turned off, so it stays
    // listed however many entries follow it.
    audit: [...recentAudit, ...emergencies.filter((entry) => !recent.has(entry.id))],
    // What "Restore readers" would restore now. The request sends it back, so
    // nothing is restored that wasn't reviewed.
    restorableEmergency: restorable ? { id: restorable.entry.id, createdAt: restorable.entry.createdAt, readers: restorable.readers } : null,
  };
};

export const setProjectAccessMode = async (projectId: string, actorUserId: string, body: ProjectAccessModeBody) => {
  const project = await prisma.project.update({ where: { id: projectId }, data: { accessMode: body.mode }, select: { accessMode: true } });
  const deployment = await prisma.deployment.findFirst({
    where: { projectId, status: 'READY' },
    orderBy: { version: 'desc' },
    select: { id: true },
  });
  if (deployment) {
    // Search payload visibility is server-derived. Re-upsert the immutable
    // deployment after an access-mode change so the hybrid index converges to
    // the new gate; until it does, a visibility mismatch fails closed.
    await createJob(
      QueueNames.SEARCH,
      { name: 'index-deployment', data: { projectId, deploymentId: deployment.id } },
      { jobId: `search-access-${projectId}-${deployment.id}-${body.mode.toLowerCase()}` },
    ).catch(() => undefined);
  }
  await logAudit({ projectId, actorUserId, action: 'ACCESS_MODE_CHANGED', metadata: { mode: body.mode } });
  return project;
};

export const createAudience = async (projectId: string, actorUserId: string, body: CreateAudienceBody) => {
  const grants = await pageGrants(projectId, body.pageIds ?? []);
  const audience = await prisma.audience.create({
    data: { projectId, name: body.name, description: body.description, grants: { create: grants } },
    include: { grants: true },
  });
  await logAudit({ projectId, actorUserId, action: 'AUDIENCE_CREATED', metadata: { audienceId: audience.id } });
  return audience;
};

export const updateAudience = async (projectId: string, audienceId: string, actorUserId: string, body: UpdateAudienceBody) => {
  const existing = await prisma.audience.findFirst({ where: { id: audienceId, projectId } });
  if (!existing) throw notFound('audience', { id: audienceId });
  const audience = await prisma.$transaction(async (tx) => {
    await lockProject(tx, projectId);
    const grants = body.pageIds ? await pageGrants(projectId, body.pageIds, tx) : null;
    if (grants) {
      await tx.audienceGrant.deleteMany({ where: { audienceId, projectId } });
    }
    return tx.audience.update({
      where: { id: audienceId },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(grants ? { grants: { create: grants } } : {}),
      },
      include: { grants: true },
    });
  });
  await logAudit({ projectId, actorUserId, action: 'AUDIENCE_UPDATED', metadata: { audienceId } });
  return audience;
};

export const deleteAudience = async (projectId: string, audienceId: string, actorUserId: string) => {
  const result = await prisma.audience.deleteMany({ where: { id: audienceId, projectId } });
  if (!result.count) throw notFound('audience', { id: audienceId });
  await logAudit({ projectId, actorUserId, action: 'AUDIENCE_DELETED', metadata: { audienceId } });
  return { id: audienceId };
};

/** The audience that grants the whole site, created the first time a reader is
 *  invited without choosing pages. Owners never need to set up audiences first. */
export const ensureSiteAudience = async (projectId: string): Promise<string> => {
  const find = () =>
    prisma.audience.findFirst({
      where: { projectId, grants: { some: { scopeKey: 'SITE' } } },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
  const existing = await find();
  if (existing) return existing.id;
  for (const name of ['Everyone', 'Everyone (whole site)']) {
    try {
      const created = await prisma.audience.create({
        data: { projectId, name, grants: { create: [{ projectId, pageId: null, scopeKey: 'SITE' }] } },
        select: { id: true },
      });
      return created.id;
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'P2002') throw error;
      // Taken: by a concurrent invite creating the same audience, or by a page-scoped one.
      const raced = await find();
      if (raced) return raced.id;
    }
  }
  const fallback = await prisma.audience.create({
    data: { projectId, name: `Everyone ${randomBytes(3).toString('hex')}`, grants: { create: [{ projectId, pageId: null, scopeKey: 'SITE' }] } },
    select: { id: true },
  });
  return fallback.id;
};

/** What went wrong, without the error's message: it can quote the job, which holds the raw link. */
const failureName = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : error instanceof Error ? error.name : 'unknown';
};

/** A new invitation link and its email, before anything is stored: if this fails, nothing has changed. */
const prepareInvitation = async (projectId: string, language?: EmailLanguage) => {
  const token = newSecret();
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { name: true, domains: { where: { verified: true, isPrimary: true }, take: 1, select: { domain: true } } },
  });
  // Set the reader cookie on the same host that will serve the docs. Host-only
  // cookies intentionally never span unrelated customer domains.
  const readerOrigin = project?.domains[0]?.domain ? `https://${project.domains[0].domain}` : env.APP_URL;
  const activationUrl = `${readerOrigin}/api/public/reader-access/activate?token=${encodeURIComponent(token)}`;
  const message = await renderReaderInvitationEmail({
    activationUrl,
    days: 7,
    projectName: project?.name ?? 'private documentation',
    language,
  });
  return { token, activationUrl, message };
};
type PreparedInvitation = Awaited<ReturnType<typeof prepareInvitation>>;

/** Store the link. Call it last in a transaction that holds the project and the
 *  reader and has ended the reader's earlier unused links. */
const createInvitation = (tx: Prisma.TransactionClient, projectId: string, readerId: string, actorUserId: string, { token }: PreparedInvitation) =>
  tx.readerInvitation.create({
    data: { projectId, readerId, tokenHash: sha256(token), expiresAt: new Date(Date.now() + INVITE_TTL_MS), createdById: actorUserId },
    select: { id: true, expiresAt: true },
  });

/** Queue the email of a link that is already committed. When that fails the
 *  link stays valid until it expires or another is sent, and the caller must
 *  tell the Admin (`delivery`). */
const deliverInvitation = async (
  projectId: string,
  actorUserId: string,
  reader: { id: string; email: string },
  invitation: { id: string; expiresAt: Date },
  { activationUrl, message }: PreparedInvitation,
) => {
  let delivery: 'queued' | 'failed' = 'queued';
  try {
    await createJob(QueueNames.EMAIL, { name: 'send-email', data: { to: reader.email, ...message, readerInvitationId: invitation.id } });
  } catch (error) {
    delivery = 'failed';
    await prisma.readerInvitation
      .updateMany({ where: { id: invitation.id, projectId }, data: { deliveryFailedAt: new Date() } })
      .catch(() => log.warn({ projectId }, 'Could not record invitation delivery'));
    log.warn({ projectId, reason: failureName(error) }, 'Reader invitation email could not be queued');
  }
  await logAudit({ projectId, readerId: reader.id, actorUserId, action: 'READER_INVITED' });
  return { invitation, activationUrl, delivery };
};

export const inviteReader = async (
  projectId: string,
  actorUserId: string,
  body: InviteReaderBody,
  language?: EmailLanguage,
  /** Runs in the same transaction, once the project is locked: what must be saved only together with the invitation. */
  together?: (tx: Prisma.TransactionClient) => Promise<void>,
) => {
  const audienceIds = body.audienceIds?.length ? [...new Set(body.audienceIds)] : [await ensureSiteAudience(projectId)];
  await assertAudiences(projectId, audienceIds);
  // Inviting someone again starts their access over: the sessions and links they
  // had end here, so accepting never brings an earlier device back. The new link
  // is created with them, so a failure leaves the reader's access as it was.
  const prepared = await prepareInvitation(projectId, language);
  const { reader, invitation } = await withConflictRetry(() =>
    prisma.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      await together?.(tx);
      const invited = await tx.reader.upsert({
        where: { projectId_email: { projectId, email: body.email } },
        create: {
          projectId,
          email: body.email,
          name: body.name,
          audiences: { create: audienceIds.map((audienceId) => ({ audienceId })) },
        },
        update: {
          name: body.name,
          status: 'INVITED',
          revokedAt: null,
          audiences: { deleteMany: {}, create: audienceIds.map((audienceId) => ({ audienceId })) },
        },
      });
      await endReaderAccess(tx, projectId, invited.id, new Date());
      return { reader: invited, invitation: await createInvitation(tx, projectId, invited.id, actorUserId, prepared) };
    }, SWEEP_TRANSACTION),
  );
  const sent = await deliverInvitation(projectId, actorUserId, { id: reader.id, email: body.email }, invitation, prepared);
  return { reader, ...sent };
};

/** Invite several readers at once (the dashboard's comma/newline-separated field). */
export const inviteReaders = async (projectId: string, actorUserId: string, body: InviteReadersBody, language?: EmailLanguage) => {
  const audienceIds = body.audienceIds?.length ? [...new Set(body.audienceIds)] : [await ensureSiteAudience(projectId)];
  await assertAudiences(projectId, audienceIds);
  const readers: Array<{ id: string; email: string | null }> = [];
  /** Invited, but the email could not be queued. */
  const notQueued: string[] = [];
  const emails = [...new Set(body.emails)];
  for (const email of emails) {
    try {
      const { reader, delivery } = await inviteReader(projectId, actorUserId, { email, audienceIds }, language);
      readers.push({ id: reader.id, email: reader.email });
      if (delivery === 'failed') notQueued.push(email);
    } catch (error) {
      // Nobody was invited: a plain failure. Otherwise stop here, and say who was and who wasn't.
      if (readers.length === 0) throw error;
      log.warn({ projectId, reason: failureName(error) }, 'Reader invitations stopped part way');
      break;
    }
  }
  return { invited: readers.length, readers, notQueued, notInvited: emails.slice(readers.length) };
};

/** Email an invited or active reader a new invitation link, keeping their access as it is. */
export const resendReaderInvitation = async (projectId: string, readerId: string, actorUserId: string, language?: EmailLanguage) => {
  const prepared = await prepareInvitation(projectId, language);
  const { email, invitation } = await withConflictRetry(() =>
    prisma.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      // Held to the end, so a revocation either is seen here or ends the new link too.
      const [reader] = await tx.$queryRaw<Array<{ email: string | null; revokedAt: Date | null }>>`
        SELECT "email", "revokedAt" FROM "reader" WHERE "id" = ${readerId} AND "projectId" = ${projectId} FOR UPDATE`;
      if (!reader) throw notFound('reader', { id: readerId });
      if (reader.revokedAt) throw badRequest('This reader was revoked. Invite them again to restore access.', { reason: 'reader_revoked' });
      if (!reader.email)
        throw badRequest('This reader signs in through your portal and has no email address to invite.', { reason: 'reader_without_email' });
      await endUnusedInvitations(tx, projectId, readerId, new Date());
      return { email: reader.email, invitation: await createInvitation(tx, projectId, readerId, actorUserId, prepared) };
    }, SWEEP_TRANSACTION),
  );
  return deliverInvitation(projectId, actorUserId, { id: readerId, email }, invitation, prepared);
};

/** Email domains whose addresses can sign in to an Invited readers site without an invitation. */
export const setReaderEmailDomains = async (projectId: string, actorUserId: string, body: ReaderEmailDomainsBody) => {
  const domains = [...new Set(body.domains)].sort();
  // Updating the project row takes the lock an emergency revocation holds.
  const project = await prisma.project.update({
    where: { id: projectId },
    data: { readerEmailDomains: domains },
    select: { readerEmailDomains: true },
  });
  await logAudit({ projectId, actorUserId, action: 'EMAIL_DOMAINS_UPDATED', metadata: { domains } });
  return { domains: project.readerEmailDomains };
};

export const updateReader = async (projectId: string, readerId: string, actorUserId: string, body: UpdateReaderBody) => {
  const existing = await prisma.reader.findFirst({ where: { id: readerId, projectId } });
  if (!existing) throw notFound('reader', { id: readerId });
  if (body.audienceIds) await assertAudiences(projectId, body.audienceIds);
  const reader = await prisma.reader.update({
    where: { id: readerId },
    data: {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.audienceIds ? { audiences: { deleteMany: {}, create: [...new Set(body.audienceIds)].map((audienceId) => ({ audienceId })) } } : {}),
    },
  });
  await logAudit({ projectId, readerId, actorUserId, action: 'READER_UPDATED' });
  return withPlainStatus(reader);
};

/**
 * A transaction PostgreSQL rolled back as a deadlock victim (40P01) or for a
 * serialization failure (40001). The pg driver adapter reports both as a
 * transaction write conflict, which Prisma raises as P2034.
 */
export const isRetryableConflict = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'P2034';

/** Revocation sweeps can touch every session of a project: allow them time. */
const SWEEP_TRANSACTION = { timeout: 60_000, maxWait: 10_000 } as const;

/** Run a revocation transaction, retrying it once after a deadlock or write conflict. */
const withConflictRetry = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    if (!isRetryableConflict(error)) throw error;
    return run();
  }
};

/** Take the lock an emergency revocation holds. Call it first in a transaction
 *  that changes who can read the site (see the top of this file). */
const lockProject = (tx: Prisma.TransactionClient, projectId: string) =>
  tx.$queryRaw`SELECT "id" FROM "project" WHERE "id" = ${projectId} FOR NO KEY UPDATE`;

/** End one reader's unused invitations, rows locked by id. Call it holding the
 *  reader row, in the same transaction. The row locks return only a count. */
const endUnusedInvitations = async (tx: Prisma.TransactionClient, projectId: string, readerId: string, now: Date): Promise<void> => {
  await tx.$queryRaw`
    SELECT count(*)::int AS "locked" FROM (
      SELECT 1 FROM "reader_invitation"
      WHERE "projectId" = ${projectId} AND "readerId" = ${readerId} AND "acceptedAt" IS NULL AND "revokedAt" IS NULL
      ORDER BY "id" FOR UPDATE
    ) AS "locked_rows"`;
  await tx.readerInvitation.updateMany({ where: { projectId, readerId, acceptedAt: null, revokedAt: null }, data: { revokedAt: now } });
};

/** End one reader's unused invitations and sessions. Call it after writing the
 *  reader row, in the same transaction. Lock order: invitations → sessions, rows
 *  by id (see the top of this file). */
const endReaderAccess = async (tx: Prisma.TransactionClient, projectId: string, readerId: string, now: Date): Promise<void> => {
  await endUnusedInvitations(tx, projectId, readerId, now);
  await tx.$queryRaw`
    SELECT count(*)::int AS "locked" FROM (
      SELECT 1 FROM "reader_session"
      WHERE "projectId" = ${projectId} AND "readerId" = ${readerId} AND "revokedAt" IS NULL
      ORDER BY "id" FOR UPDATE
    ) AS "locked_rows"`;
  await tx.readerSession.updateMany({ where: { projectId, readerId, revokedAt: null }, data: { revokedAt: now } });
};

export const revokeReader = async (projectId: string, readerId: string, actorUserId: string) => {
  const reader = await prisma.reader.findFirst({ where: { id: readerId, projectId } });
  if (!reader) throw notFound('reader', { id: readerId });
  // Lock order: reader → invitations → sessions (see the top of this file).
  await withConflictRetry(() =>
    prisma.$transaction(async (tx) => {
      const now = new Date();
      await tx.reader.update({ where: { id: readerId }, data: { status: 'REVOKED', revokedAt: now } });
      await endReaderAccess(tx, projectId, readerId, now);
    }, SWEEP_TRANSACTION),
  );
  await logAudit({ projectId, readerId, actorUserId, action: 'READER_REVOKED' });
  return { id: readerId };
};

/**
 * Stop every reader from reading the site until an Admin lets them back in.
 * Every reader is revoked, which every way in respects (invitation, email code,
 * portal), and the ways in that need no invitation are turned off: allowed
 * domains, access requests and the JWT handoff. The team isn't affected. The
 * audit entry keeps what was turned off, so an Admin can restore it.
 */
export const emergencyRevoke = async (projectId: string, actorUserId: string) => {
  // Lock order: project → provider → readers → invitations → sessions, rows by
  // id (see the top of this file). The sweep turns the JWT handoff off under
  // the project lock, and that is what counts. Turning it off here first only
  // stops new portal sign-ins at once, while the sweep waits or runs; if the
  // sweep fails, a later save can turn it on again. An activation holding an
  // invitation row commits before the invitation fence proceeds, so the session
  // it issued is visible to, and revoked by, the sweep.
  const providers = await withConflictRetry(() =>
    prisma.jwtAccessProvider.updateMany({ where: { projectId, enabled: true }, data: { enabled: false } }),
  );
  return withConflictRetry(() =>
    prisma.$transaction(async (tx) => {
      const now = new Date();
      // A first sign-in through an allowed domain holds this row while it adds
      // the reader, so that reader is visible to the sweep below.
      const [before] = await tx.$queryRaw<Array<{ readerEmailDomains: string[]; readerAccessRequests: boolean }>>`
        SELECT "readerEmailDomains", "readerAccessRequests" FROM "project" WHERE "id" = ${projectId} FOR NO KEY UPDATE`;
      if (!before) throw notFound('project', { id: projectId });
      await tx.project.update({ where: { id: projectId }, data: { readerEmailDomains: [], readerAccessRequests: false } });
      // Again, under the lock every save of the handoff takes: one may have
      // turned it back on since the disable above.
      const reenabled = await tx.jwtAccessProvider.updateMany({ where: { projectId, enabled: true }, data: { enabled: false } });
      await tx.$queryRaw`
        SELECT count(*)::int AS "locked" FROM (
          SELECT 1 FROM "reader" WHERE "projectId" = ${projectId} AND "revokedAt" IS NULL ORDER BY "id" FOR UPDATE
        ) AS "locked_rows"`;
      // Readers revoked earlier keep their own status, so restoring the emergency leaves them out.
      const emergencyId = randomUUID();
      const readers = await tx.reader.updateMany({
        where: { projectId, revokedAt: null },
        data: { status: emergencyStatus(emergencyId), revokedAt: now },
      });
      await tx.$queryRaw`
        SELECT count(*)::int AS "locked" FROM (
          SELECT 1 FROM "reader_invitation"
          WHERE "projectId" = ${projectId} AND "acceptedAt" IS NULL AND "revokedAt" IS NULL
          ORDER BY "id" FOR UPDATE
        ) AS "locked_rows"`;
      const fencedInvitations = await tx.readerInvitation.updateMany({
        where: { projectId, acceptedAt: null, revokedAt: null },
        data: { revokedAt: now },
      });
      await tx.$queryRaw`
        SELECT count(*)::int AS "locked" FROM (
          SELECT 1 FROM "reader_session" WHERE "projectId" = ${projectId} AND "revokedAt" IS NULL ORDER BY "id" FOR UPDATE
        ) AS "locked_rows"`;
      const revokedSessions = await tx.readerSession.updateMany({ where: { projectId, revokedAt: null }, data: { revokedAt: now } });
      const result = {
        readers: readers.count,
        sessions: revokedSessions.count,
        invitations: fencedInvitations.count,
        emailDomains: before.readerEmailDomains,
        accessRequestsDisabled: before.readerAccessRequests,
        jwtDisabled: providers.count + reenabled.count > 0,
      };
      // Written with the sweep, not after it: this is the only record of the
      // domains, and the readers' status points at it. Emergencies are listed
      // and restored by time, so each is saved later than the one before it. The
      // project lock lets only one be saved at a time.
      const previous = await tx.readerAuditLog.findFirst({
        where: { projectId, action: 'EMERGENCY_REVOKE' },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      });
      const createdAt = new Date(Math.max(Date.now(), previous ? previous.createdAt.getTime() + 1 : 0));
      await tx.readerAuditLog.create({
        data: { id: emergencyId, createdAt, ...auditEntry({ projectId, actorUserId, action: 'EMERGENCY_REVOKE', metadata: result }) },
      });
      return result;
    }, SWEEP_TRANSACTION),
  );
};

/** Let one revoked reader sign in again, with the audiences they have now. No
 *  earlier session comes back. */
export const restoreReader = async (projectId: string, readerId: string, actorUserId: string) => {
  await withConflictRetry(() =>
    prisma.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      const { count } = await tx.reader.updateMany({
        where: { id: readerId, projectId, revokedAt: { not: null } },
        data: { status: 'INVITED', revokedAt: null },
      });
      if (!count) throw notFound('revoked reader', { id: readerId });
      await endReaderAccess(tx, projectId, readerId, new Date());
      await tx.readerAuditLog.create({ data: auditEntry({ projectId, readerId, actorUserId, action: 'READER_RESTORED' }) });
    }, SWEEP_TRANSACTION),
  );
  return { id: readerId };
};

/** Restore the readers of the latest emergency that still has some, and only if
 *  it is the one the Admin reviewed, with as many readers. An emergency's
 *  readers can only become fewer, so the same count means the same readers.
 *  Any unused link or session they still have ends, as when one reader is
 *  restored. What else the emergency turned off stays off. */
export const restoreEmergencyRevokedReaders = (projectId: string, actorUserId: string, reviewed: EmergencyRestoreBody) =>
  withConflictRetry(() =>
    prisma.$transaction(async (tx) => {
      // Lock order: project → readers → invitations → sessions. The project lock keeps out a new emergency.
      await lockProject(tx, projectId);
      const locked = await tx.$queryRaw<Array<{ status: string; readers: number }>>`
        SELECT "status", count(*)::int AS "readers" FROM (
          SELECT "status" FROM "reader"
          WHERE "projectId" = ${projectId} AND starts_with("status", ${EMERGENCY_STATUS})
          ORDER BY "id" FOR UPDATE
        ) AS "locked_rows" GROUP BY "status"`;
      const latest = latestRestorable(await emergencyRevocations(tx, projectId), new Map(locked.map(({ status, readers }) => [status, readers])));
      if (latest?.entry.id !== reviewed.emergencyId || latest.readers !== reviewed.readers)
        throw conflict('The readers to restore have changed. Review them again.', { reason: 'emergency_changed' });
      // Their rows are locked above; the status still says which they are.
      const status = emergencyStatus(reviewed.emergencyId);
      const now = new Date();
      await tx.$queryRaw`
        SELECT count(*)::int AS "locked" FROM (
          SELECT 1 FROM "reader_invitation"
          WHERE "projectId" = ${projectId} AND "acceptedAt" IS NULL AND "revokedAt" IS NULL
            AND "readerId" IN (SELECT "id" FROM "reader" WHERE "projectId" = ${projectId} AND "status" = ${status})
          ORDER BY "id" FOR UPDATE
        ) AS "locked_rows"`;
      await tx.readerInvitation.updateMany({
        where: { projectId, acceptedAt: null, revokedAt: null, reader: { status } },
        data: { revokedAt: now },
      });
      await tx.$queryRaw`
        SELECT count(*)::int AS "locked" FROM (
          SELECT 1 FROM "reader_session"
          WHERE "projectId" = ${projectId} AND "revokedAt" IS NULL
            AND "readerId" IN (SELECT "id" FROM "reader" WHERE "projectId" = ${projectId} AND "status" = ${status})
          ORDER BY "id" FOR UPDATE
        ) AS "locked_rows"`;
      await tx.readerSession.updateMany({ where: { projectId, revokedAt: null, reader: { status } }, data: { revokedAt: now } });
      const { count } = await tx.reader.updateMany({ where: { projectId, status }, data: { status: 'INVITED', revokedAt: null } });
      await tx.readerAuditLog.create({
        data: auditEntry({ projectId, actorUserId, action: 'READERS_RESTORED', metadata: { readers: count, emergencyId: reviewed.emergencyId } }),
      });
      return { readers: count };
    }, SWEEP_TRANSACTION),
  );

export const configureJwtAccess = async (projectId: string, actorUserId: string, body: JwtAccessConfigBody) => {
  await assertAudiences(projectId, Object.values(body.claimMapping));
  if (body.jwksUrl) {
    await assertPublicJwksUrl(body.jwksUrl).catch(() => {
      throw badRequest('JWKS URL must resolve to a public HTTPS endpoint.');
    });
  }
  const settings = {
    ...body,
    publicJwks: body.publicJwks ? (body.publicJwks as Prisma.InputJsonValue) : Prisma.JsonNull,
    jwksUrl: body.jwksUrl ?? null,
  };
  // Lock order: project → provider. An emergency revocation holds the project,
  // so this save can't turn the handoff back on in the middle of one.
  const jwt = await prisma.$transaction(async (tx) => {
    await lockProject(tx, projectId);
    return tx.jwtAccessProvider.upsert({ where: { projectId }, create: { projectId, ...settings }, update: settings });
  }, SWEEP_TRANSACTION);
  await logAudit({ projectId, actorUserId, action: 'JWT_CONFIGURATION_UPDATED', metadata: { enabled: body.enabled, issuer: body.issuer } });
  return jwt;
};

/** Who a verified assertion is and what it lets them read, or the refusal. The
 *  exchange and the dashboard's test share it, so they can't disagree. */
const jwtReader = async (
  projectId: string,
  configuration: { issuer: string; subjectClaim: string; emailClaim: string; groupsClaim: string; claimMapping: Prisma.JsonValue },
  payload: Awaited<ReturnType<typeof verifyReaderJwt>>,
) => {
  // A Map holds only the names that were saved; a plain object also answers to
  // names every object has, such as `constructor`.
  const mapping = new Map(Object.entries((configuration.claimMapping ?? {}) as Record<string, string>));
  const groups = claimStrings(claimAt(payload, configuration.groupsClaim));
  const audienceIds = [...new Set(groups.flatMap((group) => mapping.get(group) || []))];
  if (audienceIds.length === 0) throw badRequest('The JWT claims do not map to an authorized audience.', { reason: 'jwt_no_audience' });
  await assertAudiences(projectId, audienceIds, 'jwt_no_audience');
  const subject = String(claimAt(payload, configuration.subjectClaim) ?? payload.sub ?? '');
  if (!subject) throw badRequest('The JWT subject claim is missing.');
  const externalSubject = jwtReaderIdentity(configuration.issuer, subject);
  const rawEmail = claimAt(payload, configuration.emailClaim);
  const email = typeof rawEmail === 'string' && rawEmail.includes('@') ? rawEmail.trim().toLowerCase().slice(0, 320) : null;
  // Subject and email are each unique on a site, so at most two readers match.
  const identity = { projectId, OR: [{ externalSubject }, ...(email ? [{ email }] : [])] };
  return { audienceIds, externalSubject, email, identity };
};

/** The reader an assertion is about, if the site has one already. When its
 *  subject and its email belong to two different readers it is about neither,
 *  and must be refused: `ambiguous`. */
type ReaderMatch = { id: string; revokedAt: Date | null; externalSubject: string | null; email: string | null };
const matchReader = (readers: ReaderMatch[]) => ({ existing: readers[0], ambiguous: readers.length > 1, readers });

// Match only the rows locked by this statement. A later insert takes the
// existing unique-conflict retry path, which acquires the locks again.
const lockMatchingReaders = async (tx: Prisma.TransactionClient, projectId: string, externalSubject: string, email: string | null) =>
  matchReader(
    await tx.$queryRaw<ReaderMatch[]>`
    SELECT "id", "revokedAt", "externalSubject", "email" FROM "reader"
    WHERE "projectId" = ${projectId} AND ("externalSubject" = ${externalSubject} OR "email" = ${email})
    ORDER BY "id" FOR UPDATE`,
  );

/** Validate the sample against the saved settings without consuming it. */
const checkedAssertion = async (projectId: string, token: string) => {
  const configuration = await prisma.jwtAccessProvider.findUnique({ where: { projectId } });
  if (!configuration) throw notFound('JWT reader access');
  let payload: Awaited<ReturnType<typeof verifyReaderJwt>>;
  try {
    payload = await verifyReaderJwt(token, configuration);
  } catch {
    throw badRequest('The JWT assertion is invalid or expired.');
  }
  const used = await prisma.jwtReplay.findUnique({
    where: { projectId_jtiHash: { projectId, jtiHash: jwtReplayHash(configuration.issuer, payload.jti as string) } },
    select: { id: true },
  });
  if (used) throw conflict('This JWT assertion has already been used.', { reason: 'jwt_used' });
  return { configuration, ...(await jwtReader(projectId, configuration, payload)) };
};

export const unlinkPortalSubject = async (projectId: string, readerId: string, actorUserId: string, token: string) => {
  const { configuration, externalSubject, email } = await checkedAssertion(projectId, token);
  return withConflictRetry(() =>
    prisma.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      const current = await tx.jwtAccessProvider.findUnique({ where: { projectId } });
      if (current?.id !== configuration.id || current.updatedAt.getTime() !== configuration.updatedAt.getTime())
        throw conflict('Test the token again.');
      const { ambiguous, readers } = await lockMatchingReaders(tx, projectId, externalSubject, email);
      if (!ambiguous || readers.some((r) => r.revokedAt) || !readers.some((r) => r.id === readerId && r.externalSubject === externalSubject))
        throw conflict('Test the token again.');
      await tx.reader.update({ where: { id: readerId }, data: { externalSubject: null } });
      await endReaderAccess(tx, projectId, readerId, new Date());
      await tx.readerAuditLog.create({
        data: auditEntry({ projectId, readerId, actorUserId, action: 'PORTAL_SUBJECT_UNLINKED', metadata: { field: 'subject' } }),
      });
      return { readerId };
    }, SWEEP_TRANSACTION),
  );
};

export const testJwtAccess = async (projectId: string, token: string) => {
  const { configuration, audienceIds, identity, externalSubject, email } = await checkedAssertion(projectId, token);
  const { existing, ambiguous, readers } = matchReader(
    await prisma.reader.findMany({ where: identity, select: { id: true, revokedAt: true, externalSubject: true, email: true } }),
  );
  const subjectReader = readers.find((r) => r.externalSubject === externalSubject);
  const revoked = readers.find((r) => r.revokedAt);
  if (ambiguous)
    throw badRequest('The JWT subject and email belong to two different readers.', {
      reason: 'jwt_two_readers',
      readerId: subjectReader?.id,
      readerEmail: subjectReader?.email,
      targetEmail: email,
      revokedReader: revoked?.email ?? revoked?.id,
    });
  if (existing?.revokedAt) throw badRequest('This reader identity has been revoked.', { reason: 'jwt_reader_revoked' });
  const audiences = await prisma.audience.findMany({
    where: { projectId, id: { in: audienceIds } },
    orderBy: { name: 'asc' },
    select: { id: true, name: true },
  });
  // The settings are tested before the handoff is turned on; until then the
  // exchange refuses every token, and the caller must not call this accepted.
  return { enabled: configuration.enabled, audiences };
};

export const activateReaderInvitation = async (ctx: Context<HonoEnv>, token: string) => {
  const invitation = await prisma.readerInvitation.findUnique({
    where: { tokenHash: sha256(token) },
    include: { reader: true },
  });
  if (!invitation || invitation.acceptedAt || invitation.revokedAt || invitation.expiresAt <= new Date() || invitation.reader.revokedAt) {
    throw notFound('reader invitation');
  }
  const now = new Date();
  const sessionToken = newSecret();
  const expiresAt = new Date(now.getTime() + DEFAULT_SESSION_TTL_MS);
  // Activation is one transaction whose every write is conditional on current
  // state, so a revocation always wins. Lock order: reader → invitation →
  // session (see the top of this file). A concurrent revocation either commits
  // first (the conditional update then matches nothing) or waits for this
  // commit and then revokes the session created here. Activation never clears
  // revokedAt.
  await prisma.$transaction(async (tx) => {
    const activated = await tx.reader.updateMany({
      where: { id: invitation.readerId, projectId: invitation.projectId, revokedAt: null },
      data: { status: 'ACTIVE', activatedAt: now },
    });
    if (activated.count !== 1) throw notFound('reader invitation');
    const accepted = await tx.readerInvitation.updateMany({
      where: { id: invitation.id, acceptedAt: null, revokedAt: null, expiresAt: { gt: now } },
      data: { acceptedAt: now },
    });
    if (accepted.count !== 1) throw conflict('This reader invitation has already been used.');
    await tx.readerSession.create({
      data: {
        projectId: invitation.projectId,
        readerId: invitation.readerId,
        tokenHash: sha256(sessionToken),
        source: 'INVITATION',
        expiresAt,
        ...requestFingerprint(ctx),
      },
    });
  });
  setSessionCookie(ctx, invitation.projectId, sessionToken, expiresAt);
  await logAudit({
    projectId: invitation.projectId,
    readerId: invitation.readerId,
    action: 'INVITATION_ACTIVATED',
    ipHash: requestFingerprint(ctx).ipHash,
  });
  return invitation.projectId;
};

export const jwtReaderHandoff = async (ctx: Context<HonoEnv>, projectId: string, token: string) => {
  const configuration = await prisma.jwtAccessProvider.findUnique({ where: { projectId } });
  if (!configuration?.enabled) throw notFound('JWT reader access');
  let payload: Awaited<ReturnType<typeof verifyReaderJwt>>;
  try {
    payload = await verifyReaderJwt(token, configuration);
  } catch (error) {
    await logAudit({
      projectId,
      action: 'JWT_REJECTED',
      metadata: { reason: isJwtVerificationError(error) ? 'verification' : 'invalid' },
      ipHash: requestFingerprint(ctx).ipHash,
    });
    throw badRequest('The JWT assertion is invalid or expired.');
  }
  const jti = payload.jti as string;
  try {
    await prisma.jwtReplay.create({
      data: { projectId, jtiHash: jwtReplayHash(configuration.issuer, jti), expiresAt: new Date((payload.exp as number) * 1000) },
    });
  } catch {
    throw conflict('This JWT assertion has already been used.');
  }
  void prisma.jwtReplay.deleteMany({ where: { expiresAt: { lt: new Date() } } }).catch(() => undefined);

  const { audienceIds, externalSubject, email } = await jwtReader(projectId, configuration, payload);
  const rawName = claimAt(payload, configuration.nameClaim);
  const name = typeof rawName === 'string' ? rawName.trim().slice(0, 120) || null : null;
  // Merge an invited email identity with its first SSO handoff instead of
  // creating a duplicate. An explicit per-reader revocation is sticky: SSO
  // cannot silently reactivate that identity; an admin must re-invite it.
  const sessionToken = newSecret();
  const expiresAt = new Date(Date.now() + configuration.sessionTtlMinutes * 60_000);
  const fingerprint = requestFingerprint(ctx);
  // The exchange is one transaction. Lock order: project → provider → reader →
  // invitations → sessions (see the top of this file). After the project it takes a shared
  // lock on the provider row while it is still enabled, so an emergency
  // revocation either commits first (no enabled row: the exchange fails) or
  // waits for this commit and then revokes the session created here. The locked
  // row must also be the configuration the assertion was verified against: any
  // change to it (keys, claim mapping, issuer) fails the exchange.
  // PostgreSQL aborts the transaction on a unique violation. Repeat just
  // the exchange once, including both locks and the ambiguity check.
  const exchange = () =>
    prisma.$transaction(async (tx) => {
      // Shared, so exchanges don't wait for each other.
      await tx.$queryRaw`SELECT "id" FROM "project" WHERE "id" = ${projectId} FOR SHARE`;
      const [enabled] = await tx.$queryRaw<Array<{ id: string; updatedAt: Date }>>`
      SELECT "id", "updatedAt" FROM "jwt_access_provider" WHERE "projectId" = ${projectId} AND "enabled" = true FOR SHARE`;
      if (!enabled) throw notFound('JWT reader access');
      if (enabled.id !== configuration.id || new Date(enabled.updatedAt).getTime() !== configuration.updatedAt.getTime()) {
        throw conflict('The JWT reader access configuration changed during sign-in. Sign in again.');
      }
      const now = new Date();
      const { existing, ambiguous } = await lockMatchingReaders(tx, projectId, externalSubject, email);
      if (ambiguous) return null;
      if (existing?.revokedAt) throw badRequest('This reader identity has been revoked.');
      let id: string;
      if (existing) {
        const activated = await tx.reader.updateMany({
          where: { id: existing.id, projectId, revokedAt: null },
          data: { externalSubject, email: email ?? existing.email, name, status: 'ACTIVE', activatedAt: now },
        });
        if (activated.count !== 1) throw badRequest('This reader identity has been revoked.');
        await tx.reader.update({
          where: { id: existing.id },
          data: { audiences: { deleteMany: {}, create: audienceIds.map((audienceId) => ({ audienceId })) } },
        });
        if (existing.externalSubject !== externalSubject || (email !== null && existing.email !== email))
          await endReaderAccess(tx, projectId, existing.id, now);
        id = existing.id;
      } else {
        const created = await tx.reader.create({
          data: {
            projectId,
            externalSubject,
            email,
            name,
            status: 'ACTIVE',
            activatedAt: now,
            audiences: { create: audienceIds.map((audienceId) => ({ audienceId })) },
          },
          select: { id: true },
        });
        id = created.id;
      }
      await tx.readerSession.create({
        data: { projectId, readerId: id, tokenHash: sha256(sessionToken), source: 'JWT', expiresAt, ...fingerprint },
      });
      return id;
    });
  const isReaderConflict = (error: unknown) => {
    const failure = error as Prisma.PrismaClientKnownRequestError;
    return failure?.code === 'P2002' && failure.meta?.modelName === 'Reader';
  };
  let reason = 'two_readers';
  const readerId = await exchange()
    .catch((error: unknown) => {
      if (!isReaderConflict(error)) throw error;
      return exchange();
    })
    .catch((retryError: unknown) => {
      if (!isReaderConflict(retryError)) throw retryError;
      reason = 'reader_conflict';
      return null;
    });
  if (!readerId) {
    // The caller learns nothing about who is on the site; Test JWT tells an Admin why.
    await logAudit({ projectId, action: 'JWT_REJECTED', metadata: { reason }, ipHash: fingerprint.ipHash });
    throw badRequest('The JWT assertion is invalid or expired.');
  }
  setSessionCookie(ctx, projectId, sessionToken, expiresAt);
  await logAudit({ projectId, readerId, action: 'JWT_SESSION_CREATED', ipHash: fingerprint.ipHash });
  return { readerId, expiresIn: configuration.sessionTtlMinutes * 60 };
};

export const logoutReader = async (ctx: Context<HonoEnv>, projectId: string) => {
  const token = getCookie(ctx, cookieName(projectId));
  if (token) {
    const where = { projectId, tokenHash: sha256(token), revokedAt: null };
    const revokedAt = new Date();
    await Promise.all([
      prisma.readerSession.updateMany({ where, data: { revokedAt } }),
      prisma.siteMemberSession.updateMany({ where, data: { revokedAt } }),
    ]);
  }
  deleteCookie(ctx, cookieName(projectId), { path: '/' });
  ctx.header('Cache-Control', 'private, no-store');
  return { ok: true };
};
