import { createLogger } from '@nibleaf/logger';
import { z } from 'zod';
import { envExtras } from '@/lib/env-extras';
import { compareReleases, releaseSchema, runningRelease } from '@/lib/releases';

const log = createLogger({ component: 'release-check' });

/** A static file attached to every release: no API quota, and nothing about
 *  this server is sent with the request. */
const LATEST_RELEASE_URL = 'https://github.com/lord007tn/nibleaf/releases/latest/download/self-host-release.json';
const TIMEOUT_MS = 3000;
const MAX_BYTES = 16 * 1024;
const SUCCESS_TTL_MS = 6 * 60 * 60 * 1000;
const FAILURE_TTL_MS = 10 * 60 * 1000;

const latestReleaseSchema = z.object({
  version: releaseSchema,
  /** The oldest release that can upgrade straight to this one. Older manifests lack it. */
  upgradeFrom: releaseSchema.optional().catch(undefined),
});
type LatestRelease = z.infer<typeof latestReleaseSchema>;

export type ReleaseCheck =
  | { state: 'disabled' | 'unavailable' }
  | {
      /** `unknown_build`: this build has no release version to compare. */
      state: 'current' | 'update_available' | 'unknown_build';
      latest: string;
      /** The release to install first, when this one is too old to upgrade straight to the latest. */
      upgradeFirst: string | null;
    };

const readLimited = async (response: Response): Promise<string> => {
  if (!response.body) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) throw new RangeError('The release file is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
};

const fetchLatestRelease = async (): Promise<LatestRelease> => {
  const response = await fetch(LATEST_RELEASE_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('The release file is not available.');
  }
  return latestReleaseSchema.parse(JSON.parse(await readLimited(response)));
};

let cached: { expiresAt: number; result: Promise<LatestRelease | null> } | undefined;

const latestRelease = (): Promise<LatestRelease | null> => {
  if (cached && cached.expiresAt > Date.now()) return cached.result;
  const entry: NonNullable<typeof cached> = { expiresAt: Date.now() + FAILURE_TTL_MS, result: Promise.resolve(null) };
  entry.result = fetchLatestRelease().then(
    (release) => {
      entry.expiresAt = Date.now() + SUCCESS_TTL_MS;
      return release;
    },
    (error: unknown) => {
      log.info({ error: error instanceof Error ? error.name : 'unknown' }, 'Could not check for a newer release');
      return null;
    },
  );
  cached = entry;
  return entry.result;
};

/** Whether a newer release exists. Only runs when a server admin opens Server
 *  status; nothing polls. */
export const checkRelease = async (): Promise<ReleaseCheck> => {
  if (!envExtras.RELEASE_CHECK_ENABLED) return { state: 'disabled' };
  const release = await latestRelease();
  if (!release) return { state: 'unavailable' };
  const { version: latest, upgradeFrom } = release;
  const running = runningRelease();
  if (!running) return { state: 'unknown_build', latest, upgradeFirst: null };
  if (compareReleases(running, latest) >= 0) return { state: 'current', latest, upgradeFirst: null };
  return { state: 'update_available', latest, upgradeFirst: upgradeFrom && compareReleases(running, upgradeFrom) < 0 ? upgradeFrom : null };
};
