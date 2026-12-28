import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Env = Record<string, string | undefined>;
const mocks = vi.hoisted(() => ({
  env: {} as Env,
  provider: vi.fn(),
  indexState: vi.fn(),
  migrations: vi.fn(),
  redis: vi.fn(),
  ping: vi.fn(),
  heartbeat: vi.fn(),
  bucket: vi.fn(),
  storageKeys: vi.fn(),
  qdrant: null as null | { collection: string; servedCollection: ReturnType<typeof vi.fn> },
  qdrantClient: vi.fn(),
  analytics: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@nibleaf/search/workspace', () => ({ resolveWorkspaceAi: mocks.provider }));
vi.mock('@nibleaf/logger', () => ({ createLogger: () => ({ warn: mocks.warn }) }));
vi.mock('@nibleaf/database', () => ({ prisma: { $queryRaw: mocks.indexState }, readMigrationStatus: mocks.migrations }));
vi.mock('@nibleaf/bullmq/heartbeat', () => ({ readWorkerHeartbeat: mocks.heartbeat }));
vi.mock('@nibleaf/clickhouse', () => ({ getAnalyticsHealth: mocks.analytics }));
vi.mock('@nibleaf/qdrant', () => ({ getQdrantClient: mocks.qdrantClient }));
vi.mock('@nibleaf/storage', () => ({ checkBucket: mocks.bucket }));
vi.mock('@nibleaf/storage/keys', () => ({ keys: mocks.storageKeys }));
vi.mock('@/lib/ai-search/quota', () => ({ aiSpendRedis: mocks.redis }));
vi.mock('@/env', () => ({ env: mocks.env }));

const live = { projectId: 'site', provider: 'instance', busy: false, mismatch: null };
const REVISION = '24070a8f0'.padEnd(40, '0');
const beat = { revision: REVISION, queues: 'ok', email: 'disabled', stale: false };

/** A fresh module each time: a round of checks is shared for five seconds. */
const load = async () => {
  vi.resetModules();
  return (await import('./server-status')).getServerStatus;
};
const read = async () => (await load())();
const row = async (id: string) => (await read()).services.find((service) => service.id === id);

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(mocks.env)) delete mocks.env[key];
  vi.stubEnv('NIBLEAF_REVISION', REVISION);
  vi.stubEnv('NIBLEAF_IMAGE_VERSION', 'v0.3.0');
  mocks.migrations.mockResolvedValue('up_to_date');
  mocks.redis.mockResolvedValue({ ping: mocks.ping });
  mocks.ping.mockResolvedValue('PONG');
  mocks.heartbeat.mockResolvedValue(beat);
  mocks.bucket.mockResolvedValue('ok');
  mocks.storageKeys.mockImplementation(() => ({ STORAGE_PROVIDER: mocks.env.STORAGE_PROVIDER ?? 'maxio' }));
  mocks.provider.mockResolvedValue(null);
  mocks.indexState.mockResolvedValue([{ ...live, mismatch: false }]);
  mocks.qdrant = null;
  mocks.qdrantClient.mockImplementation(() => mocks.qdrant);
  mocks.analytics.mockResolvedValue({ configured: false, latencyMs: null, status: 'disabled' });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('getServerStatus', () => {
  it('calls nothing failing when nothing optional is set up, and leaves out HTTPS that the proxy handles', async () => {
    const status = await read();
    expect(status).toMatchObject({ version: 'v0.3.0', revision: REVISION });
    expect(status.services.map(({ id, status: state, issue }) => [id, state, issue])).toEqual([
      ['database', 'working', null],
      ['queue', 'working', null],
      ['worker', 'working', null],
      ['storage', 'working', null],
      ['email', 'not_set_up', null],
      ['search', 'not_set_up', null],
      ['ai', 'not_set_up', null],
      ['siteKeys', 'not_set_up', null],
      ['analytics', 'not_set_up', null],
    ]);
  });

  it('names neither a version nor a revision for a local build', async () => {
    vi.stubEnv('NIBLEAF_REVISION', 'development');
    vi.stubEnv('NIBLEAF_IMAGE_VERSION', 'development');
    mocks.heartbeat.mockResolvedValue({ ...beat, revision: 'development' });
    expect(await read()).toMatchObject({ version: null, revision: null });
    expect(await row('worker')).toMatchObject({ status: 'working' });
  });

  it.each([
    ['pending', 'needs_attention', 'migrations_pending'],
    ['failed', 'needs_attention', 'migrations_failed'],
    ['database_newer', 'needs_attention', 'database_newer'],
    ['unknown', 'unknown', 'migrations_unknown'],
  ])('shows %s migrations on the database', async (migrations, status, issue) => {
    mocks.migrations.mockResolvedValue(migrations);
    expect(await row('database')).toMatchObject({ status, issue });
  });

  it.each([
    ['never reported (just upgraded, or an older worker image)', null, 'unknown', 'worker_no_report'],
    ['stopped reporting', { ...beat, stale: true }, 'not_responding', null],
    ['lost its queues', { ...beat, queues: 'unavailable' }, 'needs_attention', 'worker_queues'],
    ['runs another revision', { ...beat, revision: 'b'.repeat(40) }, 'needs_attention', 'worker_revision'],
  ])('reads a worker that %s as %s', async (_name, heartbeat, status, issue) => {
    mocks.heartbeat.mockResolvedValue(heartbeat);
    expect(await row('worker')).toMatchObject({ status, issue });
  });

  it('does not blame the worker when the queue itself is down', async () => {
    mocks.redis.mockRejectedValue(new Error('connect ECONNREFUSED'));
    expect(await row('queue')).toMatchObject({ status: 'not_responding' });
    expect(await row('worker')).toMatchObject({ status: 'unknown', issue: null });
  });

  it.each([
    ['ok', 'working', null],
    ['denied', 'needs_attention', 'storage_refused'],
    ['missing', 'needs_attention', 'storage_missing'],
  ])('reads a storage answer of %s as %s', async (bucket, status, issue) => {
    mocks.env.STORAGE_PROVIDER = 'r2';
    mocks.bucket.mockResolvedValue(bucket);
    expect(await row('storage')).toEqual({ id: 'storage', provider: 'cloudflare-r2', status, issue });
  });

  it('trusts the worker about email, and its own settings only without a fresh report', async () => {
    mocks.env.SMTP_URL = 'smtp://mail';
    mocks.heartbeat.mockResolvedValue({ ...beat, email: 'misconfigured' });
    expect(await row('email')).toMatchObject({ status: 'needs_attention', issue: 'email_missing', provider: null });
    mocks.heartbeat.mockResolvedValue({ ...beat, email: 'postmark' });
    expect(await row('email')).toMatchObject({ status: 'configured', provider: 'postmark' });
    mocks.heartbeat.mockResolvedValue({ ...beat, email: 'misconfigured', stale: true });
    expect(await row('email')).toMatchObject({ status: 'configured', provider: 'smtp' });
    mocks.heartbeat.mockResolvedValue(null);
    expect(await row('email')).toMatchObject({ status: 'configured', provider: 'smtp' });
  });

  it.each([
    [null, 'search_missing'],
    ['leak-other', 'search_collection'],
    ['leak-configured', 'search_model'],
  ])('reports a search index problem when serving %s', async (served, issue) => {
    mocks.env.SEARCH_EMBEDDING_MODEL = 'leak-model';
    mocks.qdrant = { collection: 'leak-configured', servedCollection: vi.fn().mockResolvedValue(served) };
    mocks.env.OPENROUTER_API_KEY = 'test';
    mocks.indexState.mockResolvedValue([{ ...live, mismatch: true }]);
    const search = await row('search');
    expect(search).toMatchObject({ status: 'needs_attention', issue });
    expect(JSON.stringify(search)).not.toContain('leak');
    if (issue === 'search_collection') expect(mocks.indexState).not.toHaveBeenCalled();
  });

  it('reports an empty collection when no live deployment has a completed index', async () => {
    mocks.qdrant = { collection: 'configured', servedCollection: vi.fn().mockResolvedValue('configured') };
    mocks.env.OPENROUTER_API_KEY = 'test';
    mocks.indexState.mockResolvedValue([live]);
    expect(await row('search')).toMatchObject({ status: 'needs_attention', issue: 'search_missing' });
  });

  it.each([null, 'configured'])('avoids false missing-index warnings when serving %s', async (served) => {
    mocks.qdrant = { collection: 'configured', servedCollection: vi.fn().mockResolvedValue(served) };
    mocks.indexState.mockResolvedValue([live]);
    expect(await row('search')).toMatchObject({ status: 'not_set_up', issue: null });
    mocks.env.OPENROUTER_API_KEY = 'test';
    mocks.indexState.mockResolvedValue([]);
    expect(await row('search')).toMatchObject({ status: 'not_set_up', issue: null });
    mocks.indexState.mockResolvedValue([{ ...live, busy: true }]);
    expect(await row('search')).toMatchObject({ status: 'configured', issue: null });
    mocks.indexState.mockResolvedValue([{ ...live, provider: 'openai' }]);
    expect(await row('search')).toMatchObject({ status: 'not_set_up', issue: null });
    mocks.provider.mockResolvedValue({ providerId: 'openai' });
    expect(await row('search')).toMatchObject({ status: 'needs_attention', issue: 'search_missing' });
  });

  it('ignores a disabled site with an old model and keeps a busy site neutral', async () => {
    mocks.qdrant = { collection: 'configured', servedCollection: vi.fn().mockResolvedValue('configured') };
    mocks.env.OPENROUTER_API_KEY = 'test';
    const enabled = { ...live, mismatch: false };
    const disabled = { ...live, projectId: 'disabled', provider: 'disabled', mismatch: true };
    mocks.indexState.mockResolvedValue([enabled, disabled]);
    expect(await row('search')).toMatchObject({ status: 'working', issue: null });
    mocks.indexState.mockResolvedValue([enabled, { ...live, projectId: 'new', busy: true }]);
    expect(await row('search')).toMatchObject({ status: 'configured', issue: null });
  });

  it('does not blame Qdrant for a failed database read', async () => {
    mocks.qdrant = { collection: 'configured', servedCollection: vi.fn().mockResolvedValue('configured') };
    mocks.indexState.mockRejectedValue(new Error('database offline'));
    expect(await row('search')).toMatchObject({ status: 'unknown', issue: null });
  });

  it('tells a refused Qdrant key from an unreachable Qdrant', async () => {
    mocks.qdrant = { collection: 'configured', servedCollection: vi.fn().mockResolvedValue('configured') };
    mocks.env.OPENROUTER_API_KEY = 'test';
    expect(await row('search')).toMatchObject({ status: 'working' });
    mocks.qdrant.servedCollection.mockRejectedValue(Object.assign(new Error('Unauthorized'), { status: 401 }));
    expect(await row('search')).toMatchObject({ status: 'needs_attention', issue: 'search_refused' });
    mocks.qdrant.servedCollection.mockRejectedValue(new Error('fetch failed'));
    expect(await row('search')).toMatchObject({ status: 'not_responding', issue: null });
  });

  it('keeps every row when the settings of a service are unusable', async () => {
    mocks.env.CUSTOM_DOMAIN_PROVIDER = 'cloudflare-saas';
    const unusable = () => {
      throw new Error('Illegal host');
    };
    mocks.qdrantClient.mockImplementation(unusable);
    mocks.storageKeys.mockImplementation(unusable);
    const { services } = await read();
    expect(services).toHaveLength(10);
    expect(services.find((service) => service.id === 'search')).toMatchObject({ status: 'not_responding', issue: null });
    expect(services.find((service) => service.id === 'storage')).toMatchObject({ provider: null, status: 'working' });
  });

  it.each([
    ['ok', 'working', null],
    ['schema_outdated', 'needs_attention', 'analytics_outdated'],
    ['migrating', 'needs_attention', 'analytics_outdated'],
    ['unavailable', 'not_responding', null],
  ])('reads analytics health %s as %s', async (health, status, issue) => {
    mocks.analytics.mockResolvedValue({ configured: true, latencyMs: null, status: health });
    expect(await row('analytics')).toMatchObject({ status, issue });
  });

  it('reads settings it cannot test as set up, and half a Cloudflare setup as a problem', async () => {
    Object.assign(mocks.env, {
      OPENROUTER_API_KEY: 'key',
      INTEGRATION_CREDENTIAL_ENCRYPTION_KEY: 'key',
      CUSTOM_DOMAIN_PROVIDER: 'cloudflare-saas',
      CLOUDFLARE_SAAS_ZONE_ID: 'zone',
    });
    expect(await row('ai')).toMatchObject({ status: 'configured' });
    expect(await row('siteKeys')).toMatchObject({ status: 'configured' });
    expect(await row('domains')).toMatchObject({ status: 'needs_attention', issue: 'domains_incomplete' });
    mocks.env.CLOUDFLARE_SAAS_API_TOKEN = 'token';
    expect(await row('domains')).toMatchObject({ status: 'configured' });
  });

  it('answers within the time limit when services never do', async () => {
    vi.useFakeTimers();
    const never = () => new Promise<never>(() => undefined);
    mocks.migrations.mockImplementation(never);
    mocks.redis.mockImplementation(never);
    mocks.bucket.mockImplementation(never);
    mocks.analytics.mockImplementation(never);
    mocks.qdrant = { collection: 'configured', servedCollection: vi.fn(never) };
    const pending = (await load())();
    await vi.advanceTimersByTimeAsync(2000);
    const { services } = await pending;
    expect(services).toHaveLength(9);
    expect(Object.fromEntries(services.map(({ id, status }) => [id, status]))).toMatchObject({
      database: 'unknown',
      queue: 'not_responding',
      worker: 'unknown',
      storage: 'not_responding',
      search: 'not_responding',
      analytics: 'not_responding',
      ai: 'not_set_up',
    });
    // The checks ran together, not one after another.
    expect(mocks.bucket.mock.calls[0]?.[0]).toMatchObject({ aborted: true });
  });

  it('shares one round of checks between refreshes for five seconds', async () => {
    vi.useFakeTimers();
    const getServerStatus = await load();
    await Promise.all([getServerStatus(), getServerStatus()]);
    vi.advanceTimersByTime(4000);
    await getServerStatus();
    expect(mocks.bucket).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    await getServerStatus();
    expect(mocks.bucket).toHaveBeenCalledTimes(2);
  });

  it('never returns or logs a secret, connection string or host, even when every check fails with one', async () => {
    const secrets = {
      POSTGRES_URL: 'postgresql://leakuser:leakpass@leakdb.internal:5432/leak',
      REDIS_HOST: 'leakredis.internal',
      REDIS_PASSWORD: 'leak-redis-password',
      STORAGE_ENDPOINT: 'http://leakstorage.internal:9000',
      STORAGE_ACCESS_KEY_ID: 'LEAKACCESSKEY',
      STORAGE_SECRET_ACCESS_KEY: 'leak-storage-secret',
      QDRANT_URL: 'http://leakqdrant.internal:6333',
      QDRANT_API_KEY: 'leak-qdrant-key',
      CLICKHOUSE_URL: 'http://leakclickhouse.internal:8123',
      OPENROUTER_API_KEY: 'sk-or-leak',
      INTEGRATION_CREDENTIAL_ENCRYPTION_KEY: 'leak-encryption-key',
      SMTP_URL: 'smtps://leakmail:leakpass@leaksmtp.internal:465',
      CUSTOM_DOMAIN_PROVIDER: 'cloudflare-saas',
      CLOUDFLARE_SAAS_ZONE_ID: 'leak-zone',
      CLOUDFLARE_SAAS_API_TOKEN: 'leak-cloudflare-token',
      BETTER_AUTH_SECRET: 'leak-auth-secret',
    };
    Object.assign(mocks.env, secrets);
    for (const [name, value] of Object.entries(secrets)) vi.stubEnv(name, value);
    const leak = `connect failed: ${Object.values(secrets).join(' ')}`;
    const assertClean = (text: string) => {
      expect(text).not.toMatch(/leak/i);
      expect(text).not.toMatch(/:\/\/|\.internal|sk-|password|token/i);
      for (const value of Object.values(secrets)) if (value !== 'cloudflare-saas') expect(text).not.toContain(value);
    };

    // Everything answers, then everything fails; a revision someone set by hand to a URL is dropped too.
    vi.stubEnv('NIBLEAF_REVISION', secrets.POSTGRES_URL);
    vi.stubEnv('NIBLEAF_IMAGE_VERSION', secrets.POSTGRES_URL);
    mocks.qdrant = { collection: 'configured', servedCollection: vi.fn().mockResolvedValue('leak-collection') };
    mocks.heartbeat.mockResolvedValue({ ...beat, revision: secrets.POSTGRES_URL });
    assertClean(JSON.stringify(await read()));

    mocks.migrations.mockRejectedValue(new Error(leak));
    mocks.redis.mockRejectedValue(new Error(leak, { cause: new Error(leak) }));
    mocks.bucket.mockRejectedValue(new AggregateError([new Error(leak)], leak));
    mocks.qdrant.servedCollection.mockRejectedValue(new Error(leak));
    mocks.analytics.mockRejectedValue(new Error(leak));
    const failed = await read();
    expect(failed.services.filter((service) => service.status === 'not_responding').map((service) => service.id)).toEqual([
      'queue',
      'storage',
      'search',
      'analytics',
    ]);
    assertClean(JSON.stringify(failed));
    // Compared whole: JSON.stringify turns a logged Error into {}, which would hide a leak.
    const logged = [...mocks.warn.mock.calls].sort(([a], [b]) => a.service.localeCompare(b.service));
    expect(logged).toEqual([
      [{ service: 'analytics', error: 'Error' }, 'Service check failed'],
      [{ service: 'database', error: 'Error' }, 'Service check failed'],
      [{ service: 'queue', error: 'Error' }, 'Service check failed'],
      [{ service: 'search', error: 'Error' }, 'Service check failed'],
      [{ service: 'storage', error: 'AggregateError' }, 'Service check failed'],
    ]);
  });
});
