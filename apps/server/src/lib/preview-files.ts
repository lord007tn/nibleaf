import { createHash } from 'node:crypto';
import { prisma } from '@nibleaf/database';
import { assetKeysIn } from '@nibleaf/shared/asset-references';
import type { SiteSnapshot } from '@nibleaf/shared/site';
import { TtlCache } from './lru';

interface PreviewFiles {
  projectId: string;
  keys: ReadonlySet<string>;
}

/** The site's stored files that a preview's pages use. The preview shows pages only: no groups, no hidden pages. */
const previewFiles = async (snapshot: SiteSnapshot): Promise<PreviewFiles> => {
  const projectId = snapshot.project.id;
  const shown = snapshot.pages.filter((page) => page.kind === 'PAGE' && !page.hidden);
  const stored = await prisma.asset.findMany({ where: { projectId }, select: { key: true } });
  return {
    projectId,
    keys: assetKeysIn(
      shown,
      stored.map((asset) => asset.key),
    ),
  };
};

/** One page shows many images: the preview is read once for them, for one visitor. */
const recent = new TtlCache<string, Promise<PreviewFiles>>(100, 15_000);

export const invalidatePreviewFiles = (projectId: string): void => {
  for (const key of recent.keys()) if (key.startsWith(`${projectId}:`)) recent.delete(key);
};

/** Whether a page of the preview uses a stored file. `open` reads the preview for
 *  this visitor, and throws when they may not see it. */
export const previewUsesFile = async (request: {
  token: string;
  key: string;
  headers: Headers;
  open: () => Promise<SiteSnapshot>;
  canRead: (projectId: string, headers: Headers) => Promise<boolean>;
}): Promise<boolean> => {
  const { token, key, headers } = request;
  const owner = /^projects\/([^/]+)\/assets\//.exec(key)?.[1];
  if (!owner) return false;
  const visitor = createHash('sha256')
    .update(JSON.stringify([token, headers.get('cookie'), headers.get('authorization')]))
    .digest('hex');
  const cacheKey = `${owner}:${visitor}`;
  let files = recent.get(cacheKey);
  if (!files) {
    files = request.open().then(previewFiles);
    recent.set(cacheKey, files);
    files.catch(() => {
      if (recent.get(cacheKey) === files) recent.delete(cacheKey);
    });
  }
  const { projectId, keys } = await files;
  // Cached file references never authorize a visitor.
  return owner === projectId && keys.has(key) && request.canRead(projectId, headers);
};
