import { posix } from 'node:path';
import { prisma } from '@nibleaf/database';
import { Hono } from 'hono';
import { getLiveChrome, getProjectAssetAccess, isPrivateSiteBrandingAsset } from '@/actions/sites';
import { notFound } from '@/errors';
import { streamStoredAsset } from '@/lib/asset-stream';
import type { HonoEnv } from '@/lib/hono/context';
import assetRoutes from './routes';

// Proxy stored assets through the API. This gives a stable, browser-reachable
// public URL for uploaded files without relying on anonymous bucket reads or
// presigned-URL expiry — the server fetches from storage internally and streams.
const PREFIX = /^\/api\/public\/assets\//;

/** Uploads are stored under `projects/<projectId>/assets/...` (see actions/assets.ts),
 *  so the owning project is recoverable from the key — required to honour takedowns. */
const PROJECT_KEY = /^projects\/([^/]+)\/assets\//;

/** Anything else a project stores, such as export artifacts, is served only by
 *  its own authenticated route. Keys outside `projects/` are not covered here. */
const PROJECT_SCOPED_KEY = /^projects\/[^/]+\//;

/** S3 reads a key with dot or empty segments literally and some compatible stores
 *  normalize it, so a check and the read could reach different objects. Refuse any
 *  such key that could touch `projects/`; other keys stay as they were. */
const isAmbiguousProjectKey = (key: string): boolean => {
  if (key.includes('\\')) return true;
  const normalized = posix.normalize(key).replace(/^(?:\.{0,2}\/)+/, '');
  return normalized !== key && (key.startsWith('projects/') || normalized.startsWith('projects/'));
};

const app = new Hono<HonoEnv>().get('/*', ...assetRoutes.get, async (ctx) => {
  // Derive the object key from the path (Hono's wildcard param isn't reliable for
  // multi-segment keys); decode in case the browser percent-encoded segments.
  const key = decodeURIComponent(ctx.req.path.replace(PREFIX, ''));
  if (!key) {
    throw notFound('asset');
  }
  const projectId = PROJECT_KEY.exec(key)?.[1];
  if (isAmbiguousProjectKey(key) || (!projectId && PROJECT_SCOPED_KEY.test(key))) {
    throw notFound('asset', { key });
  }
  if (!projectId) return streamStoredAsset(ctx, key, false);
  const [asset, live] = await Promise.all([
    prisma.asset.findUnique({ where: { key }, select: { id: true, projectId: true } }),
    getLiveChrome(projectId),
  ]);
  if (asset?.projectId !== projectId || !live || live.takedownAt) throw notFound('asset', { key });
  // Readers may load only assets that the pages they can read (or the site
  // chrome) reference; members of the site may load all of them.
  const viewer = await getProjectAssetAccess(projectId, { id: asset.id, key }, ctx.req.raw.headers, live);
  // A private site's sign-in screen shows its own logo to visitors who can't read it yet.
  if (!viewer && !(await isPrivateSiteBrandingAsset(projectId, key, live))) {
    throw notFound('asset', { key });
  }
  return streamStoredAsset(ctx, key, viewer?.kind !== 'public');
});

export default app;
