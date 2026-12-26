import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ clients: [] as Array<{ emit: (event: string) => void; disconnect: ReturnType<typeof vi.fn> }>, set: vi.fn() }));
vi.mock('ioredis', () => ({
  Redis: class {
    private readonly handlers = new Map<string, () => void>();
    set = mocks.set;
    disconnect = vi.fn();
    constructor() {
      mocks.clients.push(this);
    }
    on(event: string, handler: () => void) {
      this.handlers.set(event, handler);
    }
    emit(event: string) {
      this.handlers.get(event)?.();
    }
  },
}));

import { readWorkerHeartbeat, startWorkerHeartbeat, type WorkerHeartbeat, writeWorkerHeartbeat } from './heartbeat';

const report: WorkerHeartbeat = { revision: 'a'.repeat(40), queues: 'ok', email: 'smtp' };

/** One key with a lifetime, on the fake clock. */
const store = () => {
  let entry: { value: string; expiresAt: number } | null = null;
  const live = () => (entry && entry.expiresAt > Date.now() ? entry : null);
  return {
    put: (value: string, ttl: number) => {
      entry = { value, expiresAt: Date.now() + ttl };
    },
    redis: {
      set: async (_key: string, value: string, _unit: string, ttl: number) => {
        entry = { value, expiresAt: Date.now() + ttl };
        return 'OK';
      },
      get: async () => live()?.value ?? null,
      pttl: async () => {
        const current = live();
        return current ? current.expiresAt - Date.now() : -2;
      },
    } as never,
  };
};

beforeEach(() => {
  vi.useFakeTimers();
  mocks.clients.length = 0;
  mocks.set.mockReset().mockResolvedValue('OK');
});
afterEach(() => vi.useRealTimers());

describe('worker heartbeat', () => {
  it('reads back a fresh report', async () => {
    const { redis } = store();
    await writeWorkerHeartbeat(redis, report);
    vi.advanceTimersByTime(60_000);
    expect(await readWorkerHeartbeat(redis)).toEqual({ ...report, stale: false });
  });

  it('marks a report stale once the worker has missed three', async () => {
    const { redis } = store();
    await writeWorkerHeartbeat(redis, report);
    vi.advanceTimersByTime(91_000);
    expect(await readWorkerHeartbeat(redis)).toEqual({ ...report, stale: true });
  });

  it('has no report before the first one, and none once it has expired', async () => {
    const { redis } = store();
    expect(await readWorkerHeartbeat(redis)).toBeNull();
    await writeWorkerHeartbeat(redis, report);
    vi.advanceTimersByTime(31 * 24 * 60 * 60 * 1000);
    expect(await readWorkerHeartbeat(redis)).toBeNull();
  });

  it.each(['{not json', '{}', '"text"', JSON.stringify({ ...report, queues: 'elsewhere' })])('ignores an unreadable report: %s', async (value) => {
    const { put, redis } = store();
    put(value, 1000);
    expect(await readWorkerHeartbeat(redis)).toBeNull();
  });
});

describe('startWorkerHeartbeat', () => {
  it('reports when connected, then every 30 seconds, until stopped', async () => {
    const stop = startWorkerHeartbeat(async () => report, vi.fn());
    mocks.clients[0]?.emit('ready');
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.set).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocks.set).toHaveBeenCalledTimes(3);
    stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocks.set).toHaveBeenCalledTimes(3);
    expect(mocks.clients[0]?.disconnect).toHaveBeenCalledOnce();
  });

  it('hands a failed report to onError and keeps going', async () => {
    const onError = vi.fn();
    mocks.set.mockRejectedValueOnce(new Error('unreachable'));
    const stop = startWorkerHeartbeat(async () => report, onError);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onError).toHaveBeenCalledOnce();
    expect(mocks.set).toHaveBeenCalledTimes(2);
    stop();
  });
});
