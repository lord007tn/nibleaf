import { posix } from 'node:path';
import { Readable } from 'node:stream';
import { prisma } from '@nibleaf/database';
import { getObjectStream, headObject } from '@nibleaf/storage';
import { Hono } from 'hono';
import { getProjectAssetAccess, isPrivateSiteBrandingAsset, isProjectTakenDown } from '@/actions/sites';
import { notFound } from '@/errors';
import { publicAssetResponseHeaders } from '@/lib/asset-response';
import { deliveryCacheHeaders } from '@/lib/delivery-cache';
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
  const asset = projectId ? await prisma.asset.findUnique({ where: { key }, select: { id: true, projectId: true } }) : null;
  if (projectId && asset?.projectId !== projectId) throw notFound('asset', { key });
  // Moderation: a taken-down project's hosted files (the usual phishing/DMCA
  // payload) must stop being served, not just its pages.
  if (projectId && (await isProjectTakenDown(projectId))) {
    throw notFound('asset', { key });
  }
  // Readers may load only assets that the pages they can read (or the site
  // chrome) reference; members of the site may load all of them.
  const viewer = projectId && asset ? await getProjectAssetAccess(projectId, { id: asset.id, key }, ctx.req.raw.headers) : null;
  // A private site's sign-in screen shows its own logo to visitors who can't read it yet.
  const signInBranding = Boolean(projectId && !viewer && (await isPrivateSiteBrandingAsset(projectId, key)));
  if (projectId && !viewer && !signInBranding) {
    throw notFound('asset', { key });
  }
  const head = await headObject(key).catch(() => null);
  if (!head) {
    throw notFound('asset', { key });
  }
  const stream = await getObjectStream(key);
  const headers = publicAssetResponseHeaders(head.ContentType);
  ctx.header('Content-Type', headers.contentType);
  if (headers.contentDisposition) {
    ctx.header('Content-Disposition', headers.contentDisposition);
  }
  if (headers.contentSecurityPolicy) {
    ctx.header('Content-Security-Policy', headers.contentSecurityPolicy);
  }
  // Long-lived but NOT immutable: a taken-down asset must become unreachable in
  // caches within a day rather than being pinned for a year.
  // Reader/workspace responses vary by a private session cookie and must never
  // enter a shared cache. Public assets retain the historical one-day policy.
  const isPrivate = signInBranding || Boolean(viewer && viewer.kind !== 'public');
  for (const [name, value] of Object.entries(deliveryCacheHeaders(isPrivate, 'public, max-age=86400'))) {
    ctx.header(name, value);
  }
  // A private site's images and files stay out of image search too.
  if (isPrivate) ctx.header('X-Robots-Tag', 'noindex, nofollow');
  return ctx.body(Readable.toWeb(stream) as ReadableStream);
});

export default app;
