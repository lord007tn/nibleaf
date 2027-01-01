import { LruCache } from './lru';

// Only public response bodies belong here. Every lookup follows the live
// access check, and every key starts with the canonical project id.
export const llmsTxtCache = new LruCache<string, string>(50);
export const llmsFullTxtCache = new LruCache<string, string>(50);
export const siteOgImages = new LruCache<string, Buffer>(16 * 1024 * 1024, (image) => image.byteLength);
export const pendingSiteOg = new Map<string, { image: Promise<Buffer>; invalidated: boolean }>();

export const purgePublishedResponses = (projectId: string): void => {
  const prefix = `${projectId}:`;
  for (const cache of [llmsTxtCache, llmsFullTxtCache, siteOgImages]) {
    for (const key of cache.keys()) if (key.startsWith(prefix)) cache.delete(key);
  }
  // Count active renders against the concurrency limit until they finish,
  // but don't let them refill the cache after the purge.
  for (const [key, render] of pendingSiteOg) if (key.startsWith(prefix)) render.invalidated = true;
};
