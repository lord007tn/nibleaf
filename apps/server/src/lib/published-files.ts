import { prisma } from '@nibleaf/database';
import { logger } from '@nibleaf/logger';
import type { SnapshotProject } from '@nibleaf/shared/site';
import { LruCache } from './lru';

/** Characters of stored file names kept in memory, across all sites. */
const CACHE_CHARACTERS = 24 * 1024 * 1024;
/** Per name: what a Set entry takes besides the characters. */
const ENTRY_WEIGHT = 32;

interface PublishedFiles {
  /** The stored files that pages readers can open, the API reference and redirects use. */
  keys: ReadonlySet<string>;
  /** The site's settings as published. Readers see them with the live ones laid over. */
  settings: SnapshotProject;
}
type FileList = PublishedFiles | null;

/** By deployment id. A publish never changes, so neither does its list, nor that it has none. */
const lists = new LruCache<string, { files: FileList; weight: number }>(CACHE_CHARACTERS, (entry) => entry.weight);
const loading = new Map<string, Promise<FileList>>();

const parse = (keys: unknown, settings: unknown): FileList => {
  if (!Array.isArray(keys) || !keys.every((item): item is string => typeof item === 'string')) return null;
  if (!settings || typeof settings !== 'object' || !Array.isArray((settings as SnapshotProject).languages)) return null;
  return { keys: new Set(keys), settings: settings as SnapshotProject };
};

/**
 * The stored files that readers can reach in one publish, and its settings
 * (`readerKeys` and `chromeBase` of its asset reference index), or null when the publish has no usable list: one from
 * before the list existed, or too large to list. Throws when it can't be read.
 */
export const publishedFileList = (projectId: string, deploymentId: string): Promise<FileList> => {
  const known = lists.get(deploymentId);
  if (known) return Promise.resolve(known.files);
  const pending = loading.get(deploymentId);
  if (pending) return pending;
  const load = (async () => {
    // Only these parts: the whole index can be many megabytes.
    const rows = await prisma.$queryRaw<{ readerKeys: unknown; chromeBase: unknown }[]>`
      SELECT "assetReferenceIndex"->'readerKeys' AS "readerKeys", "assetReferenceIndex"->'chromeBase' AS "chromeBase" FROM "deployment" WHERE "id" = ${deploymentId} AND "projectId" = ${projectId}`;
    const files = parse(rows[0]?.readerKeys, rows[0]?.chromeBase);
    let weight = files ? JSON.stringify(files.settings).length : 1;
    for (const key of files?.keys ?? []) weight += key.length + ENTRY_WEIGHT;
    lists.set(deploymentId, { files, weight });
    return files;
  })().finally(() => loading.delete(deploymentId));
  loading.set(deploymentId, load);
  return load;
};

const LOG_INTERVAL_MS = 60 * 60 * 1000;
const MAX_LOGGED_FILES = 10_000;
/** When each file was last logged, oldest first. */
const logged = new Map<string, number>();

/** One line per file and hour, with nothing about the visitor. When more files
 *  than the limit were logged within the hour, others wait instead of repeating. */
export const logUnusedFile = (projectId: string, assetId: string, served: boolean): void => {
  const now = Date.now();
  for (const [id, at] of logged) {
    if (now - at < LOG_INTERVAL_MS) break;
    logged.delete(id);
  }
  if (logged.has(assetId) || logged.size >= MAX_LOGGED_FILES) return;
  logged.set(assetId, now);
  logger.info(
    { projectId, assetId, served },
    served ? 'File that no page readers can open uses was served (report only)' : 'File that no page readers can open uses was refused',
  );
};
