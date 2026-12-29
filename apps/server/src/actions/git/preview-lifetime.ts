import type { GitPreview, GitPullRequest, Prisma } from '@nibleaf/database';

const PREVIEW_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

type Lifetime = Pick<GitPreview, 'status' | 'completedAt' | 'createdAt'>;
type PullRequestState = Pick<GitPullRequest, 'state'> | null;

/** Whether a preview's link works: it is ready, no newer preview has retired
 *  it, its pull request is not closed, and it was made less than 30 days ago. */
export const isLivePreview = ({ status, completedAt, createdAt }: Lifetime, pullRequest: PullRequestState): boolean =>
  status === 'READY' && pullRequest?.state !== 'closed' && Date.now() - (completedAt ?? createdAt).getTime() < PREVIEW_LIFETIME_MS;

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
export const listedPreview = <T extends Lifetime & Pick<GitPreview, 'url'>>(preview: T, pullRequest: PullRequestState): T => {
  if (isLivePreview(preview, pullRequest)) return preview;
  return { ...preview, url: null, status: ['READY', 'SUPERSEDED'].includes(preview.status) ? 'EXPIRED' : preview.status };
};
