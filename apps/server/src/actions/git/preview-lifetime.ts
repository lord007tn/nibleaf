import type { GitPreview } from '@nibleaf/database';

const PREVIEW_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

/** Whether a preview's link works: it is ready, no newer preview or closed pull
 *  request has retired it, and it was made less than 30 days ago. */
export const isLivePreview = ({ status, completedAt, createdAt }: Pick<GitPreview, 'status' | 'completedAt' | 'createdAt'>): boolean =>
  status === 'READY' && Date.now() - (completedAt ?? createdAt).getTime() < PREVIEW_LIFETIME_MS;

/** A preview as the dashboard lists it. One whose link has stopped working reads EXPIRED and has no link. */
export const listedPreview = <T extends Pick<GitPreview, 'status' | 'completedAt' | 'createdAt' | 'url'>>(preview: T): T => {
  if (isLivePreview(preview)) return preview;
  return { ...preview, url: null, status: ['READY', 'SUPERSEDED'].includes(preview.status) ? 'EXPIRED' : preview.status };
};
