import { readWorkerHeartbeat } from '@nibleaf/bullmq/heartbeat';
import { getAnalyticsHealth } from '@nibleaf/clickhouse';
import { type MigrationStatus, prisma, readMigrationStatus } from '@nibleaf/database';
import { createLogger } from '@nibleaf/logger';
import { getQdrantClient } from '@nibleaf/qdrant';
import { resolveWorkspaceAi } from '@nibleaf/search/workspace';
import { checkBucket } from '@nibleaf/storage';
import { env } from '@/env';
import { aiSpendRedis } from '@/lib/ai-search/quota';
import { cloudflareDomains, emailProviderId, storageProviderId } from '@/lib/configured-services';
import { runningRelease } from '@/lib/releases';

const log = createLogger({ component: 'server-status' });

const PROBE_TIMEOUT_MS = 2000;
/** Repeated opens and refreshes share one round of checks. */
const RESULT_TTL_MS = 5000;

type ServiceStatus =
  /** Answered a check just now. */
  | 'working'
  /** Its settings are present. Checking it would cost money or send mail, so nothing was sent. */
  | 'configured'
  | 'needs_attention'
  | 'not_responding'
  | 'not_set_up'
  /** There is nothing to judge it by. */
  | 'unknown';

/** What to fix. A closed list on purpose: a service's own error can contain
 *  hosts and credentials, so it is never returned or logged. */
type ServiceIssue =
  | 'migrations_pending'
  | 'migrations_failed'
  | 'migrations_unknown'
  | 'database_newer'
  | 'worker_no_report'
  | 'worker_queues'
  | 'worker_revision'
  | 'storage_refused'
  | 'storage_missing'
  | 'email_missing'
  | 'search_missing'
  | 'search_collection'
  | 'search_model'
  | 'search_refused'
  | 'analytics_outdated'
  | 'domains_incomplete';

interface ServiceReading {
  status: ServiceStatus;
  issue: ServiceIssue | null;
}

const reading = (status: ServiceStatus, issue: ServiceIssue | null = null): ServiceReading => ({ status, issue });
const NOT_RESPONDING = reading('not_responding');

class ProbeTimeout extends Error {
  override name = 'ProbeTimeout';
}

/** Run one check with a time limit. A throw or a timeout becomes `fallback`,
 *  so one bad service can neither fail nor delay the page. */
const probe = async <T>(service: string, fallback: T, run: (signal: AbortSignal) => Promise<T>): Promise<T> => {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  try {
    const limit = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new ProbeTimeout());
        controller.abort();
      }, PROBE_TIMEOUT_MS);
    });
    return await Promise.race([run(controller.signal), limit]);
  } catch (error) {
    log.warn({ service, error: error instanceof Error ? error.name : 'unknown' }, 'Service check failed');
    return fallback;
  } finally {
    clearTimeout(timer);
  }
};

const MIGRATION_READING: Record<MigrationStatus, ServiceReading> = {
  up_to_date: reading('working'),
  pending: reading('needs_attention', 'migrations_pending'),
  failed: reading('needs_attention', 'migrations_failed'),
  database_newer: reading('needs_attention', 'database_newer'),
  unknown: reading('unknown', 'migrations_unknown'),
};

type Heartbeat = Awaited<ReturnType<typeof readWorkerHeartbeat>>;

const readQueue = () =>
  probe('queue', { queue: NOT_RESPONDING, heartbeat: undefined as Heartbeat | undefined }, async () => {
    const redis = await aiSpendRedis();
    await redis.ping();
    return { queue: reading('working'), heartbeat: await readWorkerHeartbeat(redis) };
  });

/** `undefined`: the queue could not be read, so nothing is known about the worker. */
const workerReading = (heartbeat: Heartbeat | undefined, revision: string): ServiceReading => {
  if (heartbeat === undefined) return reading('unknown');
  // Never reported: a worker image from before the heartbeat, or an install
  // that was just upgraded. That is not evidence of a worker that is down.
  if (heartbeat === null) return reading('unknown', 'worker_no_report');
  if (heartbeat.stale) return NOT_RESPONDING;
  if (heartbeat.queues === 'unavailable') return reading('needs_attention', 'worker_queues');
  if (heartbeat.revision !== revision) return reading('needs_attention', 'worker_revision');
  return reading('working');
};

const readStorage = async () => {
  const [provider, storage] = await Promise.all([
    // Apart from the bucket check, so storage that does not answer is still named.
    probe<ReturnType<typeof storageProviderId> | null>('storage', null, () => Promise.resolve(storageProviderId())),
    probe('storage', NOT_RESPONDING, async (signal) => {
      const bucket = await checkBucket(signal);
      if (bucket === 'ok') return reading('working');
      return reading('needs_attention', bucket === 'missing' ? 'storage_missing' : 'storage_refused');
    }),
  ]);
  return { provider, ...storage };
};

/** The worker sends the mail, so its own report wins over this process's settings. */
const readEmail = (heartbeat: Heartbeat | undefined) => {
  const reported = heartbeat && !heartbeat.stale ? heartbeat.email : (emailProviderId() ?? 'disabled');
  if (reported === 'misconfigured') return { provider: null, ...reading('needs_attention', 'email_missing') };
  if (reported === 'disabled') return { provider: null, ...reading('not_set_up') };
  return { provider: reported, ...reading('configured') };
};

const readSearchService = () =>
  probe('search', NOT_RESPONDING, async () => {
    // Inside the check: building the client throws for a URL without http:// or https://.
    const client = getQdrantClient();
    if (!client) return reading('not_set_up');
    try {
      // Unlike Qdrant's version endpoint, this one needs a valid API key.
      const served = await client.servedCollection();
      if (!served) return reading('needs_attention', 'search_missing');
      if (served !== client.collection) return reading('needs_attention', 'search_collection');
    } catch (error) {
      const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
      if (status === 401 || status === 403) return reading('needs_attention', 'search_refused');
      throw error;
    }

    return reading('working');
  });

interface LiveIndex {
  projectId: string;
  provider: string;
  busy: boolean;
  mismatch: boolean | null;
}

const readSearch = async () => {
  const service = await readSearchService();
  if (service.status !== 'working' && service.issue !== 'search_missing') return service;

  // A failed database read says nothing about Qdrant's availability.
  return probe('search-index', reading('unknown'), async (signal) => {
    // Publishing marks the deployment ready before it queues the index job.
    // Allow a minute for that handoff even when no run exists yet.
    const sites = await prisma.$queryRaw<LiveIndex[]>`
      SELECT d."projectId", COALESCE(p.config #>> '{search,aiProvider}', 'instance') AS provider,
        (COALESCE(d."completedAt", d."createdAt") > NOW() - INTERVAL '1 minute' OR EXISTS (
          SELECT 1 FROM search_index_run r
          WHERE r."projectId" = d."projectId" AND r.status IN ('PENDING', 'RUNNING')
        )) AS busy,
        (SELECT r."embeddingModel" <> ${env.SEARCH_EMBEDDING_MODEL}
         FROM search_index_run r
         WHERE r."deploymentId" = d.id AND r.status = 'READY'
           AND r."schemaVersion" = ${env.QDRANT_COLLECTION_VERSION}
           AND r."vectorSize" = ${env.SEARCH_EMBEDDING_DIMENSIONS}
         ORDER BY r."completedAt" DESC NULLS LAST, r."createdAt" DESC LIMIT 1) AS mismatch
      FROM (
        SELECT DISTINCT ON ("projectId") id, "projectId", "completedAt", "createdAt"
        FROM deployment WHERE status = 'READY' ORDER BY "projectId", version DESC
      ) d JOIN project p ON p.id = d."projectId"
    `;
    let result = reading('not_set_up');
    for (const site of sites) {
      signal.throwIfAborted();
      if (site.provider === 'disabled') continue;
      // Use the worker's credential and model checks for site-owned keys.
      if (site.provider === 'instance' ? !env.OPENROUTER_API_KEY : !(await resolveWorkspaceAi(site.projectId))) continue;
      if (site.busy) {
        if (!result.issue) result = reading('configured');
        continue;
      }
      if (service.issue === 'search_missing') return service;
      if (site.mismatch) return reading('needs_attention', 'search_model');
      if (site.mismatch === null) result = reading('needs_attention', 'search_missing');
      else if (result.status === 'not_set_up') result = reading('working');
    }
    return result;
  });
};

const readAnalytics = () =>
  probe('analytics', NOT_RESPONDING, async () => {
    const { status } = await getAnalyticsHealth();
    if (status === 'disabled') return reading('not_set_up');
    if (status === 'ok') return reading('working');
    return status === 'unavailable' ? NOT_RESPONDING : reading('needs_attention', 'analytics_outdated');
  });

/** No row unless Cloudflare is chosen: otherwise the proxy in front of Nibleaf
 *  handles certificates, and nothing here can tell whether it does. */
const readDomains = () => {
  const cloudflare = cloudflareDomains();
  if (cloudflare === 'not_chosen') return [];
  const domains = cloudflare === 'ready' ? reading('configured') : reading('needs_attention', 'domains_incomplete');
  return [{ id: 'domains' as const, provider: 'cloudflare' as const, ...domains }];
};

const configured = (value: string | undefined) => reading(value ? 'configured' : 'not_set_up');

const collectServerStatus = async () => {
  const revision = process.env.NIBLEAF_REVISION ?? 'development';
  const [database, { queue, heartbeat }, storage, search, analytics] = await Promise.all([
    probe('database', MIGRATION_READING.unknown, async () => MIGRATION_READING[await readMigrationStatus(prisma)]),
    readQueue(),
    readStorage(),
    readSearch(),
    readAnalytics(),
  ]);
  return {
    version: runningRelease(),
    /** The commit this image was built from; null for a local build. */
    revision: /^[0-9a-f]{7,64}$/.test(revision) ? revision : null,
    services: [
      { id: 'database' as const, provider: 'postgresql' as const, ...database },
      { id: 'queue' as const, provider: 'redis' as const, ...queue },
      { id: 'worker' as const, provider: null, ...workerReading(heartbeat, revision) },
      { id: 'storage' as const, ...storage },
      { id: 'email' as const, ...readEmail(heartbeat) },
      { id: 'search' as const, provider: 'qdrant' as const, ...search },
      { id: 'ai' as const, provider: 'openrouter' as const, ...configured(env.OPENROUTER_API_KEY) },
      { id: 'siteKeys' as const, provider: null, ...configured(env.INTEGRATION_CREDENTIAL_ENCRYPTION_KEY) },
      { id: 'analytics' as const, provider: 'clickhouse' as const, ...analytics },
      ...readDomains(),
    ],
  };
};

let latest: { at: number; result: ReturnType<typeof collectServerStatus> } | undefined;

/** What this server runs and which of its services work, for server admins. */
export const getServerStatus = () => {
  if (!latest || Date.now() - latest.at >= RESULT_TTL_MS) latest = { at: Date.now(), result: collectServerStatus() };
  return latest.result;
};
