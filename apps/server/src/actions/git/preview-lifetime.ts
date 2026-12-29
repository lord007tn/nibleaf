import { type GitPreview, type GitPullRequest, Prisma, prisma } from '@nibleaf/database';

const PREVIEW_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

type Lifetime = Pick<GitPreview, 'id' | 'status' | 'completedAt' | 'createdAt'>;
type PullRequestState = Pick<GitPullRequest, 'state'> | null;

/**
 * The newest ready preview of each pull request, by id: the only one of its
 * previews whose link can work. An earlier version left older ones ready too.
 * The time is the one the 30 days count from; the id decides between equal times.
 */
export const newestPreviews = async (pullRequestIds: string[]): Promise<ReadonlySet<string>> => {
  if (pullRequestIds.length === 0) return new Set();
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT DISTINCT ON ("pullRequestId") "id" FROM "git_preview"
    WHERE "pullRequestId" IN (${Prisma.join(pullRequestIds)}) AND "status" = 'READY'
    ORDER BY "pullRequestId", COALESCE("completedAt", "createdAt") DESC, "id" DESC`;
  return new Set(rows.map((row) => row.id));
};

/** Whether a preview's link works: it is ready, it was made less than 30 days ago, and
 *  its pull request, if it has one, is not closed and has no newer ready preview. */
export const isLivePreview = (
  { id, status, completedAt, createdAt }: Lifetime,
  pullRequest: PullRequestState,
  newest: ReadonlySet<string>,
): boolean =>
  status === 'READY' &&
  Date.now() - (completedAt ?? createdAt).getTime() < PREVIEW_LIFETIME_MS &&
  (pullRequest === null || (pullRequest.state !== 'closed' && newest.has(id)));

/** What the dashboard reads of a preview: never its stored content, and its token only in a link that works. */
export const LISTED_PREVIEW = {
  id: true,
  status: true,
  url: true,
  error: true,
  createdAt: true,
  completedAt: true,
} satisfies Prisma.GitPreviewSelect;

/** A preview as the dashboard lists it. One whose link has stopped working reads EXPIRED and has no link. */
export const listedPreview = <T extends Lifetime & Pick<GitPreview, 'url'>>(
  preview: T,
  pullRequest: PullRequestState,
  newest: ReadonlySet<string>,
): T => {
  if (isLivePreview(preview, pullRequest, newest)) return preview;
  return { ...preview, url: null, status: ['READY', 'SUPERSEDED'].includes(preview.status) ? 'EXPIRED' : preview.status };
};
