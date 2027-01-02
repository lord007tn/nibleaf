import { randomBytes } from 'node:crypto';
import { assignDefaultUsagePlan, Prisma, prisma } from '@nibleaf/database';
import { slugify } from '@nibleaf/shared';
import { addonDefinitions, defaultProjectAddonProvisioning, projectConfigWithAddons } from '@nibleaf/shared/addons';
import { isProjectHostnameAllowed, projectSystemHosts } from '@nibleaf/shared/project-hostname';
import { env } from '@/env';
import { AppError, notFound } from '@/errors';
import { type AdminListInput, adminSitePage } from '@/lib/admin-lists';
import { publicGitFailure } from './git/failure';
import { inviteMember } from './members';
import { invalidateOrganizationPublishedConfig, invalidatePublishedSiteAccess } from './sites';
import { getProjectUsage } from './usage';
import { parseWorkspaceMetadata } from './workspace';

const MAX_PROJECT_SLUG_LENGTH = 63;
const INTERNAL_DELIVERY_EVENT_TYPES = ['publish_delivery_backfilled', 'publish_announced'];

type InviteOrganizationInput = {
  organizationName: string;
  siteName: string;
  ownerEmail: string;
  siteSlug?: string;
  description?: string;
  delivery: 'email' | 'link';
};

/** A free address for an admin-provisioned site. A reserved one (a site named
 *  "Docs", or a configured system host) is skipped for its numbered form, so
 *  the new owner's General settings can save it (P0-DASH-001). */
export async function uniqueAdminProjectSlug(desired: string): Promise<string> {
  const systemHosts = projectSystemHosts(env);
  const base = (slugify(desired) || 'documentation').slice(0, MAX_PROJECT_SLUG_LENGTH).replace(/-+$/g, '') || 'documentation';
  // Like starter-site allocation, try short numbered names before random ones.
  // Every candidate must leave both the site and its organization address free.
  for (let index = 0; index < 104; index++) {
    const suffix = index === 0 ? '' : index < 100 ? `-${index + 1}` : `-${randomBytes(4).toString('hex')}`;
    const candidate = `${base.slice(0, MAX_PROJECT_SLUG_LENGTH - suffix.length).replace(/-+$/g, '')}${suffix}`;
    if (!isProjectHostnameAllowed(candidate, systemHosts)) continue;
    const [project, organization, handle] = await Promise.all([
      prisma.project.findUnique({ where: { slug: candidate }, select: { id: true } }),
      prisma.organization.findUnique({ where: { slug: `org-${candidate}` }, select: { id: true } }),
      prisma.organizationHandle.findUnique({ where: { slug: `org-${candidate}` }, select: { slug: true } }),
    ]);
    if (!project && !organization && !handle) {
      return candidate;
    }
  }
  throw new AppError({ code: 'database:conflict', message: 'Could not allocate a free site address.', details: { reason: 'slug_taken' } });
}

function isAdminAddressCollision(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return false;
  const model = error.meta?.modelName;
  const target = error.meta?.target;
  if (model !== 'Organization' && model !== 'OrganizationHandle' && model !== 'Project') return false;
  if (target !== undefined) return Array.isArray(target) && target.length === 1 && target[0] === 'slug';
  // Prisma's PostgreSQL driver adapter reports the exact table/index instead
  // of `target`, including handle failures nested in organization.create.
  const adapter = error.meta?.driverAdapterError as
    | { cause?: { kind?: unknown; originalCode?: unknown; table?: unknown; constraint?: { index?: unknown } } }
    | undefined;
  const cause = adapter?.cause;
  if (cause?.kind !== 'UniqueConstraintViolation' || cause.originalCode !== '23505') return false;
  if (model === 'Project') return cause.table === 'project' && cause.constraint?.index === 'project_slug_key';
  return (
    (model === 'Organization' && cause.table === 'organization' && cause.constraint?.index === 'organization_slug_key') ||
    (cause.table === 'organization_handle' && cause.constraint?.index === 'organization_handle_pkey')
  );
}

/** Create a site's organization boundary and invite its first owner. The admin
 * remains a platform operator, not a hidden workspace member. */
export async function inviteOrganizationOwner(adminUserId: string, input: InviteOrganizationInput) {
  const ownerEmail = input.ownerEmail.trim().toLowerCase();
  const createWithAvailableAddress = async () => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const slug = await uniqueAdminProjectSlug(input.siteSlug || input.siteName);
      try {
        return await prisma.$transaction(async (tx) => {
          const organization = await tx.organization.create({
            data: { name: input.organizationName.trim(), slug: `org-${slug}`, handles: { create: { slug: `org-${slug}`, current: true } } },
          });
          await assignDefaultUsagePlan(tx, organization.id);
          // Project.dataTenantId gets an independent cuid from the Prisma default (§3).
          const project = await tx.project.create({
            data: {
              organizationId: organization.id,
              name: input.siteName.trim(),
              slug,
              ...(input.description?.trim() ? { description: input.description.trim() } : {}),
              config: projectConfigWithAddons(
                {},
                addonDefinitions.map((definition) => ({ key: definition.id, enabled: definition.defaultEnabled, config: definition.defaultConfig })),
              ) as Prisma.InputJsonValue,
            },
          });
          const defaultAddons = defaultProjectAddonProvisioning(project.id, adminUserId);
          await tx.projectAddon.createMany({
            data: defaultAddons.addons.map((addon) => ({ ...addon, config: addon.config as Prisma.InputJsonValue })),
          });
          await tx.projectAddonAuditEvent.createMany({
            data: defaultAddons.auditEvents.map((event) => ({ ...event, nextConfig: event.nextConfig as Prisma.InputJsonValue })),
          });
          await tx.language.create({
            data: { projectId: project.id, code: 'en', label: 'English', direction: 'LTR', isDefault: true, position: 0 },
          });
          await tx.branch.create({ data: { projectId: project.id, name: 'main', isDefault: true }, select: { id: true } });
          return { organization, project };
        });
      } catch (error) {
        // The whole creation has rolled back, including the organization that
        // is written before the site. Never retry another unique constraint.
        if (!isAdminAddressCollision(error)) throw error;
      }
    }
    throw new AppError({ code: 'database:conflict', message: 'Could not allocate a free site address.', details: { reason: 'slug_taken' } });
  };
  const created = await createWithAvailableAddress();
  // The transaction assigned the organization's plan: no website may keep stale add-ons.
  await invalidateOrganizationPublishedConfig(created.organization.id);

  try {
    // `bootstrapOwner`: the one sanctioned owner-invitation — this org was
    // created empty above, so accepting it yields exactly one owner.
    const invitation = await inviteMember(
      created.organization.id,
      adminUserId,
      'owner',
      { email: ownerEmail, role: 'owner' },
      { sendEmail: input.delivery === 'email', bootstrapOwner: true },
    );
    return {
      organizationId: created.organization.id,
      projectId: created.project.id,
      invitationId: invitation.id,
      ownerEmail,
      slug: created.project.slug,
      invitationUrl: `${env.APP_URL}/accept-invite/${invitation.id}`,
      delivery: input.delivery,
    };
  } catch (error) {
    // Avoid leaving an ownerless site if invitation creation fails.
    await prisma
      .$transaction(async (tx) => {
        await tx.project.delete({ where: { id: created.project.id } });
        await tx.organization.delete({ where: { id: created.organization.id } });
      })
      .catch(() => undefined);
    throw error;
  }
}

/** Platform-wide counts + recent activity for the admin overview screen. */
export async function getAdminOverview() {
  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const [
    users,
    admins,
    sites,
    deployments,
    ready,
    recentUsers,
    verifiedUsers,
    suspendedUsers,
    failedDeployments24h,
    activeDeployments,
    domains,
    healthyDomains,
    domainIssues,
    takenDownSites,
    expiredOwnerInvites,
    failedExports7d,
    gitIssues,
    signupDaily,
  ] = await Promise.all([
    prisma.user.count(),
    prisma.user.count({ where: { role: 'admin' } }),
    prisma.project.count(),
    prisma.deployment.count(),
    prisma.deployment.count({ where: { status: 'READY' } }),
    prisma.user.count({ where: { createdAt: { gte: weekAgo } } }),
    prisma.user.count({ where: { emailVerified: true } }),
    prisma.user.count({ where: { suspendedAt: { not: null } } }),
    prisma.deployment.count({ where: { status: 'FAILED', createdAt: { gte: dayAgo } } }),
    prisma.deployment.count({ where: { status: { in: ['PENDING', 'BUILDING'] } } }),
    prisma.domain.count(),
    prisma.domain.count({ where: { dnsStatus: 'VERIFIED', sslStatus: 'ACTIVE' } }),
    prisma.domain.count({ where: { OR: [{ dnsStatus: 'ERROR' }, { sslStatus: 'ERROR' }] } }),
    prisma.project.count({ where: { takedownAt: { not: null } } }),
    prisma.invitation.count({ where: { kind: 'bootstrap_owner', status: 'pending', expiresAt: { lt: new Date() } } }),
    prisma.exportJob.count({ where: { status: 'FAILED', createdAt: { gte: weekAgo } } }),
    prisma.gitConnection.count({ where: { lastSyncStatus: { in: ['FAILED', 'CONFLICT'] } } }),
    prisma.$queryRaw<
      Array<{ date: string; signups: bigint }>
    >`SELECT to_char("createdAt", 'YYYY-MM-DD') AS date, count(*) AS signups FROM "user" WHERE "createdAt" >= NOW() - interval '15 days' GROUP BY 1 ORDER BY 1`,
  ]);
  return {
    signupDaily: signupDaily.map((row) => ({ date: row.date, signups: Number(row.signups) })),
    users,
    admins,
    sites,
    deployments,
    publishedDeployments: ready,
    recentUsers,
    verifiedUsers,
    suspendedUsers,
    failedDeployments24h,
    activeDeployments,
    domains,
    healthyDomains,
    domainIssues,
    takenDownSites,
    expiredOwnerInvites,
    failedExports7d,
    gitIssues,
  };
}

/** Every user on the instance, newest first, with workspace-membership count. */
export async function listAdminUsers(input: AdminListInput = {}) {
  const { search = '', filter = 'all', cursor } = input;
  const where: Prisma.UserWhereInput = {
    ...(search ? { OR: [{ name: { contains: search, mode: 'insensitive' } }, { email: { contains: search, mode: 'insensitive' } }] } : {}),
    ...(filter === 'active'
      ? { suspendedAt: null }
      : filter === 'unverified'
        ? { emailVerified: false }
        : filter === 'suspended'
          ? { suspendedAt: { not: null } }
          : filter === 'admin'
            ? { role: 'admin' }
            : {}),
  };
  const total = await prisma.user.count({ where });
  const now = new Date();
  const users = await prisma.user.findMany({
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      emailVerified: true,
      suspendedAt: true,
      createdAt: true,
      accounts: { select: { providerId: true } },
      sessions: { orderBy: { updatedAt: 'desc' }, take: 1, select: { updatedAt: true } },
      _count: { select: { members: true, sessions: { where: { expiresAt: { gt: now } } } } },
    },
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    take: 51,
  });
  return {
    total,
    nextCursor: users.length > 50 ? (users[49]?.id ?? null) : null,
    items: users.slice(0, 50).map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      role: u.role,
      emailVerified: u.emailVerified,
      suspendedAt: u.suspendedAt?.toISOString() ?? null,
      workspaces: u._count.members,
      providers: [...new Set(u.accounts.map((account) => account.providerId))].sort(),
      activeSessions: u._count.sessions,
      lastActiveAt: u.sessions[0]?.updatedAt.toISOString() ?? null,
      createdAt: u.createdAt.toISOString(),
    })),
  };
}

/** One customer account with privacy-minimized authentication, workspace, and
 * activity context. Session tokens, IPs, user agents, content, and event
 * metadata deliberately never cross this boundary. */
export async function getAdminUser(userId: string) {
  const now = new Date();
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      emailVerified: true,
      suspendedAt: true,
      createdAt: true,
      updatedAt: true,
      accounts: { select: { providerId: true, createdAt: true, updatedAt: true } },
      sessions: {
        orderBy: { updatedAt: 'desc' },
        take: 500,
        select: { updatedAt: true, expiresAt: true },
      },
      members: {
        orderBy: { createdAt: 'desc' },
        take: 500,
        select: {
          id: true,
          role: true,
          createdAt: true,
          organization: {
            select: {
              id: true,
              name: true,
              metadata: true,
              projects: {
                orderBy: { createdAt: 'asc' },
                take: 1,
                select: {
                  id: true,
                  name: true,
                  slug: true,
                  takedownAt: true,
                  updatedAt: true,
                  deployments: {
                    orderBy: { createdAt: 'desc' },
                    take: 1,
                    select: { status: true, version: true, createdAt: true, completedAt: true },
                  },
                  domains: { select: { dnsStatus: true, sslStatus: true } },
                },
              },
            },
          },
        },
      },
    },
  });
  if (!user) {
    throw notFound('User', { id: userId });
  }

  const events = await prisma.platformEvent.findMany({
    where: { userId, type: { notIn: INTERNAL_DELIVERY_EVENT_TYPES } },
    orderBy: { createdAt: 'desc' },
    take: 30,
    select: { id: true, type: true, projectId: true, createdAt: true },
  });
  const projectIds = [...new Set(events.flatMap((event) => (event.projectId ? [event.projectId] : [])))];
  const eventProjects = projectIds.length
    ? await prisma.project.findMany({ where: { id: { in: projectIds } }, select: { id: true, name: true } })
    : [];
  const projectNames = new Map(eventProjects.map((project) => [project.id, project.name]));
  const activeSessions = user.sessions.filter((session) => session.expiresAt > now);
  const nextExpiry = activeSessions.reduce<Date | null>((earliest, session) => {
    if (!earliest || session.expiresAt < earliest) return session.expiresAt;
    return earliest;
  }, null);

  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    emailVerified: user.emailVerified,
    suspendedAt: user.suspendedAt?.toISOString() ?? null,
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
    providers: [...new Set(user.accounts.map((account) => account.providerId))].sort(),
    providerConnections: user.accounts.map((account) => ({
      provider: account.providerId,
      connectedAt: account.createdAt.toISOString(),
      updatedAt: account.updatedAt.toISOString(),
    })),
    sessions: {
      active: activeSessions.length,
      lastActiveAt: user.sessions[0]?.updatedAt.toISOString() ?? null,
      nextExpiryAt: nextExpiry?.toISOString() ?? null,
    },
    workspaces: user.members.map((member) => {
      const project = member.organization.projects[0];
      const metadata = parseWorkspaceMetadata(member.organization.metadata);
      const latestDeployment = project?.deployments[0];
      const domainIssues = project?.domains.filter((domain) => domain.dnsStatus === 'ERROR' || domain.sslStatus === 'ERROR').length ?? 0;
      return {
        membershipId: member.id,
        organizationId: member.organization.id,
        organizationName: member.organization.name,
        role: member.role,
        joinedAt: member.createdAt.toISOString(),
        plan: metadata.plan,
        project: project
          ? {
              id: project.id,
              name: project.name,
              slug: project.slug,
              takedownAt: project.takedownAt?.toISOString() ?? null,
              updatedAt: project.updatedAt.toISOString(),
              latestDeployment: latestDeployment
                ? {
                    status: latestDeployment.status,
                    version: latestDeployment.version,
                    at: (latestDeployment.completedAt ?? latestDeployment.createdAt).toISOString(),
                  }
                : null,
              domains: project.domains.length,
              domainIssues,
            }
          : null,
      };
    }),
    activity: events.map((event) => ({
      id: event.id,
      type: event.type,
      projectId: event.projectId,
      projectName: event.projectId ? (projectNames.get(event.projectId) ?? null) : null,
      createdAt: event.createdAt.toISOString(),
    })),
  };
}

/** Promote/demote a user's platform role. Refuses to demote the last admin so the
 *  panel can never lock everyone out. */
export async function setUserRole(userId: string, role: 'user' | 'admin') {
  const target = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
  if (!target) {
    throw notFound('User', { id: userId });
  }
  if (role === 'user' && target.role === 'admin') {
    const admins = await prisma.user.count({ where: { role: 'admin' } });
    if (admins <= 1) {
      throw new AppError({ code: 'http:conflict', message: 'Cannot remove the last admin.' });
    }
  }
  await prisma.user.update({ where: { id: userId }, data: { role } });
  return { ok: true as const };
}

/** Every documentation site (Project) on the instance with owner + counts. */
export async function listAdminSites(input: AdminListInput = {}) {
  const page = await adminSitePage(input);
  const sites = await prisma.project.findMany({
    where: { id: { in: page.ids } },
    select: {
      id: true,
      name: true,
      slug: true,
      accessMode: true,
      takedownAt: true,
      takedownReason: true,
      createdAt: true,
      updatedAt: true,
      deployments: {
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 1,
        select: { version: true, status: true, createdAt: true, completedAt: true },
      },
      domains: { select: { dnsStatus: true, sslStatus: true } },
      _count: { select: { pages: true, deployments: true, languages: true } },
      organization: {
        select: {
          id: true,
          name: true,
          metadata: true,
          _count: { select: { members: true } },
          members: { where: { orgRole: 'owner' }, take: 1, select: { user: { select: { email: true } } } },
          invitations: { where: { kind: 'bootstrap_owner', status: 'pending' }, take: 1, select: { id: true, email: true } },
        },
      },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  return {
    total: page.total,
    nextCursor: page.nextCursor,
    items: sites.map((s) => {
      const latestDeployment = s.deployments[0];
      return {
        latestDeployment: latestDeployment
          ? {
              version: latestDeployment.version,
              status: latestDeployment.status,
              at: (latestDeployment.completedAt ?? latestDeployment.createdAt).toISOString(),
            }
          : null,
        id: s.id,
        name: s.name,
        slug: s.slug,
        org: s.organization?.name ?? '—',
        organizationId: s.organization?.id ?? null,
        plan: parseWorkspaceMetadata(s.organization?.metadata ?? null).plan,
        owner: s.organization?.members[0]?.user.email ?? s.organization?.invitations[0]?.email ?? '—',
        ownerStatus: s.organization?.members[0] ? ('active' as const) : s.organization?.invitations[0] ? ('invited' as const) : ('missing' as const),
        ownerInvitationId: s.organization?.invitations[0]?.id ?? null,
        pages: s._count.pages,
        deployments: s._count.deployments,
        languages: s._count.languages,
        members: s.organization?._count.members ?? 0,
        domains: s.domains.length,
        domainIssues: s.domains.filter((domain) => domain.dnsStatus === 'ERROR' || domain.sslStatus === 'ERROR').length,
        accessMode: s.accessMode,
        takedownAt: s.takedownAt?.toISOString() ?? null,
        takedownReason: s.takedownReason,
        createdAt: s.createdAt.toISOString(),
        updatedAt: s.updatedAt.toISOString(),
      };
    }),
  };
}

/** Full operational context for one site/workspace. Sensitive document content,
 * credentials, provider payloads, raw errors, IP data, and tokens are excluded. */
export async function getAdminSite(projectId: string) {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: {
      id: true,
      name: true,
      slug: true,
      description: true,
      accessMode: true,
      takedownAt: true,
      takedownReason: true,
      createdAt: true,
      updatedAt: true,
      organization: {
        select: {
          id: true,
          name: true,
          metadata: true,
          members: {
            orderBy: { createdAt: 'asc' },
            select: {
              id: true,
              role: true,
              createdAt: true,
              user: { select: { id: true, name: true, email: true, role: true, emailVerified: true, suspendedAt: true } },
            },
          },
          invitations: {
            where: { status: 'pending' },
            orderBy: { expiresAt: 'asc' },
            select: { id: true, email: true, role: true, expiresAt: true },
          },
        },
      },
      languages: { orderBy: { position: 'asc' }, select: { code: true, label: true, direction: true, enabled: true, isDefault: true } },
      deployments: {
        orderBy: { createdAt: 'desc' },
        take: 30,
        select: { id: true, version: true, status: true, pagesCount: true, createdById: true, createdAt: true, completedAt: true },
      },
      domains: {
        orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
        select: {
          id: true,
          domain: true,
          verified: true,
          provider: true,
          isPrimary: true,
          dnsStatus: true,
          sslStatus: true,
          lastCheckedAt: true,
          lastError: true,
          createdAt: true,
          verifiedAt: true,
        },
      },
      jwtAccess: { select: { enabled: true, updatedAt: true } },
      gitConnection: {
        select: {
          provider: true,
          lastSyncStatus: true,
          lastSyncError: true,
          lastSyncedAt: true,
          createdAt: true,
          operations: {
            orderBy: { createdAt: 'desc' },
            take: 10,
            select: { id: true, kind: true, status: true, createdAt: true, completedAt: true },
          },
        },
      },
      _count: { select: { readers: true, audiences: true } },
    },
  });
  if (!project) {
    throw notFound('Project', { id: projectId });
  }

  const [usage, exportStatuses, recentEvents] = await Promise.all([
    getProjectUsage(project.organization.id, project.id),
    prisma.exportJob.groupBy({ by: ['status'], where: { projectId }, _count: { _all: true } }),
    prisma.platformEvent.findMany({
      where: { projectId, type: { notIn: INTERNAL_DELIVERY_EVENT_TYPES } },
      orderBy: { createdAt: 'desc' },
      take: 30,
      select: { id: true, type: true, userId: true, createdAt: true },
    }),
  ]);
  const actorIds = [...new Set(recentEvents.flatMap((event) => (event.userId ? [event.userId] : [])))];
  const actors = actorIds.length ? await prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true } }) : [];
  const actorNames = new Map(actors.map((actor) => [actor.id, actor.name]));
  const metadata = parseWorkspaceMetadata(project.organization.metadata);

  return {
    id: project.id,
    name: project.name,
    slug: project.slug,
    description: project.description,
    accessMode: project.accessMode,
    takedownAt: project.takedownAt?.toISOString() ?? null,
    takedownReason: project.takedownReason,
    createdAt: project.createdAt.toISOString(),
    updatedAt: project.updatedAt.toISOString(),
    workspace: { id: project.organization.id, name: project.organization.name, plan: metadata.plan },
    usage,
    access: {
      mode: project.accessMode,
      readers: project._count.readers,
      audiences: project._count.audiences,
      jwtEnabled: project.jwtAccess?.enabled ?? false,
    },
    languages: project.languages,
    members: project.organization.members.map((member) => ({
      id: member.id,
      role: member.role,
      joinedAt: member.createdAt.toISOString(),
      user: {
        id: member.user.id,
        name: member.user.name,
        email: member.user.email,
        role: member.user.role,
        emailVerified: member.user.emailVerified,
        suspendedAt: member.user.suspendedAt?.toISOString() ?? null,
      },
    })),
    invitations: project.organization.invitations.map((invitation) => ({
      id: invitation.id,
      email: invitation.email,
      role: invitation.role,
      expiresAt: invitation.expiresAt.toISOString(),
      expired: invitation.expiresAt < new Date(),
    })),
    deployments: project.deployments.map((deployment) => ({
      id: deployment.id,
      version: deployment.version,
      status: deployment.status,
      pages: deployment.pagesCount,
      actorUserId: deployment.createdById,
      createdAt: deployment.createdAt.toISOString(),
      completedAt: deployment.completedAt?.toISOString() ?? null,
    })),
    domains: project.domains.map((domain) => ({
      id: domain.id,
      domain: domain.domain,
      verified: domain.verified,
      provider: domain.provider,
      isPrimary: domain.isPrimary,
      dnsStatus: domain.dnsStatus,
      sslStatus: domain.sslStatus,
      lastCheckedAt: domain.lastCheckedAt?.toISOString() ?? null,
      hasError: Boolean(domain.lastError),
      createdAt: domain.createdAt.toISOString(),
      verifiedAt: domain.verifiedAt?.toISOString() ?? null,
    })),
    exports: Object.fromEntries(exportStatuses.map((status) => [status.status, status._count._all])),
    git: project.gitConnection
      ? {
          provider: project.gitConnection.provider,
          status: project.gitConnection.lastSyncStatus,
          hasError: Boolean(publicGitFailure(project.gitConnection.lastSyncError, project.gitConnection.lastSyncStatus)),
          lastSyncedAt: project.gitConnection.lastSyncedAt?.toISOString() ?? null,
          connectedAt: project.gitConnection.createdAt.toISOString(),
          operations: project.gitConnection.operations.map((operation) => ({
            id: operation.id,
            kind: operation.kind,
            status: operation.status,
            createdAt: operation.createdAt.toISOString(),
            completedAt: operation.completedAt?.toISOString() ?? null,
          })),
        }
      : null,
    activity: recentEvents.map((event) => ({
      id: event.id,
      type: event.type,
      actorUserId: event.userId,
      actorName: event.userId ? (actorNames.get(event.userId) ?? null) : null,
      createdAt: event.createdAt.toISOString(),
    })),
  };
}

/** Cross-product queues and provider health for support triage. Raw error text
 * is intentionally represented only as a boolean to avoid leaking customer
 * content, repository URLs, provider payloads, or credentials. */
export async function getAdminOperations(input: { search?: string; onlyIssues?: boolean; queue?: string; cursor?: string } = {}) {
  const projectSearch: Prisma.ProjectWhereInput = input.search ? { name: { contains: input.search, mode: 'insensitive' } } : {};
  const deploymentIssue: Prisma.DeploymentWhereInput = { status: { in: ['FAILED', 'BUILDING', 'PENDING'] } };
  const domainIssue: Prisma.DomainWhereInput = { OR: [{ dnsStatus: 'ERROR' }, { sslStatus: 'ERROR' }] };
  const exportIssue: Prisma.ExportJobWhereInput = { status: 'FAILED' };
  const gitIssue: Prisma.GitSyncOperationWhereInput = { status: { in: ['FAILED', 'CONFLICT'] } };
  const deploymentWhere: Prisma.DeploymentWhereInput = { project: projectSearch, ...(input.onlyIssues ? deploymentIssue : {}) };
  const domainWhere: Prisma.DomainWhereInput = {
    AND: [
      input.search ? { OR: [{ project: projectSearch }, { domain: { contains: input.search, mode: 'insensitive' } }] } : {},
      input.onlyIssues ? domainIssue : {},
    ],
  };
  const exportWhere: Prisma.ExportJobWhereInput = { project: projectSearch, ...(input.onlyIssues ? exportIssue : {}) };
  const gitWhere: Prisma.GitSyncOperationWhereInput = { connection: { project: projectSearch }, ...(input.onlyIssues ? gitIssue : {}) };
  const paging = (queue: string) => ({
    orderBy: [{ createdAt: 'desc' as const }, { id: 'desc' as const }],
    take: 51,
    ...(input.cursor && input.queue === queue ? { cursor: { id: input.cursor }, skip: 1 } : {}),
  });
  const [totals, issueCounts] = await Promise.all([
    Promise.all([
      prisma.deployment.count({ where: deploymentWhere }),
      prisma.domain.count({ where: domainWhere }),
      prisma.exportJob.count({ where: exportWhere }),
      prisma.gitSyncOperation.count({ where: gitWhere }),
    ]),
    Promise.all([
      prisma.deployment.count({ where: { project: projectSearch, ...deploymentIssue } }),
      prisma.domain.count({ where: { AND: [domainWhere, domainIssue] } }),
      prisma.exportJob.count({ where: { project: projectSearch, ...exportIssue } }),
      prisma.gitSyncOperation.count({ where: { connection: { project: projectSearch }, ...gitIssue } }),
    ]),
  ]);
  const [deployments, domains, exports, gitOperations] = await Promise.all([
    prisma.deployment.findMany({
      where: deploymentWhere,
      ...paging('deployments'),
      select: {
        id: true,
        version: true,
        status: true,
        pagesCount: true,
        error: true,
        createdAt: true,
        completedAt: true,
        project: { select: { id: true, name: true } },
      },
    }),
    prisma.domain.findMany({
      where: domainWhere,
      ...paging('domains'),
      select: {
        id: true,
        domain: true,
        provider: true,
        dnsStatus: true,
        sslStatus: true,
        isPrimary: true,
        lastError: true,
        lastCheckedAt: true,
        createdAt: true,
        project: { select: { id: true, name: true } },
      },
    }),
    prisma.exportJob.findMany({
      where: exportWhere,
      ...paging('exports'),
      select: {
        id: true,
        status: true,
        trigger: true,
        attempts: true,
        error: true,
        createdAt: true,
        completedAt: true,
        project: { select: { id: true, name: true } },
      },
    }),
    prisma.gitSyncOperation.findMany({
      where: gitWhere,
      ...paging('git'),
      select: {
        id: true,
        kind: true,
        status: true,
        error: true,
        createdAt: true,
        completedAt: true,
        connection: { select: { project: { select: { id: true, name: true } } } },
      },
    }),
  ]);

  const queues = ['deployments', 'domains', 'exports', 'git'] as const;
  return {
    totals: Object.fromEntries(queues.map((queue, index) => [queue, totals[index]])) as Record<(typeof queues)[number], number>,
    issueCounts: { deploymentIssues: issueCounts[0], domainIssues: issueCounts[1], exportIssues: issueCounts[2], gitIssues: issueCounts[3] },
    nextCursor: {
      deployments: deployments.length > 50 ? (deployments[49]?.id ?? null) : null,
      domains: domains.length > 50 ? (domains[49]?.id ?? null) : null,
      exports: exports.length > 50 ? (exports[49]?.id ?? null) : null,
      git: gitOperations.length > 50 ? (gitOperations[49]?.id ?? null) : null,
    },
    deployments: deployments.slice(0, 50).map((deployment) => ({
      id: deployment.id,
      projectId: deployment.project.id,
      projectName: deployment.project.name,
      version: deployment.version,
      status: deployment.status,
      pages: deployment.pagesCount,
      hasError: Boolean(deployment.error),
      createdAt: deployment.createdAt.toISOString(),
      completedAt: deployment.completedAt?.toISOString() ?? null,
    })),
    domains: domains.slice(0, 50).map((domain) => ({
      id: domain.id,
      projectId: domain.project.id,
      projectName: domain.project.name,
      domain: domain.domain,
      provider: domain.provider,
      dnsStatus: domain.dnsStatus,
      sslStatus: domain.sslStatus,
      isPrimary: domain.isPrimary,
      hasError: Boolean(domain.lastError),
      lastCheckedAt: domain.lastCheckedAt?.toISOString() ?? null,
      createdAt: domain.createdAt.toISOString(),
    })),
    exports: exports.slice(0, 50).map((job) => ({
      id: job.id,
      projectId: job.project.id,
      projectName: job.project.name,
      status: job.status,
      trigger: job.trigger,
      attempts: job.attempts,
      hasError: Boolean(job.error),
      createdAt: job.createdAt.toISOString(),
      completedAt: job.completedAt?.toISOString() ?? null,
    })),
    git: gitOperations.slice(0, 50).map((operation) => ({
      id: operation.id,
      projectId: operation.connection.project.id,
      projectName: operation.connection.project.name,
      kind: operation.kind,
      status: operation.status,
      hasError: Boolean(publicGitFailure(operation.error, operation.status)),
      createdAt: operation.createdAt.toISOString(),
      completedAt: operation.completedAt?.toISOString() ?? null,
    })),
  };
}

// ─── Moderation ──────────────────────────────────────────────────────────────

/** Suspend a user: sets `suspendedAt` and revokes every active session, so the
 *  lockout is immediate (the auth guard also rejects any straggler requests).
 *  Platform admins can never be suspended — demote them first (`setUserRole`
 *  keeps its last-admin protection), so the panel can never lock everyone out. */
export async function suspendUser(userId: string) {
  const target = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, suspendedAt: true } });
  if (!target) {
    throw notFound('User', { id: userId });
  }
  if (target.role === 'admin') {
    throw new AppError({ code: 'http:conflict', message: 'Platform admins cannot be suspended. Demote them to a regular user first.' });
  }
  if (target.suspendedAt) {
    return { ok: true as const };
  }
  await prisma.user.update({
    where: { id: userId },
    data: { suspendedAt: new Date(), banned: true, banReason: 'Suspended by a Nibleaf operator', banExpires: null },
  });
  // Sessions are DB-backed (better-auth Prisma adapter), so deleting the rows
  // signs the user out everywhere on their next request.
  await prisma.session.deleteMany({ where: { userId } });
  return { ok: true as const };
}

/** Lift a suspension: the user can sign in again. */
export async function unsuspendUser(userId: string) {
  const target = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
  if (!target) {
    throw notFound('User', { id: userId });
  }
  await prisma.user.update({ where: { id: userId }, data: { suspendedAt: null, banned: false, banReason: null, banExpires: null } });
  return { ok: true as const };
}

/** Take a site down for moderation: the published site must stop being served
 *  (enforced in the public read path) and new publishes are refused. */
export async function takedownProject(projectId: string, reason?: string) {
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { id: true } });
  if (!project) {
    throw notFound('Project', { id: projectId });
  }
  await prisma.project.update({ where: { id: projectId }, data: { takedownAt: new Date(), takedownReason: reason?.trim() || null } });
  invalidatePublishedSiteAccess(projectId);
  return { ok: true as const };
}

/** Restore a taken-down site: it serves and publishes again. */
export async function restoreProject(projectId: string) {
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { id: true } });
  if (!project) {
    throw notFound('Project', { id: projectId });
  }
  await prisma.project.update({ where: { id: projectId }, data: { takedownAt: null, takedownReason: null } });
  invalidatePublishedSiteAccess(projectId);
  return { ok: true as const };
}
