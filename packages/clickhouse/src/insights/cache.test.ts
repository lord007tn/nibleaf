import type { ClickHouseClient } from '@clickhouse/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invalidateInsightsCache, withAiConversationCache, withInsightsCache } from './cache';
import { resolveInsightsMeta } from './period';

describe('AI conversation cache', () => {
  const query = vi.fn();
  const scope = { tenantId: 'cache-tenant', projectId: 'cache-ai', client: { query } as unknown as ClickHouseClient };
  const deletions = (count: number) => query.mockResolvedValue({ json: async () => [{ deletions: count, latest: `2026-11-06 00:00:0${count}` }] });
  const DAY = 86_400_000;
  const load = vi.fn(async () => [{ question: 'How do I install it?', expiresInMs: DAY }]);
  beforeEach(() => {
    vi.useRealTimers();
    invalidateInsightsCache(scope.tenantId, scope.projectId);
    load.mockClear();
    query.mockReset();
    deletions(0);
  });
  afterEach(() => vi.useRealTimers());
  it('reuses a read for 30 seconds, per website and inputs', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const first = await withAiConversationCache(scope, 'questions/50', load);
    const second = await withAiConversationCache(scope, 'questions/50', load);
    expect(load).toHaveBeenCalledOnce();
    expect(second).toEqual(first);
    expect(second).not.toBe(first);
    await withAiConversationCache(scope, 'questions/10', load);
    await withAiConversationCache({ ...scope, projectId: 'cache-ai-other' }, 'questions/50', load);
    await withAiConversationCache({ ...scope, tenantId: 'cache-tenant-other' }, 'questions/50', load);
    expect(load).toHaveBeenCalledTimes(4);
    vi.setSystemTime(Date.now() + 30_001);
    await withAiConversationCache(scope, 'questions/50', load);
    expect(load).toHaveBeenCalledTimes(5);
  });
  it('never returns a question past the end of its retention', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const rows = [
      { question: 'kept', expiresInMs: DAY },
      { question: 'expires soon', expiresInMs: 10_000 },
    ];
    // The database measured the 10 seconds before a slow answer arrived.
    const slow = vi.fn(async () => {
      vi.setSystemTime(Date.now() + 4000);
      return rows;
    });
    await withAiConversationCache(scope, 'questions/50', slow);
    vi.setSystemTime(Date.now() + 5999);
    await withAiConversationCache(scope, 'questions/50', slow);
    expect(slow).toHaveBeenCalledOnce();
    vi.setSystemTime(Date.now() + 1);
    slow.mockResolvedValue([{ question: 'kept', expiresInMs: DAY }]);
    expect(await withAiConversationCache(scope, 'questions/50', slow)).toEqual([{ question: 'kept', expiresInMs: DAY }]);
    expect(slow).toHaveBeenCalledTimes(2);
  });
  it('keeps nothing when it is not known how long a question may be kept', async () => {
    const unknown = vi.fn(async () => [{ question: 'kept', expiresInMs: Number.NaN }]);
    await withAiConversationCache(scope, 'questions/50', unknown);
    await withAiConversationCache(scope, 'questions/50', unknown);
    expect(unknown).toHaveBeenCalledTimes(2);
  });
  it('reads again as soon as a conversation is deleted, also by another server', async () => {
    await withAiConversationCache(scope, 'questions/50', load);
    deletions(1);
    await withAiConversationCache(scope, 'questions/50', load);
    expect(load).toHaveBeenCalledTimes(2);
  });
  it('keeps nothing when the read or the deletion check fails', async () => {
    await expect(withAiConversationCache(scope, 'questions/50', () => Promise.reject(new Error('unavailable')))).rejects.toThrow('unavailable');
    await withAiConversationCache(scope, 'questions/50', load);
    query.mockRejectedValue(new Error('unavailable'));
    await withAiConversationCache(scope, 'questions/50', load);
    await withAiConversationCache(scope, 'questions/50', load);
    expect(load).toHaveBeenCalledTimes(3);
  });
});

describe('scoped insights cache', () => {
  const query = vi.fn();
  const scope = {
    tenantId: 'cache-tenant',
    projectId: 'cache-project',
    visibility: 'visible' as const,
    meta: resolveInsightsMeta({ range: '7d', timezone: 'UTC', compare: 'none' }),
    client: { query } as unknown as ClickHouseClient,
  };
  afterEach(() => vi.unstubAllEnvs());
  beforeEach(() => {
    vi.stubEnv('ANALYTICS_MODE', 'clickhouse');
    invalidateInsightsCache(scope.tenantId, scope.projectId);
    query.mockReset().mockResolvedValue({ json: async () => [{ deleted: 0, lastEventAt: '2026-11-06T00:00:00.000Z' }] });
  });
  it('reuses results while checking erasure/freshness and isolates tenants', async () => {
    const load = vi.fn(async () => ({ meta: scope.meta, count: 42 }));
    await withInsightsCache(scope, 'overview/7d', load);
    const cached = await withInsightsCache(scope, 'overview/7d', load);
    expect(load).toHaveBeenCalledOnce();
    expect(query).toHaveBeenCalledOnce();
    expect(query.mock.calls[0]?.[0].query).toContain('FROM analytics_project_activity FINAL');
    expect(query.mock.calls[0]?.[0].query).not.toContain('FROM analytics_events');
    expect(cached.meta.lastEventAt).toBe('2026-11-06T00:00:00.000Z');
    await withInsightsCache({ ...scope, tenantId: 'another' }, 'overview/7d', load);
    expect(load).toHaveBeenCalledTimes(2);
  });
  it('never caches unavailable responses and bypasses erased scopes', async () => {
    const load = vi.fn(async () => ({ meta: { ...scope.meta, availability: 'unavailable' as const } }));
    await withInsightsCache(scope, 'search', load);
    await withInsightsCache(scope, 'search', load);
    expect(load).toHaveBeenCalledTimes(2);
    const available = vi.fn(async () => ({ meta: scope.meta }));
    await withInsightsCache(scope, 'overview', available);
    query.mockResolvedValue({ json: async () => [{ deleted: 1, lastEventAt: null }] });
    await withInsightsCache(scope, 'overview', available);
    expect(available).toHaveBeenLastCalledWith(expect.objectContaining({ preflight: { deleted: true, lastEventAt: null } }));
  });
});
