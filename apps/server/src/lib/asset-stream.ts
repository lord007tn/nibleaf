import { Readable } from 'node:stream';
import { getObjectStream, headObject } from '@nibleaf/storage';
import type { Context } from 'hono';
import { notFound } from '@/errors';
import { publicAssetResponseHeaders } from './asset-response';
import { deliveryCacheHeaders } from './delivery-cache';
import type { HonoEnv } from './hono/context';

/** Streams a stored file the visitor may load. A private answer depends on who asks, so no shared cache keeps it. */
export const streamStoredAsset = async (ctx: Context<HonoEnv>, key: string, isPrivate: boolean) => {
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
  for (const [name, value] of Object.entries(deliveryCacheHeaders(isPrivate, 'public, max-age=86400'))) {
    ctx.header(name, value);
  }
  // A private site's images and files stay out of image search too.
  if (isPrivate) ctx.header('X-Robots-Tag', 'noindex, nofollow');
  return ctx.body(Readable.toWeb(stream) as ReadableStream);
};
