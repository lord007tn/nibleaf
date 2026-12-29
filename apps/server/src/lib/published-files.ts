import { prisma } from '@nibleaf/database';
import { logger } from '@nibleaf/logger';
import { LruCache } from './lru';

/** Characters of stored file names kept in memory, across all sites. */
const CACHE_CHARACTERS = 24 * 1024 * 1024;
/** Per name: what a Set entry takes besides the characters. */
const ENTRY_WEIGHT = 32;

type FileList = ReadonlySet<string> | null;

/** By deployment id. A publish never changes, so neither does its list, nor that it has none. */
const lists = new LruCache<string, { files: FileList; weight: number }>(CACHE_CHARACTERS, (entry) => entry.weight);
const loading = new Map<string, Promise<FileList>>();

const parse = (value: unknown): FileList =>
  Array.isArray(value) && value.every((item): item is string => typeof item === 'string') ? new Set(value) : null;

/**
 * The stored files that readers can reach in one publish (`readerKeys` of its
 * asset reference index), or null when the publish has no usable list: one from
 * before the list existed, or too large to list. Throws when it can't be read.
 */
export const publishedFileList = (projectId: string, deploymentId: string): Promise<FileList> => {
  const known = lists.get(deploymentId);
  if (known) return Promise.resolve(known.files);
  const pending = loading.get(deploymentId);
  if (pending) return pending;
  const load = (async () => {
    // Only the list: the whole index can be many megabytes.
    const rows = await prisma.$queryRaw<{ readerKeys: unknown }[]>`
      SELECT "assetReferenceIndex"->'readerKeys' AS "readerKeys" FROM "deployment" WHERE "id" = ${deploymentId} AND "projectId" = ${projectId}`;
    const files = parse(rows[0]?.readerKeys);
    let weight = 1;
    for (const key of files ?? []) weight += key.length + ENTRY_WEIGHT;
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
