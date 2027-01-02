import type { ReindexProjectJobData } from '@nibleaf/bullmq/jobs/search';
import type { QdrantFilter, QdrantIndexedPoint, QdrantPoint } from '@nibleaf/qdrant';
import { usageEventBatchSchema } from '@nibleaf/usage';
import { type Job, UnrecoverableError } from 'bullmq';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

type RunStatus = 'PENDING' | 'RUNNING' | 'READY' | 'FAILED' | 'DISABLED';
const runStatusSchema = z.enum(['PENDING', 'RUNNING', 'READY', 'FAILED', 'DISABLED']);
interface SearchRunState {
  id: string;
  projectId: string;
  deploymentId: string;
  jobId: string | null;
  status: RunStatus;
  claimToken: string | null;
  claimExpiresAt: Date | null;
  startedAt: Date | null;
  completedAt?: Date | null;
  updatedAt: Date;
  indexedChunks: number;
  embeddedChunks: number;
  reusedChunks: number;
  unchangedChunks: number;
  metadataUpdatedChunks: number;
  deletedChunks: number;
  attempt: number;
  expectedChunks?: number;
  expectedPages?: number;
  indexedPages?: number;
  staleChunks?: number;
  failedChunks?: number;
  errorCode?: string | null;
  issueSample?: unknown;
  logicalIndexId?: string;
  schemaVersion?: string;
  revisionId?: string;
  embeddingModel?: string;
  vectorSize?: number;
}

type SearchRunWhere = Partial<Pick<SearchRunState, 'id' | 'projectId' | 'deploymentId' | 'jobId' | 'claimToken' | 'updatedAt'>> & {
  status?: RunStatus | { in: RunStatus[] };
};
type SearchRunCreate = Partial<SearchRunState> & Pick<SearchRunState, 'projectId' | 'deploymentId'>;
type SearchRunUpdate = Partial<Omit<SearchRunState, 'attempt'>> & { attempt?: { increment: number } };
const runStatusFilterSchema = z.object({ in: z.array(runStatusSchema) }).strict();

const mocks = vi.hoisted(() => ({
  DurableUsageEnqueueError: class DurableUsageEnqueueError extends Error {
    constructor(
      readonly outboxPersisted: boolean,
      cause: unknown,
    ) {
      super('Durable analytics queue enqueue failed.', { cause });
    }
  },
  apiKey: 'embedding-key' as string | undefined,
  resolveAi: vi.fn(),
  loseDisabledClaim: false,
  accessMode: 'READERS' as 'PUBLIC' | 'WORKSPACE' | 'READERS',
  currentPoints: [] as QdrantIndexedPoint[],
  previousPoints: [] as QdrantIndexedPoint[],
  previousDeployment: null as { id: string } | null,
  runs: [] as SearchRunState[],
  deployment: {
    id: 'deployment-a',
    version: 2,
    snapshot: {
      project: { versions: [{ id: 'version-main', slug: 'main' }] },
      pages: [
        {
          id: 'page-ar',
          versionId: 'version-main',
          kind: 'PAGE',
          hidden: false,
          config: null,
          title: 'الإعداد',
          path: 'ar/setup',
          description: 'دليل عربي',
          content: '## التثبيت\n\nشغّل `pnpm dev` من جذر المشروع.',
          icon: null,
          languageCode: 'ar',
        },
        {
          id: 'page-hidden',
          versionId: 'version-main',
          kind: 'PAGE',
          hidden: true,
          config: null,
          title: 'Secret',
          path: 'secret',
          description: '',
          content: 'Never index me.',
          icon: null,
          languageCode: 'en',
        },
      ],
    },
  },
  ensureHybridCollection: vi.fn(async () => ({ alias: 'active', collection: 'physical', created: false })),
  upsert: vi.fn(async (_points: QdrantPoint[]) => undefined),
  replacePayload: vi.fn(async (_id: string | number, _payload: Record<string, unknown>, _filter: QdrantFilter) => undefined),
  deletePoints: vi.fn(async (_ids: Array<string | number>, _filter: QdrantFilter) => undefined),
  deleteByFilterAllVersions: vi.fn(async (_filter: QdrantFilter) => 1),
  embed: vi.fn(async (inputs: string[]) => ({ vectors: inputs.map(() => [0.1, 0.2]), model: 'test' })),
  enqueueUsageEvents: vi.fn(async (_events: unknown[]) => 'usage-job-a'),
  logError: vi.fn(),
}));

const deploymentIdFrom = (filter: QdrantFilter) => {
  for (const condition of filter.must) {
    if ('key' in condition && condition.key === 'deployment_id') return condition.match.value;
  }
};

const listIndexedPoints = vi.fn(async (filter: QdrantFilter, includeVectors = false) => {
  const deploymentId = deploymentIdFrom(filter);
  if (deploymentId === 'deployment-old') return includeVectors ? mocks.previousPoints : [];
  return mocks.currentPoints;
});

vi.mock('../env', () => ({
  env: {
    get OPENROUTER_API_KEY() {
      return mocks.apiKey;
    },
    APP_URL: 'https://nibleaf.test',
    SEARCH_EMBEDDING_MODEL: 'test-embedding',
    SEARCH_EMBEDDING_DIMENSIONS: 2,
    SEARCH_EMBEDDING_TIMEOUT_MS: 1000,
    QDRANT_TIMEOUT_MS: 1000,
    QDRANT_COLLECTION_VERSION: 'v1',
  },
}));

vi.mock('@nibleaf/logger', () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: mocks.logError }) }));
vi.mock('@nibleaf/clickhouse', () => ({ keys: () => ({ ANALYTICS_MODE: 'clickhouse' }), clickHouseWritesEnabled: () => true }));

vi.mock('@nibleaf/database', () => ({
  Prisma: { JsonNull: null, PrismaClientKnownRequestError: class PrismaClientKnownRequestError extends Error {} },
  prisma: (() => {
    const matches = (run: SearchRunState, where: SearchRunWhere): boolean => {
      if (where.id !== undefined && run.id !== where.id) return false;
      if (where.projectId !== undefined && run.projectId !== where.projectId) return false;
      if (where.deploymentId !== undefined && run.deploymentId !== where.deploymentId) return false;
      if (where.jobId !== undefined && run.jobId !== where.jobId) return false;
      if (where.claimToken !== undefined && run.claimToken !== where.claimToken) return false;
      if (where.updatedAt !== undefined && run.updatedAt.getTime() !== where.updatedAt.getTime()) return false;
      if (where.status !== undefined) {
        const filter = runStatusFilterSchema.safeParse(where.status);
        if (filter.success ? !filter.data.in.includes(run.status) : run.status !== where.status) return false;
      }
      return true;
    };
    const searchIndexRun = {
      findFirst: vi.fn(async ({ where }: { where: SearchRunWhere }) => mocks.runs.find((run) => matches(run, where)) ?? null),
      create: vi.fn(async ({ data }: { data: SearchRunCreate }) => {
        const now = new Date();
        const { projectId, deploymentId, ...values } = data;
        const run: SearchRunState = {
          id: data.id ?? `run-${mocks.runs.length + 1}`,
          projectId,
          deploymentId,
          jobId: data.jobId ?? null,
          status: 'PENDING',
          claimToken: null,
          claimExpiresAt: null,
          startedAt: null,
          updatedAt: now,
          indexedChunks: 0,
          embeddedChunks: 0,
          reusedChunks: 0,
          unchangedChunks: 0,
          metadataUpdatedChunks: 0,
          deletedChunks: 0,
          attempt: 0,
          ...values,
        };
        mocks.runs.push(run);
        return run;
      }),
      updateMany: vi.fn(async ({ where, data }: { where: SearchRunWhere; data: SearchRunUpdate }) => {
        if (mocks.loseDisabledClaim && data.status === 'DISABLED') return { count: 0 };
        const run = mocks.runs.find((item) => matches(item, where));
        if (!run) return { count: 0 };
        const { attempt, ...values } = data;
        Object.assign(run, values);
        if (attempt) run.attempt += attempt.increment;
        run.updatedAt = new Date();
        return { count: 1 };
      }),
    };
    const db = {
      deployment: {
        findFirst: vi.fn(async (args: { select?: { snapshot?: boolean } }) => (args.select?.snapshot ? mocks.deployment : mocks.previousDeployment)),
      },
      project: { findUnique: vi.fn(async () => ({ accessMode: mocks.accessMode, dataTenantId: 'organization-a' })) },
      searchIndexRun,
      $transaction: vi.fn(async (callback: (tx: unknown) => unknown) => callback(db)),
    };
    return db;
  })(),
}));

vi.mock('../lib/usage-ingest', () => ({
  DurableUsageEnqueueError: mocks.DurableUsageEnqueueError,
  enqueueUsageEvents: mocks.enqueueUsageEvents,
}));

vi.mock('@nibleaf/qdrant', () => ({
  getQdrantClient: () => ({
    host: 'qdrant.test',
    vectorSize: 2,
    ensureHybridCollection: mocks.ensureHybridCollection,
    upsert: mocks.upsert,
    replacePayload: mocks.replacePayload,
    deletePoints: mocks.deletePoints,
    deleteByFilterAllVersions: mocks.deleteByFilterAllVersions,
    listIndexedPoints,
  }),
}));

vi.mock('@nibleaf/search', async () => {
  const hybrid = await import('../../../../packages/search/src/hybrid');
  const { requestFailure } = await import('../../../../packages/search/src/request-failure');
  return {
    ...hybrid,
    requestFailure,
  };
});
vi.mock('@nibleaf/search/workspace', () => ({
  resolveWorkspaceAi: mocks.resolveAi,
  workspaceEmbeddingProvider: () => ({ dimensions: 2, model: 'test-embedding', embed: mocks.embed }),
}));

import { Prisma, prisma } from '@nibleaf/database';
import { env } from '../env';
import { handleSearchJobs } from './search';

let jobSequence = 0;
const job = (
  name: string,
  data: ReindexProjectJobData = { projectId: 'tenant-a', deploymentId: 'deployment-a' },
  id = `${name}-${++jobSequence}`,
  attemptsMade = 0,
) =>
  ({ id, name, data, attemptsMade, opts: { attempts: 10 }, updateProgress: vi.fn(async () => undefined) }) as unknown as Job<ReindexProjectJobData>;

const firstUpsertedPoint = () => {
  const call = mocks.upsert.mock.calls[0];
  if (!call?.[0]?.[0]) throw new Error('Expected an indexed point.');
  return call[0][0];
};

describe('hybrid search differential indexing jobs', () => {
  beforeEach(() => {
    mocks.resolveAi.mockImplementation(async () =>
      mocks.apiKey ? { providerId: 'openrouter', apiKey: mocks.apiKey, embeddingModel: 'test-embedding' } : null,
    );
    vi.clearAllMocks();
    mocks.apiKey = 'embedding-key';
    mocks.loseDisabledClaim = false;
    mocks.accessMode = 'READERS';
    mocks.currentPoints = [];
    mocks.previousPoints = [];
    mocks.previousDeployment = null;
    mocks.runs = [];
    jobSequence = 0;
  });

  it('titles an untitled page in its own language in the search payload', async () => {
    const pages = mocks.deployment.snapshot.pages;
    const arabic = pages[0] as { title: string };
    const original = arabic.title;
    arabic.title = '';
    try {
      await handleSearchJobs(job('index-deployment'));
      expect(firstUpsertedPoint()).toMatchObject({ payload: { page_id: 'page-ar', title: 'صفحة بدون عنوان' } });
    } finally {
      arabic.title = original;
    }
  });

  it('embeds only visible pages and stamps deterministic tenant/deployment/language/private payloads', async () => {
    await expect(handleSearchJobs(job('index-deployment'))).resolves.toMatchObject({ indexed: 1, embedded: 1, reused: 0 });
    const point = firstUpsertedPoint();
    expect(point).toMatchObject({
      payload: {
        project_id: 'tenant-a',
        deployment_id: 'deployment-a',
        version_slug: 'main',
        language: 'ar',
        visibility: 'private',
        visible: true,
        page_id: 'page-ar',
        direction: 'rtl',
      },
    });
    expect(mocks.embed).toHaveBeenCalledOnce();
    expect(mocks.enqueueUsageEvents).toHaveBeenCalledWith([
      expect.objectContaining({ tenantId: 'organization-a', projectId: 'tenant-a', meterKey: 'embedded_chunk', quantity: '1' }),
      expect.objectContaining({ tenantId: 'organization-a', projectId: 'tenant-a', meterKey: 'indexed_content_byte' }),
    ]);
    expect(mocks.enqueueUsageEvents.mock.invocationCallOrder[0]).toBeLessThan(mocks.upsert.mock.invocationCallOrder[0] ?? 0);
  });

  it('durably acknowledges usage before Qdrant and preserves the same events when an upsert retry is needed', async () => {
    mocks.upsert.mockRejectedValueOnce(new Error('qdrant unavailable'));
    await expect(handleSearchJobs(job('index-deployment', undefined, 'stable-search-job'))).rejects.toThrow();
    const firstEvents = usageEventBatchSchema.parse(mocks.enqueueUsageEvents.mock.calls[0]?.[0]);
    expect(mocks.enqueueUsageEvents.mock.invocationCallOrder[0]).toBeLessThan(mocks.upsert.mock.invocationCallOrder[0] ?? 0);

    mocks.upsert.mockResolvedValue(undefined);
    await expect(handleSearchJobs(job('index-deployment', undefined, 'stable-search-job'))).resolves.toMatchObject({ indexed: 1, embedded: 1 });
    const retriedEvents = usageEventBatchSchema.parse(mocks.enqueueUsageEvents.mock.calls[1]?.[0]);
    expect(retriedEvents.map((event) => ({ eventId: event.eventId, occurredAt: event.occurredAt }))).toEqual(
      firstEvents.map((event) => ({ eventId: event.eventId, occurredAt: event.occurredAt })),
    );
  });

  it('finishes Qdrant indexing when Redis fails after the usage outbox is durable', async () => {
    mocks.enqueueUsageEvents.mockRejectedValueOnce(new mocks.DurableUsageEnqueueError(true, new Error('redis unavailable')));
    await expect(handleSearchJobs(job('index-deployment', undefined, 'post-outbox-failure'))).resolves.toMatchObject({
      indexed: 1,
      embedded: 1,
    });
    expect(mocks.upsert).toHaveBeenCalledOnce();
    expect(mocks.runs).toContainEqual(expect.objectContaining({ jobId: 'post-outbox-failure', status: 'READY' }));
  });

  it('fails closed before Qdrant when the usage outbox cannot be persisted', async () => {
    mocks.enqueueUsageEvents.mockRejectedValueOnce(new Error('postgres unavailable'));
    await expect(handleSearchJobs(job('index-deployment', undefined, 'pre-outbox-failure'))).rejects.toThrow('postgres unavailable');
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.runs).toContainEqual(expect.objectContaining({ jobId: 'pre-outbox-failure', status: 'FAILED' }));
  });

  it('skips unchanged current-deployment chunks without embedding or writing them again', async () => {
    await handleSearchJobs(job('index-deployment'));
    const point = firstUpsertedPoint();
    mocks.currentPoints = [{ id: point.id, payload: point.payload }];
    mocks.embed.mockClear();
    mocks.upsert.mockClear();

    await expect(handleSearchJobs(job('index-deployment'))).resolves.toMatchObject({
      indexed: 0,
      embedded: 0,
      reused: 0,
      metadataUpdated: 0,
      unchanged: 1,
      deleted: 0,
    });
    expect(mocks.embed).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it('copies a matching predecessor vector for a new deployment instead of re-embedding unchanged content', async () => {
    await handleSearchJobs(job('index-deployment'));
    const point = firstUpsertedPoint();
    mocks.previousDeployment = { id: 'deployment-old' };
    mocks.previousPoints = [
      {
        id: 'old-point',
        payload: { ...point.payload, deployment_id: 'deployment-old' },
        vector: { dense: [0.7, 0.8], bm25: { indices: [1], values: [1] } },
      },
    ];
    mocks.embed.mockClear();
    mocks.upsert.mockClear();

    await expect(handleSearchJobs(job('index-deployment'))).resolves.toMatchObject({ indexed: 1, embedded: 0, reused: 1 });
    expect(mocks.embed).not.toHaveBeenCalled();
    expect(firstUpsertedPoint().vector.dense).toEqual([0.7, 0.8]);
  });

  it('updates metadata without embeddings and deletes stale ids only inside the deployment tenant filter', async () => {
    await handleSearchJobs(job('index-deployment'));
    const point = firstUpsertedPoint();
    mocks.currentPoints = [
      { id: point.id, payload: { ...point.payload, visibility: 'public' } },
      { id: 'stale-point', payload: { ...point.payload, page_id: 'stale-page' } },
    ];
    mocks.embed.mockClear();
    mocks.upsert.mockClear();

    await expect(handleSearchJobs(job('reindex-project', { projectId: 'tenant-a' }))).resolves.toMatchObject({
      embedded: 0,
      metadataUpdated: 1,
      deleted: 1,
    });
    expect(mocks.embed).not.toHaveBeenCalled();
    expect(mocks.replacePayload).toHaveBeenCalledWith(
      point.id,
      expect.objectContaining({ project_id: 'tenant-a', deployment_id: 'deployment-a', visibility: 'private' }),
      {
        must: [
          { key: 'project_id', match: { value: 'tenant-a' } },
          { key: 'deployment_id', match: { value: 'deployment-a' } },
        ],
      },
    );
    expect(mocks.deletePoints).toHaveBeenCalledWith(['stale-point'], {
      must: [
        { key: 'project_id', match: { value: 'tenant-a' } },
        { key: 'deployment_id', match: { value: 'deployment-a' } },
      ],
    });
    expect(JSON.stringify(mocks.deletePoints.mock.calls)).not.toContain('tenant-b');
  });

  it('records the section each chunk opens, and adds it to a point indexed before anchors without a new embedding', async () => {
    await handleSearchJobs(job('index-deployment'));
    const point = firstUpsertedPoint();
    // The reader's own id for "## التثبيت" (github-slugger keeps Arabic letters).
    expect(point.payload).toMatchObject({ heading: 'التثبيت', anchor: 'التثبيت' });
    const { anchor: _anchor, ...indexedBefore } = point.payload as Record<string, unknown>;
    mocks.currentPoints = [{ id: point.id, payload: indexedBefore }];
    mocks.embed.mockClear();
    mocks.upsert.mockClear();
    mocks.replacePayload.mockClear();

    await expect(handleSearchJobs(job('index-deployment'))).resolves.toMatchObject({ embedded: 0, metadataUpdated: 1, unchanged: 0 });
    expect(mocks.embed).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.replacePayload).toHaveBeenCalledWith(point.id, expect.objectContaining({ anchor: 'التثبيت' }), expect.anything());
  });

  it('can delete tenant data even when no embedding credential is configured', async () => {
    mocks.apiKey = undefined;
    await expect(handleSearchJobs(job('delete-project', { projectId: 'tenant-a' }))).resolves.toEqual({ deleted: true });
    expect(mocks.deleteByFilterAllVersions).toHaveBeenCalledWith({ must: [{ key: 'project_id', match: { value: 'tenant-a' } }] });
    expect(JSON.stringify(mocks.deleteByFilterAllVersions.mock.calls)).not.toContain('tenant-b');
    expect(mocks.embed).not.toHaveBeenCalled();
  });

  it('stops embedding when Smart AI is disabled or its key is replaced during a run', async () => {
    mocks.resolveAi
      .mockResolvedValueOnce({ providerId: 'openrouter', apiKey: 'old-key', embeddingModel: 'test-embedding', revision: 'connection:1' })
      .mockResolvedValueOnce({ providerId: 'openrouter', apiKey: 'new-key', embeddingModel: 'test-embedding', revision: 'connection:2' });
    await expect(handleSearchJobs(job('index-deployment'))).rejects.toThrow();
    expect(mocks.embed).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.runs.at(-1)).toMatchObject({ status: 'FAILED', errorCode: 'embedding_provider_changed' });
  });

  it('does not claim an indexing run when workspace credential lookup fails', async () => {
    mocks.resolveAi.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(handleSearchJobs(job('index-deployment'))).rejects.toThrow('database unavailable');
    expect(mocks.runs).toHaveLength(0);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it('rejects a disabled result when the worker lost its durable run claim', async () => {
    mocks.apiKey = undefined;
    mocks.loseDisabledClaim = true;

    await expect(handleSearchJobs(job('index-deployment'))).rejects.toMatchObject({ errorCode: 'run_claim_lost' });
    expect(mocks.runs[0]).toMatchObject({ status: 'RUNNING' });
  });

  it('replays a terminal READY run as idempotent success after a BullMQ acknowledgement crash', async () => {
    const firstAttempt = job('index-deployment', undefined, 'search-deployment-a');
    await expect(handleSearchJobs(firstAttempt)).resolves.toMatchObject({ embedded: 1 });
    mocks.embed.mockClear();
    mocks.upsert.mockClear();

    await expect(handleSearchJobs(job('index-deployment', undefined, 'search-deployment-a'))).resolves.toMatchObject({
      status: 'READY',
      embedded: 1,
    });
    expect(mocks.embed).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it('recovers the same durable run after a crash left it PENDING', async () => {
    mocks.runs.push({
      id: 'run-pending',
      projectId: 'tenant-a',
      deploymentId: 'deployment-a',
      jobId: 'search-deployment-a',
      status: 'PENDING',
      claimToken: null,
      claimExpiresAt: null,
      startedAt: null,
      updatedAt: new Date(),
      indexedChunks: 0,
      embeddedChunks: 0,
      reusedChunks: 0,
      unchangedChunks: 0,
      metadataUpdatedChunks: 0,
      deletedChunks: 0,
      attempt: 0,
    });
    await expect(handleSearchJobs(job('index-deployment', undefined, 'search-deployment-a'))).resolves.toMatchObject({ embedded: 1 });
    expect(mocks.runs).toHaveLength(1);
    expect(mocks.runs[0]).toMatchObject({ id: 'run-pending', status: 'READY', attempt: 1 });
  });

  it('records the settings it built with on a run queued before an embedding-settings change', async () => {
    // Queued under v1 with the earlier model, recovered after the upgrade to v2.
    const configured = env.QDRANT_COLLECTION_VERSION;
    env.QDRANT_COLLECTION_VERSION = 'v2';
    try {
      mocks.runs.push({
        id: 'run-before-upgrade',
        projectId: 'tenant-a',
        deploymentId: 'deployment-a',
        jobId: 'search-deployment-a',
        status: 'PENDING',
        claimToken: null,
        claimExpiresAt: null,
        startedAt: null,
        updatedAt: new Date(),
        indexedChunks: 0,
        embeddedChunks: 0,
        reusedChunks: 0,
        unchangedChunks: 0,
        metadataUpdatedChunks: 0,
        deletedChunks: 0,
        attempt: 0,
        schemaVersion: 'v1',
        embeddingModel: 'earlier-embedding',
        vectorSize: 1,
      });
      await expect(handleSearchJobs(job('index-deployment', undefined, 'search-deployment-a'))).resolves.toMatchObject({ embedded: 1 });
      // The API's readiness gate looks for exactly these settings.
      expect(mocks.runs[0]).toMatchObject({
        id: 'run-before-upgrade',
        status: 'READY',
        schemaVersion: 'v2',
        embeddingModel: env.SEARCH_EMBEDDING_MODEL,
        vectorSize: env.SEARCH_EMBEDDING_DIMENSIONS,
      });
    } finally {
      env.QDRANT_COLLECTION_VERSION = configured;
    }
  });

  it('reclaims an expired RUNNING claim but does not create a second run', async () => {
    mocks.runs.push({
      id: 'run-stale',
      projectId: 'tenant-a',
      deploymentId: 'deployment-a',
      jobId: 'search-deployment-a',
      status: 'RUNNING',
      claimToken: 'dead-worker',
      claimExpiresAt: new Date(Date.now() - 1000),
      startedAt: new Date(Date.now() - 10_000),
      updatedAt: new Date(Date.now() - 1000),
      indexedChunks: 0,
      embeddedChunks: 0,
      reusedChunks: 0,
      unchangedChunks: 0,
      metadataUpdatedChunks: 0,
      deletedChunks: 0,
      attempt: 1,
    });
    await expect(handleSearchJobs(job('index-deployment', undefined, 'search-deployment-a'))).resolves.toMatchObject({ embedded: 1 });
    expect(mocks.runs).toHaveLength(1);
    expect(mocks.runs[0]).toMatchObject({ id: 'run-stale', status: 'READY', attempt: 2 });
  });

  describe('retries', () => {
    const attempt = (attemptsMade: number) => handleSearchJobs(job('index-deployment', undefined, 'search-deployment-a', attemptsMade));
    const fetchFailed = () => new TypeError('fetch failed', { cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }) });
    const activeRun = () => ({
      ...(mocks.runs[0] as SearchRunState),
      id: 'run-newer',
      deploymentId: 'deployment-b',
      jobId: 'search-deployment-b',
      status: 'RUNNING' as const,
      claimToken: 'newer-worker',
      claimExpiresAt: new Date(Date.now() + 60_000),
    });

    it('ends READY on the same run when the provider returns after many failed attempts', async () => {
      mocks.ensureHybridCollection.mockRejectedValueOnce(fetchFailed());
      await expect(attempt(0)).rejects.toThrow('fetch failed');
      // Nothing is claimed while the job waits, so another run for the site can start.
      expect(mocks.runs[0]).toMatchObject({ status: 'FAILED', claimToken: null, claimExpiresAt: null });
      mocks.ensureHybridCollection.mockRejectedValueOnce(fetchFailed());
      await expect(attempt(7)).rejects.not.toBeInstanceOf(UnrecoverableError);
      expect(mocks.logError).not.toHaveBeenCalled();

      await expect(attempt(8)).resolves.toMatchObject({ embedded: 1 });
      expect(mocks.runs).toHaveLength(1);
      expect(mocks.runs[0]).toMatchObject({ status: 'READY', errorCode: null, attempt: 3 });
    });

    it('logs why the run failed once the attempts run out', async () => {
      mocks.ensureHybridCollection.mockRejectedValueOnce(fetchFailed());
      await expect(attempt(9)).rejects.toThrow('fetch failed');
      expect(mocks.logError).toHaveBeenCalledExactlyOnceWith(
        {
          projectId: 'tenant-a',
          deploymentId: 'deployment-a',
          runId: 'run-1',
          attempts: 10,
          errorCode: 'index_provider_failed',
          reason: { error: 'TypeError', code: 'ECONNREFUSED', host: 'qdrant.test', temporary: true },
        },
        'search indexing failed and will not be retried',
      );
    });

    it('stops a failure that is not temporary at the third attempt', async () => {
      const rejected = () => Object.assign(new Error('Unauthorized'), { status: 401 });
      mocks.embed.mockRejectedValueOnce(rejected());
      await expect(attempt(1)).rejects.not.toBeInstanceOf(UnrecoverableError);
      expect(mocks.logError).not.toHaveBeenCalled();
      mocks.embed.mockRejectedValueOnce(rejected());
      await expect(attempt(2)).rejects.toBeInstanceOf(UnrecoverableError);
      expect(mocks.runs[0]).toMatchObject({ status: 'FAILED', errorCode: 'embedding_failed' });
      expect(mocks.logError).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ errorCode: 'embedding_failed', reason: expect.objectContaining({ status: 401, temporary: false }) }),
        expect.any(String),
      );
    });

    it('keeps waiting while another run for the site is active', async () => {
      await attempt(0);
      mocks.runs = [activeRun()];
      const error = await attempt(5).catch((value: unknown) => value);
      expect(error).toMatchObject({ message: 'Search indexing is already active for this project.' });
      expect(error).not.toBeInstanceOf(UnrecoverableError);
      expect(mocks.runs).toHaveLength(1);
    });

    it("keeps waiting when a newer version's run holds the site's one active slot", async () => {
      mocks.ensureHybridCollection.mockRejectedValueOnce(fetchFailed());
      await expect(attempt(0)).rejects.toThrow('fetch failed');
      // search_index_run_one_active_per_project refuses the claim on every try.
      const conflict = Object.assign(Object.create(Prisma.PrismaClientKnownRequestError.prototype), { code: 'P2002' });
      const claim = vi.mocked(prisma.searchIndexRun.updateMany);
      claim.mockRejectedValueOnce(conflict).mockRejectedValueOnce(conflict).mockRejectedValueOnce(conflict);
      const error = await attempt(5).catch((value: unknown) => value);
      expect(error).toMatchObject({ message: 'Search index run could not be claimed.' });
      expect(error).not.toBeInstanceOf(UnrecoverableError);
      expect(mocks.runs[0]).toMatchObject({ status: 'FAILED', errorCode: 'index_provider_failed' });
    });
  });
});
