import { starterBodyHash } from '@nibleaf/auth/starter-body.server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createJob: vi.fn(),
  projectFindFirst: vi.fn(),
  projectFindUnique: vi.fn(),
  pageFindMany: vi.fn(),
  deploymentAggregate: vi.fn(),
  deploymentCreate: vi.fn(),
  deploymentFindFirst: vi.fn(),
  deploymentUpdateMany: vi.fn(),
  platformEventCreate: vi.fn(),
  dismissalFindMany: vi.fn(),
  transactionOptions: vi.fn(),
}));

vi.mock('@nibleaf/bullmq', () => ({ createJob: mocks.createJob, QueueNames: { PUBLISH: 'publish' } }));
vi.mock('@nibleaf/database', () => {
  const prisma = {
    project: { findFirst: mocks.projectFindFirst, findUnique: mocks.projectFindUnique },
    page: { findMany: mocks.pageFindMany },
    deployment: {
      aggregate: mocks.deploymentAggregate,
      create: mocks.deploymentCreate,
      findFirst: mocks.deploymentFindFirst,
      updateMany: mocks.deploymentUpdateMany,
    },
    platformEvent: { create: mocks.platformEventCreate },
    openApiMentionDismissal: { findMany: mocks.dismissalFindMany },
    // The publish input is read under the project lock (covered in PostgreSQL
    // by deployments.address-adoption.postgres.test.ts); here it is a no-op.
    $queryRaw: async () => [],
    $transaction: (work: (tx: unknown) => Promise<unknown>, options?: unknown) => {
      mocks.transactionOptions(options);
      return work(prisma);
    },
  };
  return {
    // The canonical free plan as seeded in production: no entitlement rows.
    deliveryPlanSelect: {},
    loadDefaultDeliveryPlan: async () => ({ key: 'free', active: true, entitlements: [] }),
    Prisma: { PrismaClientKnownRequestError: class extends Error {} },
    prisma,
  };
});

import { Prisma } from '@nibleaf/database';
import { logger } from '@nibleaf/logger';
import { reviewedSnapshotDigest } from '@/lib/reviewed-snapshot';
import { createDeployment, getCurrentDraft, getCurrentSnapshot, getPendingChanges, rollbackDeployment } from './deployments';

const project = (redirects: Array<{ from: string; to: string }>) => ({
  id: 'project-1',
  organizationId: 'org-1',
  name: 'Docs',
  slug: 'docs',
  description: null,
  icon: null,
  config: { redirects },
  starterBaselines: [] as { bodyHash: string }[],
  takedownAt: null,
  addons: [{ key: 'feedback', enabled: true, config: { placement: 'after-content', presentation: 'compact' } }],
  organization: {
    usagePlan: {
      status: 'active',
      effectiveAt: new Date('2026-01-01T00:00:00.000Z'),
      expiresAt: null,
      plan: {
        key: 'pro',
        active: true,
        entitlements: [] as { capabilityKey: string; enabled: boolean; meter: { active: boolean } | null }[],
      },
    },
  },
  languages: [
    {
      id: 'language-1',
      code: 'en',
      label: 'English',
      direction: 'LTR',
      isDefault: true,
      enabled: true,
      position: 0,
      config: null,
      projectTranslations: [],
    },
  ],
  branches: [{ id: 'branch-1', name: 'main', isDefault: true, createdAt: new Date('2026-01-01') }],
});

const page = {
  id: 'page-1',
  projectId: 'project-1',
  languageId: 'language-1',
  branchId: 'branch-1',
  parentId: null,
  kind: 'PAGE',
  title: 'Current',
  slug: 'current',
  path: 'current',
  icon: null,
  description: null,
  content: '',
  config: null,
  translationKey: null,
  position: 0,
  hidden: false,
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
  language: { code: 'en' },
};

describe('createDeployment redirect preflight', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createJob.mockResolvedValue(undefined);
    mocks.platformEventCreate.mockResolvedValue({});
    mocks.pageFindMany.mockResolvedValue([page]);
    mocks.deploymentAggregate.mockResolvedValue({ _max: { version: 2 } });
    mocks.deploymentCreate.mockResolvedValue({ id: 'deployment-3', projectId: 'project-1', version: 3, status: 'PENDING' });
  });

  it('shares one deadline across version-conflict retries, so retries cannot multiply the wait', async () => {
    const value = project([]);
    mocks.projectFindFirst.mockResolvedValue(value);
    mocks.projectFindUnique.mockResolvedValue(value);
    let now = 1_000_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    // Each attempt takes 20 s and loses its version to a concurrent publish.
    mocks.deploymentCreate.mockImplementation(async () => {
      now += 20_000;
      throw Object.assign(new Prisma.PrismaClientKnownRequestError('version taken', { code: 'P2002', clientVersion: 'test' }), { code: 'P2002' });
    });
    try {
      await expect(createDeployment('org-1', 'project-1', 'user-1', {})).rejects.toMatchObject({ code: 'publish:busy', status: 409 });
    } finally {
      clock.mockRestore();
    }
    // 30 s in all: the second attempt gets the 10 s left, and there is no third.
    expect(mocks.deploymentCreate).toHaveBeenCalledTimes(2);
    expect(mocks.transactionOptions.mock.calls.map(([options]) => options)).toEqual([
      { maxWait: 2000, timeout: 30_000 },
      { maxWait: 2000, timeout: 10_000 },
    ]);
    expect(mocks.createJob).not.toHaveBeenCalled();
  });

  it('fails atomically before version allocation or enqueue when a destination is unpublished', async () => {
    const value = project([{ from: '/old', to: '/deleted' }]);
    mocks.projectFindFirst.mockResolvedValue(value);
    mocks.projectFindUnique.mockResolvedValue(value);

    await expect(createDeployment('org-1', 'project-1', 'user-1', {})).rejects.toMatchObject({
      code: 'http:bad_request',
      details: { redirectIssues: [expect.objectContaining({ code: 'destination-not-found', sequence: ['/old', '/deleted'] })] },
    });
    expect(mocks.deploymentAggregate).not.toHaveBeenCalled();
    expect(mocks.deploymentCreate).not.toHaveBeenCalled();
    expect(mocks.createJob).not.toHaveBeenCalled();
  });

  it('accepts a valid chain and enqueues exactly one deployment for the scoped project', async () => {
    const value = project([
      { from: '/old', to: '/renamed' },
      { from: '/renamed', to: '/current' },
    ]);
    mocks.projectFindFirst.mockResolvedValue(value);
    mocks.projectFindUnique.mockResolvedValue(value);

    await expect(
      createDeployment('org-1', 'project-1', 'user-1', {
        message: 'Redirect cleanup',
        firstPublishAttribution: { entry_point: 'free_tool', intent: 'first_publish', source: 'rtl_readiness_grader' },
      }),
    ).resolves.toMatchObject({ id: 'deployment-3', version: 3 });
    expect(mocks.deploymentCreate).toHaveBeenCalledTimes(1);
    expect(mocks.createJob).toHaveBeenCalledWith(
      'publish',
      {
        name: 'publish-deployment',
        data: {
          deploymentId: 'deployment-3',
          projectId: 'project-1',
          skipGrammarChecks: false,
          auto: false,
          firstPublishAttribution: { entry_point: 'free_tool', intent: 'first_publish', source: 'rtl_readiness_grader' },
        },
      },
      { jobId: 'publish-deployment-3' },
    );
  });

  it('rejects dashboard content edited after review and captures the reviewed input before enqueue', async () => {
    mocks.projectFindFirst.mockResolvedValue(project([]));
    mocks.projectFindUnique.mockResolvedValue(project([]));
    const reviewed = await getCurrentSnapshot('project-1');
    const reviewedStateHash = reviewedSnapshotDigest(reviewed);
    mocks.pageFindMany.mockResolvedValue([{ ...page, content: 'Unreviewed late edit' }]);
    await expect(createDeployment('org-1', 'project-1', 'user-1', { reviewedStateHash })).rejects.toMatchObject({ code: 'mcp:preview_stale' });
    expect(mocks.deploymentCreate).not.toHaveBeenCalled();
    // MCP's already verified input is passed directly; a late database edit cannot replace it.
    await createDeployment('org-1', 'project-1', 'user-1', {}, 'en', reviewed);
    expect(mocks.deploymentCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ approvedSnapshot: expect.objectContaining({ pages: [expect.objectContaining({ content: page.content })] }) }),
    });
  });

  it('removes enabled add-ons from preflight delivery when the entitlement is disabled', async () => {
    const value = project([]);
    value.organization.usagePlan.plan.entitlements.push({ capabilityKey: 'addons.feedback', enabled: false, meter: null });
    mocks.projectFindUnique.mockResolvedValue(value);

    const snapshot = await getCurrentSnapshot('project-1');

    expect(snapshot.project.config).toMatchObject({ addons: { feedback: false } });
  });

  it('does not reveal or publish a project outside the caller organization', async () => {
    mocks.projectFindFirst.mockResolvedValue(null);

    await expect(createDeployment('other-org', 'project-1', 'user-1', {})).rejects.toMatchObject({ code: 'database:not_found' });
    expect(mocks.projectFindUnique).not.toHaveBeenCalled();
    expect(mocks.deploymentCreate).not.toHaveBeenCalled();
    expect(mocks.createJob).not.toHaveBeenCalled();
  });

  it('settles a queue rejection immediately and returns a plain retryable error', async () => {
    mocks.projectFindFirst.mockResolvedValue(project([]));
    mocks.projectFindUnique.mockResolvedValue(project([]));
    mocks.createJob.mockRejectedValueOnce(new Error('Redis connection refused: private connection details'));
    mocks.deploymentUpdateMany.mockResolvedValue({ count: 1 });
    await expect(createDeployment('org-1', 'project-1', 'user-1', {})).rejects.toMatchObject({
      code: 'http:internal',
      message: 'Publishing could not be queued. Please try publishing again.',
      details: { deploymentId: 'deployment-3' },
    });
    expect(mocks.deploymentUpdateMany).toHaveBeenCalledWith({
      where: { id: 'deployment-3', projectId: 'project-1', status: 'PENDING' },
      data: { status: 'FAILED', error: 'Publishing could not be queued. Please try publishing again.', completedAt: expect.any(Date) },
    });
  });

  it('queues a rollback with the exact historical snapshot for worker activation and indexing', async () => {
    mocks.projectFindFirst.mockResolvedValue(project([]));
    const snapshot = { project: { name: 'Historical docs' }, pages: [{ content: 'Historical content' }] };
    mocks.deploymentFindFirst.mockResolvedValue({ id: 'old', status: 'READY', version: 1, snapshot, pagesCount: 1 });
    await rollbackDeployment('org-1', 'project-1', 'old', 'user-1', 'ar');
    expect(mocks.deploymentCreate).toHaveBeenCalledWith({ data: expect.objectContaining({ status: 'PENDING', snapshot, pagesCount: 1 }) });
    expect(mocks.createJob).toHaveBeenCalledWith(
      'publish',
      {
        name: 'publish-deployment',
        data: { deploymentId: 'deployment-3', projectId: 'project-1', auto: false, locale: 'ar' },
      },
      { jobId: 'publish-deployment-3' },
    );
  });

  it('keeps an accepted publish active when the queue loses its acknowledgement after the worker claim', async () => {
    mocks.projectFindFirst.mockResolvedValue(project([]));
    mocks.projectFindUnique.mockResolvedValue(project([]));
    mocks.createJob.mockRejectedValueOnce(new Error('ACK lost'));
    mocks.deploymentUpdateMany.mockResolvedValue({ count: 0 });
    mocks.deploymentFindFirst.mockResolvedValue({ id: 'deployment-3', projectId: 'project-1', status: 'BUILDING' });
    await expect(createDeployment('org-1', 'project-1', 'user-1', {})).resolves.toMatchObject({ status: 'BUILDING' });
  });

  it('settles a rollback enqueue failure without replacing the current live deployment', async () => {
    mocks.projectFindFirst.mockResolvedValue(project([]));
    mocks.deploymentFindFirst.mockResolvedValue({ status: 'READY', version: 1, snapshot: { pages: [] }, pagesCount: 0 });
    mocks.createJob.mockRejectedValueOnce(new Error('Redis unavailable'));
    mocks.deploymentUpdateMany.mockResolvedValue({ count: 1 });
    await expect(rollbackDeployment('org-1', 'project-1', 'old', 'user-1')).rejects.toMatchObject({ code: 'http:internal' });
    expect(mocks.deploymentCreate).toHaveBeenCalledWith({ data: expect.objectContaining({ status: 'PENDING' }) });
    expect(mocks.deploymentUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'deployment-3', projectId: 'project-1', status: 'PENDING' },
        data: expect.objectContaining({ status: 'FAILED' }),
      }),
    );
  });
});

describe('pending changes after a language move', () => {
  const arabic = { ...project([]).languages[0], id: 'language-2', code: 'ar', label: 'العربية', direction: 'RTL', isDefault: false, position: 1 };
  const bilingual = { ...project([]), languages: [project([]).languages[0], arabic] };
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projectFindFirst.mockResolvedValue(bilingual);
    mocks.projectFindUnique.mockResolvedValue(bilingual);
  });

  it('lists a top-level page that only changed language, and changes the reviewed fingerprint', async () => {
    // Published in English; then moved to the empty Arabic section with the same slug, path, parent and position.
    mocks.pageFindMany.mockResolvedValue([page]);
    const published = await getCurrentSnapshot('project-1');
    mocks.deploymentFindFirst.mockResolvedValue({ id: 'deployment-1', version: 1, status: 'READY', snapshot: published, completedAt: new Date() });
    const unchanged = await getPendingChanges('project-1');
    expect(unchanged.changes).toEqual([]);

    mocks.pageFindMany.mockResolvedValue([{ ...page, languageId: 'language-2', language: { code: 'ar' } }]);
    const moved = await getPendingChanges('project-1');
    expect(moved.changes).toEqual([expect.objectContaining({ id: 'page-1', status: 'modified', languageCode: 'ar', fields: ['language'] })]);
    expect(moved.reviewedStateHash).not.toBe(unchanged.reviewedStateHash);
  });
});

describe('pending changes: up to date', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pageFindMany.mockResolvedValue([page]);
  });

  it('is never up to date before the first publish, even with no pages', async () => {
    mocks.projectFindUnique.mockResolvedValue(project([]));
    mocks.deploymentFindFirst.mockResolvedValue(null);
    mocks.pageFindMany.mockResolvedValue([]);
    const pending = await getPendingChanges('project-1');
    expect(pending).toMatchObject({ hasRealContent: false, hasBaseline: false, upToDate: false, changes: [] });
  });

  it('derives content completion before the first publish diff is truncated', async () => {
    mocks.projectFindUnique.mockResolvedValue(project([]));
    mocks.deploymentFindFirst.mockResolvedValue(null);
    mocks.pageFindMany.mockResolvedValue([{ ...page, content: `${'An authored line.\n'.repeat(500)}The final instruction.` }]);
    const pending = await getPendingChanges('project-1');
    expect(pending.hasRealContent).toBe(true);
    expect(pending.changes[0]?.truncated).toBe(true);
  });

  it('never lists groups as URL changes but still publishes their navigation metadata', async () => {
    mocks.projectFindUnique.mockResolvedValue(project([]));
    mocks.deploymentFindFirst.mockResolvedValue(null);
    const group = { ...page, id: 'group-1', kind: 'GROUP', title: 'Guides', slug: 'guides', path: 'guides' };
    mocks.pageFindMany.mockResolvedValue([group, page]);
    const pending = await getPendingChanges('project-1');
    expect(pending.changes.map((change) => change.id)).toEqual([page.id]);

    const published = await getCurrentSnapshot('project-1');
    mocks.deploymentFindFirst.mockResolvedValue({ id: 'deployment-1', version: 1, status: 'READY', snapshot: published, completedAt: new Date() });
    mocks.pageFindMany.mockResolvedValue([{ ...group, title: 'Tutorials' }, page]);
    expect(await getPendingChanges('project-1')).toMatchObject({ upToDate: false, changes: [] });
    mocks.pageFindMany.mockResolvedValue([page]);
    expect(await getPendingChanges('project-1')).toMatchObject({ upToDate: false, changes: [] });
  });

  it('lists only the new folder landing when its peers first receive a false flag', async () => {
    const peer = { ...page, id: 'peer', path: 'peer', slug: 'peer' };
    mocks.pageFindMany.mockResolvedValue([page, peer]);
    mocks.projectFindUnique.mockResolvedValue(project([]));
    const published = await getCurrentSnapshot('project-1');
    mocks.deploymentFindFirst.mockResolvedValue({ id: 'deployment-1', version: 1, status: 'READY', snapshot: published, completedAt: new Date() });
    mocks.pageFindMany.mockResolvedValue([{ ...page, gitImportSource: { path: 'current/index.md' } }, peer]);
    expect(await getPendingChanges('project-1')).toMatchObject({ upToDate: false, changes: [{ status: 'modified' }] });
  });

  it('is up to date only when the draft would publish exactly what is live', async () => {
    mocks.projectFindUnique.mockResolvedValue(project([]));
    const published = await getCurrentSnapshot('project-1');
    mocks.deploymentFindFirst.mockResolvedValue({ id: 'deployment-1', version: 1, status: 'READY', snapshot: published, completedAt: new Date() });
    expect(await getPendingChanges('project-1')).toMatchObject({ hasBaseline: true, upToDate: true, changes: [] });

    // A redirect is not a page change, but it still ships with a publish.
    mocks.projectFindUnique.mockResolvedValue(project([{ from: '/old', to: '/current' }]));
    expect(await getPendingChanges('project-1')).toMatchObject({ hasBaseline: true, upToDate: false, changes: [] });

    mocks.projectFindUnique.mockResolvedValue(project([]));
    mocks.pageFindMany.mockResolvedValue([{ ...page, content: 'Edited' }]);
    expect(await getPendingChanges('project-1')).toMatchObject({ upToDate: false, changes: [expect.objectContaining({ status: 'modified' })] });
  });

  it('says when navigation groups change, also alongside page changes', async () => {
    mocks.projectFindUnique.mockResolvedValue(project([]));
    const group = { ...page, id: 'group-1', kind: 'GROUP', title: 'Guides', slug: 'guides', path: 'guides' };
    mocks.pageFindMany.mockResolvedValue([group, page]);
    const published = await getCurrentSnapshot('project-1');
    mocks.deploymentFindFirst.mockResolvedValue({ id: 'deployment-1', version: 1, status: 'READY', snapshot: published, completedAt: new Date() });

    mocks.pageFindMany.mockResolvedValue([group, { ...page, content: 'Edited' }]);
    expect(await getPendingChanges('project-1')).toMatchObject({ groupsChanged: false, changes: [expect.objectContaining({ status: 'modified' })] });

    mocks.pageFindMany.mockResolvedValue([
      { ...group, title: 'Tutorials' },
      { ...page, content: 'Edited' },
    ]);
    expect(await getPendingChanges('project-1')).toMatchObject({ groupsChanged: true, changes: [expect.objectContaining({ status: 'modified' })] });

    mocks.pageFindMany.mockResolvedValue([{ ...page, content: 'Edited' }]);
    expect(await getPendingChanges('project-1')).toMatchObject({ groupsChanged: true });
  });

  it('reports removed and added URLs when Git sync converts a page into a group or back', async () => {
    mocks.projectFindUnique.mockResolvedValue(project([]));
    const published = await getCurrentSnapshot('project-1');
    mocks.deploymentFindFirst.mockResolvedValue({ id: 'd1', version: 1, status: 'READY', snapshot: published, completedAt: new Date() });
    mocks.pageFindMany.mockResolvedValue([{ ...page, kind: 'GROUP' }]);
    expect((await getPendingChanges('project-1')).changes).toMatchObject([{ id: page.id, status: 'removed', kind: 'PAGE' }]);

    const grouped = await getCurrentSnapshot('project-1');
    mocks.deploymentFindFirst.mockResolvedValue({ id: 'd2', version: 2, status: 'READY', snapshot: grouped, completedAt: new Date() });
    mocks.pageFindMany.mockResolvedValue([page]);
    expect((await getPendingChanges('project-1')).changes).toMatchObject([{ id: page.id, status: 'added', kind: 'PAGE' }]);
  });

  it("carries a moved page's live address, so a copied link opens until the next publish", async () => {
    mocks.projectFindUnique.mockResolvedValue(project([]));
    mocks.pageFindMany.mockResolvedValue([page]);
    const published = await getCurrentSnapshot('project-1');
    mocks.deploymentFindFirst.mockResolvedValue({ id: 'deployment-1', version: 1, status: 'READY', snapshot: published, completedAt: new Date() });

    mocks.pageFindMany.mockResolvedValue([{ ...page, slug: 'renamed', path: 'renamed' }]);
    const [moved] = (await getPendingChanges('project-1')).changes;
    expect(moved).toMatchObject({ status: 'modified', path: 'renamed', published: { path: 'current' } });

    // A content-only edit keeps the address: nothing extra to carry.
    mocks.pageFindMany.mockResolvedValue([{ ...page, content: 'Edited' }]);
    const [edited] = (await getPendingChanges('project-1')).changes;
    expect(edited?.published).toBeUndefined();
  });
});

describe('pending and overview starter content contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.deploymentFindFirst.mockResolvedValue(null);
  });

  it('carries the project baseline relation and raw bodies through the same draft read path', async () => {
    const raw = 'Original {{ product }} starter.';
    const value = project([]);
    Object.assign(value.config, { variables: [{ key: 'product', value: 'Resolved product name' }] });
    value.starterBaselines = [{ bodyHash: starterBodyHash(raw) }];
    mocks.projectFindUnique.mockResolvedValue(value);
    mocks.pageFindMany.mockResolvedValue([
      { ...page, content: raw },
      { ...page, id: 'page-copy', path: 'renamed/copy', content: raw },
    ]);
    const draft = await getCurrentDraft('project-1');
    expect(draft.snapshot.pages[0]?.content).toBe('Original Resolved product name starter.');
    const serialized = JSON.stringify(draft.snapshot);
    expect(serialized).not.toContain('bodyHash');
    expect(serialized).not.toContain('starterBaselines');
    expect(serialized).not.toContain('rawBodies');
    const pending = await getPendingChanges('project-1', draft);
    expect(pending.hasRealContent).toBe(false);
    expect(pending).not.toHaveProperty('baselines');
    expect(pending).not.toHaveProperty('rawBodies');
    expect(mocks.projectFindUnique).toHaveBeenCalledTimes(1);
    expect(mocks.projectFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ include: expect.objectContaining({ starterBaselines: { select: { bodyHash: true } } }) }),
    );
    expect(mocks.pageFindMany).toHaveBeenCalledTimes(1);
  });

  it('flips for one real edit without reloading the draft in the pending check', async () => {
    const value = project([]);
    value.starterBaselines = [{ bodyHash: starterBodyHash('Original starter.') }];
    mocks.projectFindUnique.mockResolvedValue(value);
    mocks.pageFindMany.mockResolvedValue([{ ...page, content: 'Original starter. A real addition.' }]);
    expect((await getPendingChanges('project-1')).hasRealContent).toBe(true);
    expect(mocks.projectFindUnique).toHaveBeenCalledTimes(1);
    expect(mocks.pageFindMany).toHaveBeenCalledTimes(1);
  });
});

describe('pages that mention outdated API names', () => {
  const change = (key: string, name: string) => ({ key, change: 'removed', kind: 'name', name });
  const withSpec = (changes: unknown) =>
    Object.assign(project([]), {
      openApiDocument: {
        document: { openapi: '3.1.0', info: { title: 'API', version: '1' }, paths: {} },
        title: 'API',
        path: 'api',
        contentHash: 'h1',
        changes,
      },
    });
  const list = {
    version: 1,
    contentHash: 'h1',
    changes: [change('k1', 'domain_id'), change('k2', 'folder_id')],
    livePaths: [],
    basePaths: [],
    hosts: [],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pageFindMany.mockResolvedValue([{ ...page, content: 'Send `domain_id` and `folder_id`.' }]);
    mocks.dismissalFindMany.mockResolvedValue([{ pageId: 'page-1', changeKey: 'k2' }]);
  });

  it.each(['before', 'after'])('lists them %s the first publish, without what the team marked as intentional', async (when) => {
    mocks.projectFindUnique.mockResolvedValue(withSpec(null));
    const { snapshot } = await getCurrentDraft('project-1');
    mocks.deploymentFindFirst.mockResolvedValue(when === 'after' ? { version: 1, completedAt: new Date(), snapshot } : null);
    const without = await getPendingChanges('project-1');
    expect(without).toMatchObject({ intentionalApiMentions: [], apiMentionsUnchecked: false });
    // Without a change list there is nothing to look up.
    expect(mocks.dismissalFindMany).not.toHaveBeenCalled();

    mocks.projectFindUnique.mockResolvedValue(withSpec(list));
    const pending = await getPendingChanges('project-1');
    expect(pending.checks.filter(({ code }) => code === 'api-mention')).toEqual([
      expect.objectContaining({ pageId: 'page-1', severity: 'warning', detail: 'domain_id', apiChange: expect.objectContaining({ key: 'k1' }) }),
    ]);
    // The marked one is listed apart, so it is neither a warning nor lost.
    expect(pending.intentionalApiMentions).toEqual([
      expect.objectContaining({ code: 'api-mention', pageId: 'page-1', detail: 'folder_id', apiChange: expect.objectContaining({ key: 'k2' }) }),
    ]);
    // Advisory: the reviewed content, and so the publish, is the same with or without them.
    expect(pending.reviewedStateHash).toBe(without.reviewedStateHash);
  });

  it.each(['before', 'after'])('keeps the publish check working %s the first publish when the mentions cannot be read', async (when) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    mocks.projectFindUnique.mockResolvedValue(withSpec(list));
    const { snapshot } = await getCurrentDraft('project-1');
    mocks.deploymentFindFirst.mockResolvedValue(when === 'after' ? { version: 1, completedAt: new Date(), snapshot } : null);
    mocks.pageFindMany.mockResolvedValue([{ ...page, content: 'Send `domain_id`. ![](/missing-alt.png)' }]);
    const failure = new Error('relation "open_api_mention_dismissals" does not exist');
    mocks.dismissalFindMany.mockRejectedValue(failure);

    const pending = await getPendingChanges('project-1');
    // The other checks and the change list are all there; only the advice is missing.
    expect(pending.checks.map(({ code }) => code)).toContain('missing-alt');
    expect(pending.checks.some(({ code }) => code === 'api-mention')).toBe(false);
    expect(pending).toMatchObject({ intentionalApiMentions: [], apiMentionsUnchecked: true });
    expect(pending.changes).toContainEqual(expect.objectContaining({ id: 'page-1' }));
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ err: failure, projectId: 'project-1' }), expect.any(String));
    warn.mockRestore();
  });

  it('answers without the mentions when finding them takes too long, and finds them the next time', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    mocks.projectFindUnique.mockResolvedValue(withSpec(list));
    mocks.deploymentFindFirst.mockResolvedValue(null);
    mocks.pageFindMany.mockResolvedValue([{ ...page, content: 'Slow page: `domain_id`. ![](/missing-alt.png)' }]);
    let time = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => {
      time += 600;
      return time;
    });
    const slow = await getPendingChanges('project-1');
    clock.mockRestore();
    // The same answer as when the lookup fails.
    expect(slow.checks.map(({ code }) => code)).toContain('missing-alt');
    expect(slow.checks.some(({ code }) => code === 'api-mention')).toBe(false);
    expect(slow).toMatchObject({ intentionalApiMentions: [], apiMentionsUnchecked: true });
    expect(warn).toHaveBeenCalledExactlyOnceWith({ projectId: 'project-1', elapsedMs: 1200 }, expect.any(String));
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/Slow page|domain_id/);
    warn.mockRestore();

    const next = await getPendingChanges('project-1');
    expect(next.checks.some(({ code }) => code === 'api-mention')).toBe(true);
    expect(next.apiMentionsUnchecked).toBe(false);
    expect(next.reviewedStateHash).toBe(slow.reviewedStateHash);
  });

  it('ignores a list written for another version of the document', async () => {
    mocks.projectFindUnique.mockResolvedValue(withSpec({ ...list, contentHash: 'older' }));
    mocks.deploymentFindFirst.mockResolvedValue(null);
    expect((await getPendingChanges('project-1')).checks.some(({ code }) => code === 'api-mention')).toBe(false);
  });
});
