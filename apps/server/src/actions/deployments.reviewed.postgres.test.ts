import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@nibleaf/bullmq', () => ({ createJob: vi.fn(async () => undefined), QueueNames: { PUBLISH: 'publish', SEARCH: 'search' } }));
vi.mock('../../../worker/src/lib/publish-activation', () => ({ recordPublishReady: vi.fn(async () => undefined) }));
vi.mock('../../../worker/src/lib/notify', () => ({ notifyDeployment: vi.fn(async () => undefined) }));

const download = vi.hoisted(() => vi.fn<() => Promise<string>>());
vi.mock('./importers/github', () => ({
  listGitHubFiles: async () => [{ type: 'blob', path: 'docs/pushed.md' }],
  getGitHubTextFile: download,
}));

describe.skipIf(process.env.REVIEWED_PUBLISH_POSTGRES !== '1')('reviewed publish input in PostgreSQL', () => {
  let db: typeof import('@nibleaf/database');
  let actions: typeof import('./deployments');
  let worker: {
    handlePublishJobs: (job: {
      data: { deploymentId: string; projectId: string; auto: boolean };
      opts: { attempts: number };
      attemptsMade: number;
    }) => Promise<{ pages: number }>;
  };
  const id = `reviewed-${randomUUID()}`;
  let pageId: string;
  beforeAll(async () => {
    vi.stubEnv('ANALYTICS_MODE', 'disabled');
    db = await import('@nibleaf/database');
    actions = await import('./deployments');
    // Resolve at runtime: server declaration builds must not emit worker declarations beside its sources.
    worker = await import(new URL('../../../worker/src/processors/publish.ts', import.meta.url).href);
    await db.prisma.user.create({ data: { id, name: 'Synthetic reviewer', email: `${id}@example.invalid` } });
    await db.prisma.organization.create({ data: { id, name: id } });
    await db.prisma.project.create({ data: { id, name: id, slug: id, organizationId: id } });
    const branch = await db.prisma.branch.create({ data: { projectId: id, name: 'main', isDefault: true } });
    const language = await db.prisma.language.create({ data: { projectId: id, code: 'en', label: 'English', isDefault: true } });
    const page = await db.prisma.page.create({
      data: {
        projectId: id,
        branchId: branch.id,
        languageId: language.id,
        title: 'Reviewed guide',
        slug: 'guide',
        path: 'guide',
        content: 'Reviewed content',
      },
    });
    pageId = page.id;
  }, 120_000);
  afterAll(async () => {
    await db?.prisma.project.deleteMany({ where: { organizationId: id } });
    await db?.prisma.organization.deleteMany({ where: { id } });
    await db?.prisma.platformEvent.deleteMany({ where: { projectId: id } });
    await db?.prisma.user.deleteMany({ where: { id } });
    await db?.prisma.$disconnect();
    vi.unstubAllEnvs();
  });

  const build = (deploymentId: string, auto = false) =>
    worker.handlePublishJobs({ data: { deploymentId, projectId: id, auto }, opts: { attempts: 1 }, attemptsMade: 0 });

  it('stores the approved JSONB input and builds it after a real late page update', async () => {
    const { reviewedStateHash } = await actions.getPendingChanges(id);
    const deployment = await actions.createDeployment(id, id, id, { reviewedStateHash });
    const pending = await db.prisma.deployment.findUniqueOrThrow({ where: { id: deployment.id } });
    expect(pending.approvedSnapshot).toMatchObject({ pages: [expect.objectContaining({ content: 'Reviewed content' })] });
    await db.prisma.page.update({ where: { id: pageId }, data: { content: 'Unreviewed late edit' } });
    await expect(build(deployment.id)).resolves.toEqual({ pages: 1 });
    const published = await db.prisma.deployment.findUniqueOrThrow({ where: { id: deployment.id } });
    expect(published.status).toBe('READY');
    expect(published.snapshot).toMatchObject({ pages: [expect.objectContaining({ content: 'Reviewed content' })] });
    expect(published.approvedSnapshot).toBeNull();
  });

  it('refuses a stale dashboard review before allocating another database row', async () => {
    const reviewed = await actions.getPendingChanges(id);
    const before = await db.prisma.deployment.count({ where: { projectId: id } });
    await db.prisma.page.update({ where: { id: pageId }, data: { content: 'Another unreviewed edit' } });
    await expect(actions.createDeployment(id, id, id, { reviewedStateHash: reviewed.reviewedStateHash })).rejects.toMatchObject({
      code: 'mcp:preview_stale',
    });
    expect(await db.prisma.deployment.count({ where: { projectId: id } })).toBe(before);
  });

  const publish = async (message?: string) => {
    const row = await actions.createDeployment(id, id, id, { message });
    await build(row.id);
    return row;
  };

  // The real import awaits the provider response. Commit the competing action
  // during that read, then run any automatic publish through the real worker.
  const pushDuring = async (duringDownload: () => Promise<void>) => {
    const { runGitWebhookSync, getStoredGitConfig } = await import('./git-webhook');
    const { writeProjectSettings } = await import('./project-settings-storage');
    const { createJob, QueueNames } = await import('@nibleaf/bullmq');
    await writeProjectSettings(id, ({ legacy }) => ({
      git: { provider: 'github', repo: 'acme/docs', path: 'docs', branch: 'main', autoPublish: true },
      legacy,
    }));
    download.mockImplementationOnce(async () => {
      await duringDownload();
      return '# Pushed\n\nImported draft';
    });
    vi.mocked(createJob).mockClear();
    await runGitWebhookSync(id, id, 'main');
    const git = await getStoredGitConfig(id);
    expect(git.lastSyncStatus).toBe('ok');
    const autoJobs = vi
      .mocked(createJob)
      .mock.calls.flatMap(([queue, job]) => (queue === QueueNames.PUBLISH && 'auto' in job.data && job.data.auto ? [job.data.deploymentId] : []));
    for (const deploymentId of autoJobs) await build(deploymentId, true);
    return { autoJobs, git };
  };

  it('a restore committed during a Git download stays live until a manual publish', async () => {
    const target = await publish();
    // The same target was already restored before this push.
    await build((await actions.rollbackDeployment(id, id, target.id, id)).id);
    await db.prisma.page.update({ where: { id: pageId }, data: { content: 'Later version' } });
    await publish();
    let restoredId: string | undefined;
    const { autoJobs, git } = await pushDuring(async () => {
      const restored = await actions.rollbackDeployment(id, id, target.id, id);
      await build(restored.id);
      restoredId = restored.id;
    });
    expect(restoredId).toBeDefined();
    const draft = await db.prisma.page.findFirstOrThrow({ where: { projectId: id, slug: 'pushed' } });
    expect(draft.content).toContain('Imported draft');
    expect((await actions.getLatestReadyDeployment(id))?.id).toBe(restoredId);
    expect(autoJobs).toEqual([]);
    expect(git.lastSyncError).toBe('publish:restored');
    const manual = await publish();
    expect(await actions.getLatestReadyDeployment(id)).toMatchObject({
      id: manual.id,
      snapshot: { pages: expect.arrayContaining([expect.objectContaining({ id: draft.id, content: draft.content })]) },
    });
  }, 60_000);

  it('detects a pending restore even with a newer publish in the queue', async () => {
    const target = await publish();
    const { autoJobs, git } = await pushDuring(async () => {
      await actions.rollbackDeployment(id, id, target.id, id);
      await actions.createDeployment(id, id, id, {});
    });
    expect(autoJobs).toEqual([]);
    expect(git.lastSyncError).toBe('publish:restored');
    expect(await db.prisma.deployment.count({ where: { projectId: id, version: { gt: target.version } } })).toBe(2);
  }, 60_000);

  it('still auto-publishes after a manual publish with a restore-like message', async () => {
    const target = await publish();
    const { autoJobs, git } = await pushDuring(async () => {
      await db.prisma.page.update({ where: { id: pageId }, data: { content: 'Newer draft' } });
      await publish(`Rollback to v${target.version}`);
    });
    expect(autoJobs).toHaveLength(1);
    expect((await actions.getLatestReadyDeployment(id))?.id).toBe(autoJobs[0]);
    expect(git.lastSyncError).toBeUndefined();
  }, 60_000);
});
