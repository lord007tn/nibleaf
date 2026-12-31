import type { AnalyticsEventEnvelope } from '@nibleaf/clickhouse';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ createJob: vi.fn() }));
vi.mock('@nibleaf/bullmq', async (original) => ({ ...(await original<typeof import('@nibleaf/bullmq')>()), createJob: mocks.createJob }));
vi.mock('@nibleaf/database', () => ({
  Prisma: {},
  prisma: { project: { findUnique: async () => ({ id: 'site', dataTenantId: 'tenant', accessMode: 'PUBLIC', config: {} }) } },
  markAnalyticsStoragePending: async () => ({ accepted: true }),
  markUsageStoragePending: async () => undefined,
  markUsageStorageQueued: async () => undefined,
}));

import { trackProjectEvents } from './analytics';

/** What is really queued when a visitor on `network` searches. */
const queued = async (network: string): Promise<AnalyticsEventEnvelope> => {
  mocks.createJob.mockClear();
  mocks.createJob.mockImplementation(async (...a) => a);
  await trackProjectEvents('site', [{ name: 'search_query_submitted', query: 'api key' }], {
    source: 'public_site',
    consentState: 'granted',
    sessionId: 'session-id',
    eventId: '891a044d-3a50-4c78-9230-947e5e306101',
    network,
  });
  expect(mocks.createJob).toHaveBeenCalledOnce();
  const envelope: AnalyticsEventEnvelope = mocks.createJob.mock.calls[0]?.[1].data.envelope;
  expect(JSON.stringify(envelope)).not.toContain('203.0.113');
  return { ...envelope, occurredAt: '', receivedAt: '' };
};

describe('the queued event', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-01T12:00:00.000Z') }));
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it.each([
    ['no salt, analytics disabled', 'disabled', ''],
    ['the salt published in docker-compose.yml', 'dual_write', 'local-analytics-salt-change-in-production'],
  ])('says nothing about the network with %s', async (_label, mode, salt) => {
    vi.stubEnv('ANALYTICS_MODE', mode);
    vi.stubEnv('ANALYTICS_HASH_SALT', salt);
    const event = await queued('203.0.113.7');
    expect(event.anonymousUserHash).not.toMatch(/^v1/u);
    expect(await queued('203.0.113.8')).toEqual(event);
  });

  it('tells networks apart with a secret salt', async () => {
    vi.stubEnv('ANALYTICS_MODE', 'dual_write');
    vi.stubEnv('ANALYTICS_HASH_SALT', 'a-secret-only-this-server-has');
    const event = await queued('203.0.113.7');
    expect(event.anonymousUserHash).toMatch(/^v1/u);
    expect((await queued('203.0.113.8')).anonymousUserHash).not.toBe(event.anonymousUserHash);
  });
});
