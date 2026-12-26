import { Redis } from 'ioredis';
import { z } from 'zod';
import { producerConnectionConfig } from './redis';

/*
 * The worker has no address the API can reach, so it reports its own state
 * through the Redis both already share. The report holds states only: no
 * hosts, provider errors or credentials.
 */

const HEARTBEAT_KEY = 'nibleaf:worker-heartbeat';
const BEAT_INTERVAL_MS = 30_000;
/** Three missed reports. */
const STALE_AFTER_MS = 90_000;
/**
 * Kept long after it goes stale, so a worker that stopped ("last heard from an
 * hour ago") can be told apart from one that never reported: a worker image
 * from before this key existed, or an install that was just upgraded.
 */
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

const heartbeatSchema = z.object({
  revision: z.string().max(100),
  queues: z.enum(['ok', 'unavailable']),
  /** The provider this worker sends through, or why it sends nothing. */
  email: z.enum(['postmark', 'smtp', 'misconfigured', 'disabled']),
});

export type WorkerHeartbeat = z.infer<typeof heartbeatSchema>;

/** With several workers the last one to write wins, and none deletes the key on
 *  shutdown: in a rolling deploy the old worker would erase the new one's report. */
export const writeWorkerHeartbeat = async (redis: Pick<Redis, 'set'>, value: WorkerHeartbeat): Promise<void> => {
  await redis.set(HEARTBEAT_KEY, JSON.stringify(value), 'PX', RETENTION_MS);
};

/**
 * The last report, or null when there is none (or it is unreadable). Its age
 * comes from the key's remaining lifetime, so the two hosts' clocks are never
 * compared.
 */
export const readWorkerHeartbeat = async (redis: Pick<Redis, 'get' | 'pttl'>): Promise<(WorkerHeartbeat & { stale: boolean }) | null> => {
  const [raw, remainingMs] = await Promise.all([redis.get(HEARTBEAT_KEY), redis.pttl(HEARTBEAT_KEY)]);
  if (raw === null || remainingMs <= 0) return null;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = heartbeatSchema.safeParse(json);
  return parsed.success ? { ...parsed.data, stale: RETENTION_MS - remainingMs > STALE_AFTER_MS } : null;
};

/**
 * Report now and every 30 seconds until the returned function is called. Uses
 * its own fail-fast connection, and a failed report only reaches `onError`: it
 * never affects the queues.
 */
export const startWorkerHeartbeat = (inspect: () => Promise<WorkerHeartbeat>, onError: (error: unknown) => void): (() => void) => {
  let stopped = false;
  const redis = new Redis({ ...producerConnectionConfig, protocol: 2 });
  const beat = async () => {
    try {
      await writeWorkerHeartbeat(redis, await inspect());
    } catch (error) {
      if (!stopped) onError(error);
    }
  };
  // ioredis reports connection failures as events; the next beat reports them.
  redis.on('error', () => undefined);
  redis.on('ready', beat);
  const timer = setInterval(beat, BEAT_INTERVAL_MS);
  return () => {
    stopped = true;
    clearInterval(timer);
    redis.disconnect();
  };
};
