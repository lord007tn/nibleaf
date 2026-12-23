import { type Deployment, type Prisma, prisma } from '@nibleaf/database';
import { pageDiffLimit } from '@nibleaf/shared/page-history';
import { canAdminister, canEdit } from '@nibleaf/shared/rbac';
import { type RedirectValidationIssue, summarizeRedirectIssues, validateSnapshotRedirects } from '@nibleaf/shared/redirects';
import { publicLanguages, type SiteSnapshot, type SnapshotPage } from '@nibleaf/shared/site';
import type { ApproveChangeProposalBody, CreateChangeProposalBody, ReturnChangeProposalBody, UpdateChangeProposalBody } from '@nibleaf/validators';
import { AppError, badRequest, type ErrorCode, forbidden, notFound } from '@/errors';
import { activeSiteRole } from '@/lib/access';
import { snapshotPage } from '@/lib/page-history';
import {
  carriesChange,
  livePage,
  mergeProposal,
  type ProposalText,
  proposalBase,
  proposalSnapshot,
  publishedText,
  sameText,
  variableLines,
} from '@/lib/proposal-snapshot';
import { collectPublishChecks, type PublishCheck } from '@/lib/publish-checks';
import { reviewedSnapshotDigest } from '@/lib/reviewed-snapshot';
import {
  assertNotTakenDown,
  type DeploymentPageDiff,
  enqueuePublish,
  nextDeploymentVersion,
  pageSummary,
  unsettledPublish,
  withPublishLock,
} from './deployments';
import { type NotificationInput, notifySiteMember } from './notifications';
import { logPlatformEvent } from './platform-events';
import { assertProjectInOrg } from './projects';

/**
 * Change proposals: a correction to one published page, reviewed by a named
 * Editor, that goes live without anybody's unfinished drafts.
 *
 * What approving publishes is the live version with that page's text replaced
 * (`proposalSnapshot`), stored as the publish's reviewed input. Drafts are never
 * read into it. The same transaction adds the change to the shared draft, so the
 * next full publish keeps it.
 */

const PAGE_SIZE = 30;
/** Newest comments and events returned with a proposal. */
const EVENT_LIMIT = 200;
/** Open proposals one person may have on a site. Two at the same moment can pass
 *  it by one; the write rate limit bounds that. */
const OPEN_LIMIT = 20;
/** Both sides of the largest reviewable page (PAGE_DIFF_MAX_LINES each). */
const REVIEW_DIFF_LINES = 4000;

const EDITABLE = ['OPEN', 'RETURNED'];
const person = { select: { id: true, name: true, image: true } } as const;
const publishOf = { select: { id: true, version: true, status: true, completedAt: true } } as const;

/** Someone acting on a proposal. `role` is their role on this site. */
export interface ProposalActor {
  id: string;
  name: string;
  role: string;
}

type ProposalRow = Prisma.ChangeProposalGetPayload<{ include: { deployment: typeof publishOf } }>;
type ProposalState = 'open' | 'returned' | 'publishing' | 'published' | 'publish_failed' | 'withdrawn';
type ProposalBlocker = 'page_not_live' | 'page_deleted' | 'live_changed' | 'draft_conflict' | 'publish_in_progress' | 'checks';

const refuse = (code: Extract<ErrorCode, `proposal:${string}`>, message: string, details?: Record<string, unknown>) =>
  new AppError({ code, message, details });
const pageNotLive = () => refuse('proposal:page_not_live', 'This page is not published.');
const pageDeleted = () => refuse('proposal:page_deleted', 'This page was deleted. Readers can open it until the next publish.');
const noChanges = () => refuse('proposal:no_changes', 'Change something on the page first.');
const closed = () => refuse('proposal:closed', 'This proposal is no longer open.');
const revisionChanged = () => refuse('proposal:revision_changed', 'This proposal changed since you opened it. Review it again.');
const liveChanged = () => refuse('proposal:live_changed', 'The published page changed after this was proposed.');

const stateOf = (row: { status: string; deployment: { status: string; completedAt: Date | null } | null }): ProposalState => {
  if (row.status === 'RETURNED') return 'returned';
  if (row.status === 'WITHDRAWN') return 'withdrawn';
  if (row.status !== 'APPROVED') return 'open';
  if (row.deployment?.status === 'READY') return 'published';
  // A failure without an end date still has an automatic retry ahead.
  return !row.deployment || (row.deployment.status === 'FAILED' && row.deployment.completedAt) ? 'publish_failed' : 'publishing';
};

const proposed = (row: ProposalRow): ProposalText => ({ title: row.title, description: row.description, content: row.content });
const baseOf = (row: ProposalRow): ProposalText => ({ title: row.baseTitle, description: row.baseDescription, content: row.baseContent });

interface LiveVersion {
  id: string;
  version: number;
  snapshot: SiteSnapshot;
}

const newestLive = async (projectId: string): Promise<LiveVersion | null> => {
  const row = await prisma.deployment.findFirst({
    where: { projectId, status: 'READY' },
    orderBy: { version: 'desc' },
    select: { id: true, version: true, snapshot: true },
  });
  return row?.snapshot ? { ...row, snapshot: row.snapshot as unknown as SiteSnapshot } : null;
};

const draftText = (projectId: string, pageId: string) =>
  prisma.page.findFirst({ where: { id: pageId, projectId, kind: 'PAGE' }, select: { title: true, description: true, content: true } });

/** An approver must see the whole change, so text over the diff limit is refused.
 *  Check text as it was sent before `publishedText`: variables can make a small
 *  request enormous. */
const assertReviewable = (...texts: string[]) => {
  if (texts.some((text) => pageDiffLimit(text) !== null)) {
    throw new AppError({ code: 'page:too_large', message: 'This page is too long to review as a proposal.' });
  }
};

/** The proposal, in this site only: an id from another site is not found. */
const findProposal = async (projectId: string, id: string, db: Prisma.TransactionClient = prisma): Promise<ProposalRow> => {
  const row = await db.changeProposal.findFirst({ where: { id, projectId }, include: { deployment: publishOf } });
  if (!row) throw notFound('proposal', { id });
  return row;
};

/** The same, holding its row, so what is checked is what the write changes. */
const lockProposal = async (tx: Prisma.TransactionClient, projectId: string, id: string): Promise<ProposalRow> => {
  await tx.$queryRaw`SELECT 1 FROM "change_proposal" WHERE id = ${id} AND "projectId" = ${projectId} FOR UPDATE`;
  return findProposal(projectId, id, tx);
};

/** Only the named approver decides, never the author, and only while they are
 *  still an Editor. Owners and Admins get no exception. */
const assertApprover = async (db: Prisma.TransactionClient, row: ProposalRow, userId: string) => {
  const role = await activeSiteRole(row.projectId, userId, db);
  if (row.reviewerId !== userId || row.authorId === userId || !role || !canEdit(role)) {
    throw refuse('proposal:not_reviewer', 'Only the approver named on this proposal can do this.');
  }
};

const assertCanBeApprover = async (projectId: string, reviewerId: string, authorId: string) => {
  const role = reviewerId === authorId ? null : await activeSiteRole(projectId, reviewerId);
  if (!role || !canEdit(role)) {
    throw refuse('proposal:reviewer_invalid', 'Choose someone else who can edit this site.');
  }
};

const notify = async (
  row: Pick<ProposalRow, 'id' | 'projectId' | 'title'>,
  actor: ProposalActor,
  userId: string | null,
  type: string,
  title: string,
) => {
  if (!userId || userId === actor.id) return;
  const project = await prisma.project.findUnique({ where: { id: row.projectId }, select: { name: true } });
  const input: NotificationInput = {
    type,
    title,
    body: `${actor.name}: ${row.title}`,
    params: { projectName: project?.name ?? '', pageTitle: row.title, actorName: actor.name },
    href: `/app/projects/${row.projectId}/proposals/${row.id}`,
  };
  await notifySiteMember(row.projectId, userId, input);
};

/** A notification never fails the action that caused it. */
const notifyQuietly = (...args: Parameters<typeof notify>) => notify(...args).catch(() => undefined);

/** Failed proposals whose change is live anyway: the next full publish carried it. */
const publishedLater = async (projectId: string, ids: string[]): Promise<Set<string>> => {
  const live = ids.length > 0 ? await newestLive(projectId) : null;
  if (!live) return new Set();
  const rows = await prisma.changeProposal.findMany({ where: { projectId, id: { in: ids } }, include: { deployment: publishOf } });
  return new Set(
    rows.flatMap((row) => {
      const page = livePage(live.snapshot, row.pageId);
      return page && carriesChange(live.snapshot, page, baseOf(row), proposed(row)) ? [row.id] : [];
    }),
  );
};

export const listChangeProposals = async (projectId: string, filter: { status: 'open' | 'closed'; cursor?: string }) => {
  const rows = await prisma.changeProposal.findMany({
    where: { projectId, status: filter.status === 'open' ? { in: EDITABLE } : { notIn: EDITABLE } },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    take: PAGE_SIZE + 1,
    ...(filter.cursor ? { cursor: { id: filter.cursor }, skip: 1 } : {}),
    select: { id: true, title: true, status: true, author: person, reviewer: person, deployment: publishOf },
  });
  const listed = rows.slice(0, PAGE_SIZE).map(({ status, deployment, ...row }) => ({ ...row, state: stateOf({ status, deployment }) }));
  const later = await publishedLater(
    projectId,
    listed.filter(({ state }) => state === 'publish_failed').map(({ id }) => id),
  );
  const items = listed.map((row) => (later.has(row.id) ? { ...row, state: 'published' as const } : row));
  return { items, nextCursor: rows.length > PAGE_SIZE ? (items.at(-1)?.id ?? null) : null };
};

/** Which way the page reads, for the author's editor. */
const directionOf = (live: SiteSnapshot | undefined, languageCode: string) =>
  live?.project.languages.find((language) => language.code === languageCode)?.direction ?? 'LTR';

/** The published page a new proposal starts from. */
export const getProposalBase = async (projectId: string, pageId: string) => {
  const live = await newestLive(projectId);
  const page = live && livePage(live.snapshot, pageId);
  if (!page) throw pageNotLive();
  const draft = await draftText(projectId, pageId);
  if (!draft) throw pageDeleted();
  assertReviewable(page.content);
  const base = proposalBase(live.snapshot, page, draft);
  assertReviewable(base.content);
  return {
    pageId,
    path: page.path,
    languageCode: page.languageCode,
    direction: directionOf(live.snapshot, page.languageCode),
    ...base,
  };
};

export const createChangeProposal = async (projectId: string, actor: ProposalActor, body: CreateChangeProposalBody) => {
  const live = await newestLive(projectId);
  const page = live && livePage(live.snapshot, body.pageId);
  if (!page) throw pageNotLive();
  if (!(await draftText(projectId, body.pageId))) throw pageDeleted();
  const text: ProposalText = { title: body.title, description: body.description || null, content: body.content };
  assertReviewable(page.content, body.base.content, text.content);
  // The author's starting text is only ever another way to write what is live
  // (with or without its variables), so it can't misstate what changes.
  if (!sameText(publishedText(live.snapshot, body.base), page)) throw liveChanged();
  const after = publishedText(live.snapshot, text);
  assertReviewable(after.content);
  // Swapping words for a variable with that value looks like no change to the approver.
  if (sameText(after, page)) throw noChanges();
  await assertCanBeApprover(projectId, body.reviewerId, actor.id);
  if ((await prisma.changeProposal.count({ where: { projectId, authorId: actor.id, status: { in: EDITABLE } } })) >= OPEN_LIMIT) {
    throw refuse('proposal:too_many_open', 'You have too many open proposals on this site.', { limit: OPEN_LIMIT });
  }
  const row = await prisma.changeProposal.create({
    data: {
      projectId,
      pageId: page.id,
      pagePath: page.path,
      languageCode: page.languageCode,
      baseVersion: live.version,
      baseTitle: body.base.title,
      baseDescription: body.base.description,
      baseContent: body.base.content,
      ...text,
      note: body.note || null,
      authorId: actor.id,
      reviewerId: body.reviewerId,
      events: { create: { userId: actor.id, type: 'submitted', revision: 1 } },
    },
    select: { id: true, projectId: true, title: true },
  });
  await notifyQuietly(row, actor, body.reviewerId, 'proposal_requested', 'A proposal is waiting for your approval');
  return { id: row.id };
};

/** The author sends new text, or names another approver. Either way the proposal
 *  waits for approval again. */
export const updateChangeProposal = async (projectId: string, id: string, actor: ProposalActor, body: UpdateChangeProposalBody) => {
  const text: ProposalText = { title: body.title, description: body.description || null, content: body.content };
  const before = await findProposal(projectId, id);
  if (before.authorId !== actor.id) throw forbidden('Only the author can edit this proposal.');
  if (!EDITABLE.includes(before.status)) throw closed();
  assertReviewable(text.content);
  const live = await newestLive(projectId);
  const shown = (value: ProposalText) => (live ? publishedText(live.snapshot, value) : value);
  const after = shown(text);
  assertReviewable(after.content);
  if (sameText(after, shown(baseOf(before)))) throw noChanges();
  await assertCanBeApprover(projectId, body.reviewerId, actor.id);
  await prisma.$transaction(async (tx) => {
    const row = await lockProposal(tx, projectId, id);
    if (!EDITABLE.includes(row.status)) throw closed();
    if (row.revision !== body.expectedRevision) throw revisionChanged();
    const revision = sameText(text, proposed(row)) ? row.revision : row.revision + 1;
    await tx.changeProposal.update({
      where: { id },
      data: {
        ...text,
        reviewerId: body.reviewerId,
        status: 'OPEN',
        revision,
        events: { create: { userId: actor.id, type: 'revised', revision } },
      },
    });
  });
  if (before.status === 'RETURNED' || before.reviewerId !== body.reviewerId) {
    await notifyQuietly({ ...before, title: text.title }, actor, body.reviewerId, 'proposal_requested', 'A proposal is waiting for your approval');
  }
  return { id };
};

export const commentOnChangeProposal = async (projectId: string, id: string, actor: ProposalActor, body: string) => {
  const row = await findProposal(projectId, id);
  const event = await prisma.changeProposalEvent.create({
    data: { proposalId: id, userId: actor.id, type: 'commented', body, revision: row.revision },
    select: { id: true },
  });
  for (const userId of new Set([row.authorId, row.reviewerId])) {
    await notifyQuietly(row, actor, userId, 'proposal_commented', 'New comment on a proposal');
  }
  return event;
};

export const withdrawChangeProposal = async (projectId: string, id: string, actor: ProposalActor) => {
  await prisma.$transaction(async (tx) => {
    const row = await lockProposal(tx, projectId, id);
    if (row.authorId !== actor.id && !canAdminister(actor.role)) throw forbidden('Only the author or a site Admin can withdraw this proposal.');
    if (!EDITABLE.includes(row.status)) throw closed();
    await tx.changeProposal.update({
      where: { id },
      data: { status: 'WITHDRAWN', events: { create: { userId: actor.id, type: 'withdrawn', revision: row.revision } } },
    });
  });
  return { id };
};

export const returnChangeProposal = async (projectId: string, id: string, actor: ProposalActor, body: ReturnChangeProposalBody) => {
  const row = await prisma.$transaction(async (tx) => {
    const locked = await lockProposal(tx, projectId, id);
    await assertApprover(tx, locked, actor.id);
    if (locked.status !== 'OPEN') throw closed();
    if (locked.revision !== body.revision) throw revisionChanged();
    await tx.changeProposal.update({
      where: { id },
      data: { status: 'RETURNED', events: { create: { userId: actor.id, type: 'returned', body: body.body, revision: locked.revision } } },
    });
    return locked;
  });
  await notifyQuietly(row, actor, row.authorId, 'proposal_returned', 'Changes requested on your proposal');
  return { id };
};

/** The exact site version approving would publish, and what stands in its way. */
const scopeOf = (live: SiteSnapshot, page: SnapshotPage, row: ProposalRow) => {
  const { snapshot, issues } = validateSnapshotRedirects(proposalSnapshot(live, page.id, proposed(row), new Date().toISOString()));
  return {
    snapshot,
    redirectIssues: issues,
    // Warnings leave publishing allowed, as on a full publish.
    checks: collectPublishChecks(snapshot).filter((check) => check.severity === 'error'),
    scopeHash: reviewedSnapshotDigest(snapshot),
    liveMatches: sameText(publishedText(live, baseOf(row)), page),
  };
};

const diffBetween = (page: SnapshotPage, before: ProposalText, after: ProposalText): DeploymentPageDiff =>
  pageSummary({ ...page, ...after }, 'modified', { ...page, ...before }, REVIEW_DIFF_LINES);

export const getChangeProposal = async (projectId: string, id: string, actor: ProposalActor) => {
  const [row, people] = await Promise.all([
    findProposal(projectId, id),
    prisma.changeProposal.findFirst({
      where: { id, projectId },
      select: {
        author: person,
        reviewer: person,
        events: {
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: EVENT_LIMIT,
          select: { id: true, type: true, body: true, createdAt: true, user: person },
        },
      },
    }),
  ]);
  const own = stateOf(row);
  const isApprover = row.reviewerId === actor.id && row.authorId !== actor.id && canEdit(actor.role);
  const editable = EDITABLE.includes(row.status);

  // Only a proposal that can still be published is compared with the live site.
  const live = editable || own === 'publish_failed' ? await newestLive(projectId) : null;
  const page = live && livePage(live.snapshot, row.pageId);
  // The change is in the draft after a failed publish, so a later one carried it.
  const later = own === 'publish_failed' && live !== null && page !== null && carriesChange(live.snapshot, page, baseOf(row), proposed(row));
  const state = later ? 'published' : own;
  const pending = editable || state === 'publish_failed';
  const scope = pending && live && page ? scopeOf(live.snapshot, page, row) : null;
  const draft = scope && (await draftText(projectId, row.pageId));
  let blocker: ProposalBlocker | null = null;
  if (pending) {
    if (!scope) blocker = 'page_not_live';
    else if (!draft) blocker = 'page_deleted';
    else if (!scope.liveMatches) blocker = 'live_changed';
    else if (!mergeProposal(baseOf(row), draft, proposed(row))) blocker = 'draft_conflict';
    else if (await prisma.deployment.findFirst({ where: { projectId, ...unsettledPublish }, select: { id: true } })) blocker = 'publish_in_progress';
    else if (scope.redirectIssues.length > 0 || scope.checks.length > 0) blocker = 'checks';
  }

  // As readers see it, with the variables replaced, while it can be published.
  const shown = (text: ProposalText) => (live ? publishedText(live.snapshot, text) : text);
  const before = shown(baseOf(row));
  const after = shown(proposed(row));
  const shownPage: SnapshotPage = page ?? {
    id: row.pageId,
    parentId: null,
    versionId: '',
    updatedAt: row.updatedAt.toISOString(),
    languageCode: row.languageCode,
    kind: 'PAGE',
    slug: '',
    path: row.pagePath,
    icon: null,
    config: null,
    translationKey: null,
    position: 0,
    hidden: false,
    ...after,
  };
  return {
    id: row.id,
    pageId: row.pageId,
    direction: directionOf(live?.snapshot, row.languageCode),
    state,
    revision: row.revision,
    note: row.note,
    author: people?.author ?? null,
    reviewer: people?.reviewer ?? null,
    deployment: row.deployment && !later ? { id: row.deployment.id, version: row.deployment.version } : null,
    /** The proposed text as written, for the author's form. */
    text: proposed(row),
    before: { title: before.title, description: before.description },
    after: { title: after.title, description: after.description },
    diff: diffBetween(shownPage, before, after),
    /** What the diff can't show: the lines, as written, where the variables differ. */
    variableLines: live ? variableLines(live.snapshot, baseOf(row), proposed(row)) : [],
    /** The page's documentation version, when the site has several. */
    version:
      live && live.snapshot.project.versions.length > 1
        ? (live.snapshot.project.versions.find(({ id }) => id === page?.versionId)?.name ?? null)
        : null,
    scopeHash: scope ? scope.scopeHash : null,
    blocker,
    checks: (blocker === 'checks' && scope ? scope.checks : []) as PublishCheck[],
    redirectIssues: (blocker === 'checks' && scope ? scope.redirectIssues : []) as RedirectValidationIssue[],
    /** The page comes from a file in Git, where the change is not made. */
    fromGit: pending && (await prisma.pageGitImportSource.findFirst({ where: { pageId: row.pageId, projectId }, select: { pageId: true } })) !== null,
    can: {
      approve: isApprover && (row.status === 'OPEN' || state === 'publish_failed'),
      return: isApprover && row.status === 'OPEN',
      edit: row.authorId === actor.id && editable,
      withdraw: (row.authorId === actor.id || canAdminister(actor.role)) && editable,
    },
    events: (people?.events ?? []).toReversed(),
  };
};

/** Approvable: waiting for approval, or approved by a publish that then failed for good. */
const assertApprovable = async (db: Prisma.TransactionClient, row: ProposalRow, userId: string, body: ApproveChangeProposalBody) => {
  await assertApprover(db, row, userId);
  if (row.status !== 'OPEN' && stateOf(row) !== 'publish_failed') throw closed();
  if (row.revision !== body.revision) throw revisionChanged();
};

/** Add the change to the page's shared draft, keeping the replaced draft in its
 *  history. The caller holds the project row; this takes the page row. */
const mergeIntoDraft = async (tx: Prisma.TransactionClient, row: ProposalRow, userId: string) => {
  await tx.$queryRaw`SELECT 1 FROM "page" WHERE id = ${row.pageId} AND "projectId" = ${row.projectId} FOR NO KEY UPDATE`;
  const draft = await tx.page.findFirst({ where: { id: row.pageId, projectId: row.projectId, kind: 'PAGE' } });
  if (!draft) throw pageDeleted();
  const merged = mergeProposal(baseOf(row), draft, proposed(row));
  if (!merged) throw refuse('proposal:draft_conflict', "The page's draft has different edits to the same lines.");
  // A retry finds the change already there.
  if (sameText(merged, draft)) return;
  await snapshotPage(tx, draft, merged, userId, true);
  // The new revision makes an open editor review the change instead of saving over it.
  await tx.page.update({
    where: { id: draft.id },
    data: { ...merged, updatedAt: new Date(Math.max(Date.now(), draft.updatedAt.getTime() + 1)) },
  });
};

/**
 * Approve one exact revision and publish it, in one step. Everything is decided
 * again under the project lock, so an edit, a role change, another publish or a
 * second approval that got there first is seen and refuses this one.
 */
export const approveChangeProposal = async (
  organizationId: string,
  projectId: string,
  id: string,
  actor: ProposalActor,
  body: ApproveChangeProposalBody,
  locale?: string,
) => {
  assertNotTakenDown(await assertProjectInOrg(organizationId, projectId));
  // Building the version can take a while on a large site, so it happens before
  // the lock. Its inputs are compared again under it.
  const reviewed = await findProposal(projectId, id);
  await assertApprovable(prisma, reviewed, actor.id, body);
  const live = await newestLive(projectId);
  const page = live && livePage(live.snapshot, reviewed.pageId);
  if (!page) throw pageNotLive();
  const scope = scopeOf(live.snapshot, page, reviewed);
  if (!scope.liveMatches) throw liveChanged();
  if (scope.scopeHash !== body.scopeHash) throw revisionChanged();
  assertReviewable(publishedText(live.snapshot, proposed(reviewed)).content);
  if (scope.redirectIssues.length > 0) {
    throw badRequest(summarizeRedirectIssues(scope.redirectIssues), { redirectIssues: scope.redirectIssues });
  }
  if (scope.checks.length > 0) throw badRequest('Fix the broken links on the site before publishing.', { reason: 'publish_checks' });
  // Readers see this in the public changelog: only what the page itself shows
  // them, never a person, and nothing for a page they don't get to see.
  const isPublic = !page.hidden && publicLanguages(live.snapshot.project.languages).some(({ code }) => code === page.languageCode);
  const commitMessage = isPublic ? publishedText(live.snapshot, proposed(reviewed)).title.slice(0, 300) : null;

  const deployment: Deployment = await withPublishLock(
    projectId,
    async (tx) => {
      const row = await lockProposal(tx, projectId, id);
      // The same revision holds the same text, so `scope` is still this proposal's.
      await assertApprovable(tx, row, actor.id, body);
      if (await tx.deployment.findFirst({ where: { projectId, ...unsettledPublish }, select: { id: true } })) {
        throw new AppError({
          code: 'publish:busy',
          message: 'Another publish is running. Try again in a moment.',
          details: { reason: 'publish_running' },
        });
      }
      const newest = await tx.deployment.findFirst({ where: { projectId, status: 'READY' }, orderBy: { version: 'desc' }, select: { id: true } });
      if (newest?.id !== live.id) throw revisionChanged();
      await mergeIntoDraft(tx, row, actor.id);
      const created = await tx.deployment.create({
        data: {
          projectId,
          version: await nextDeploymentVersion(tx, projectId),
          status: 'PENDING',
          approvedSnapshot: scope.snapshot as unknown as Prisma.InputJsonValue,
          createdById: actor.id,
          commitMessage,
        },
      });
      await tx.changeProposal.update({
        where: { id },
        data: {
          status: 'APPROVED',
          approvedById: actor.id,
          approvedAt: new Date(),
          deploymentId: created.id,
          events: { create: { userId: actor.id, type: 'approved', revision: row.revision } },
        },
      });
      return created;
    },
    'NO KEY UPDATE',
  );

  // The approver reviewed this text, so the grammar add-on doesn't hold it back.
  await enqueuePublish(deployment, { deploymentId: deployment.id, projectId, skipGrammarChecks: true, auto: false, locale });
  logPlatformEvent('publish_clicked', { userId: actor.id, projectId, metadata: { auto: false, version: deployment.version } });
  await notifyQuietly(reviewed, actor, reviewed.authorId, 'proposal_approved', 'Your proposal was approved');
  return { id, deploymentId: deployment.id, version: deployment.version };
};
