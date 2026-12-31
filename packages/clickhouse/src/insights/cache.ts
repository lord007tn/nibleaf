import { getClickHouseClient } from '../client';
import { clickHouseReadsEnabled, keys } from '../keys';
import type { InsightsScope } from './reader';
import type { InsightsMeta } from './types';

export interface InsightsProjectStatus {
  deleted: boolean;
  lastEventAt: string | null;
}

export const readInsightsProjectStatus = async (scope: InsightsScope): Promise<InsightsProjectStatus> => {
  const result = await (scope.client ?? getClickHouseClient()).query({
    query: `SELECT (SELECT count() FROM analytics_deletion_tombstones FINAL WHERE tenant_id = {tenant:String} AND project_id = {project:String}) AS deleted,
      formatDateTime(maxOrNull(last_human_event_at), '%FT%T.%fZ', 'UTC') AS lastEventAt
      FROM analytics_project_activity FINAL WHERE tenant_id = {tenant:String} AND project_id = {project:String}`,
    query_params: { tenant: scope.tenantId, project: scope.projectId },
    format: 'JSONEachRow',
  });
  const row = (await result.json<{ deleted: number; lastEventAt: string | null }>())[0];
  return { deleted: Number(row?.deleted ?? 0) > 0, lastEventAt: Number(row?.deleted ?? 0) > 0 ? null : (row?.lastEventAt ?? null) };
};

const cache = new Map<string, { tenantId: string; projectId: string; expires: number; value: unknown }>();
const ttlMs = 30_000;

export const invalidateInsightsCache = (tenantId: string, projectId: string): void => {
  for (const [key, entry] of cache) if (entry.tenantId === tenantId && entry.projectId === projectId) cache.delete(key);
};

const remember = (key: string, scope: { tenantId: string; projectId: string }, value: unknown, expires = Date.now() + ttlMs): void => {
  cache.set(key, { tenantId: scope.tenantId, projectId: scope.projectId, expires, value: structuredClone(value) });
  if (cache.size > 128) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
};

/** Called by server actions after authorization and current privacy settings.
 * Cache hits still perform the single erasure/freshness preflight. This keeps
 * erasure immediate across API/worker processes, without a distributed cache
 * invalidation race. Query failures are never retained. */
export const withInsightsCache = async <T extends { meta: InsightsMeta }>(
  scope: InsightsScope,
  normalizedKey: string,
  load: (scope: InsightsScope) => Promise<T>,
): Promise<T> => {
  if (!clickHouseReadsEnabled(keys().ANALYTICS_MODE)) return load(scope);
  const key = JSON.stringify([scope.tenantId, scope.projectId, scope.visibility, normalizedKey]);
  const entry = cache.get(key);
  if (entry && entry.expires > Date.now()) {
    try {
      const status = await readInsightsProjectStatus(scope);
      if (status.deleted) {
        invalidateInsightsCache(scope.tenantId, scope.projectId);
        return load({ ...scope, preflight: status });
      }
      cache.delete(key);
      cache.set(key, entry);
      // Every entry is loaded using this exact endpoint/query key. Return a copy
      // so response enrichment cannot mutate another request's cached result.
      const value = structuredClone(entry.value) as T;
      return { ...value, meta: { ...value.meta, lastEventAt: status.lastEventAt } };
    } catch {
      return load({ ...scope, preflight: null });
    }
  }
  if (entry) cache.delete(key);
  const value = await load(scope);
  if (value.meta.availability === 'complete' || value.meta.availability === 'partial') remember(key, scope, value);
  return value;
};

/** The same cache for reads of saved conversations, which have no `meta`. What
 * has been deleted is part of the key and read first every time, so a deleted
 * question is never served from here, whichever server deleted it. Nor is one
 * whose retention has ended: the entry ends with the first of its rows. */
export const withAiConversationCache = async <T extends { expiresInMs: number }>(
  scope: Pick<InsightsScope, 'tenantId' | 'projectId' | 'client'>,
  normalizedKey: string,
  load: () => Promise<T[]>,
): Promise<T[]> => {
  let key: string;
  try {
    const result = await (scope.client ?? getClickHouseClient()).query({
      query: `SELECT count() AS deletions, max(deleted_at) AS latest FROM ai_conversation_deletions FINAL
        WHERE tenant_id = {tenant:String} AND project_id = {project:String}`,
      query_params: { tenant: scope.tenantId, project: scope.projectId },
      format: 'JSONEachRow',
    });
    key = JSON.stringify(['ai-conversations', scope.tenantId, scope.projectId, normalizedKey, await result.json()]);
  } catch {
    return load();
  }
  const entry = cache.get(key);
  if (entry && entry.expires > Date.now()) return structuredClone(entry.value) as T[];
  cache.delete(key);
  // Counted from before the read, so a slow one can't stretch it.
  const startedAt = Date.now();
  const value = await load();
  const keepMs = Math.min(ttlMs, ...value.map((row) => row.expiresInMs));
  if (keepMs > 0) remember(key, scope, value, startedAt + keepMs);
  return value;
};
