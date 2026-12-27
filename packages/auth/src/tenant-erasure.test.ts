import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createJob: vi.fn(),
  getJob: vi.fn(),
  removeJob: vi.fn(),
  beginUsageDeletion: vi.fn(),
  deleteProjectAnalytics: vi.fn(),
  deleteProjectAiConversations: vi.fn(),
  deleteProjectUsage: vi.fn(),
  projectFindUnique: vi.fn(),
  markerFindUnique: vi.fn(),
  checkpointUpdateMany: vi.fn(),
  projectDelete: vi.fn(),
  pageTrashDeleteMany: vi.fn(),
  translationReviewsDelete: vi.fn(),
  changeProposalDeleteMany: vi.fn(),
  revisionsDelete: vi.fn(),
  revisionStatesDelete: vi.fn(),
  organizationUpdate: vi.fn(),
  otherWebsites: vi.fn(),
  queryRaw: vi.fn(),
  mirrorSecretUpsert: vi.fn(),
  mirrorSecretDelete: vi.fn(),
}));

vi.mock('@nibleaf/bullmq', () => ({
  createJob: mocks.createJob,
  getJob: mocks.getJob,
  removeJob: mocks.removeJob,
  QueueNames: { ERASURE: 'erasure', SEARCH: 'search' },
}));
vi.mock('@nibleaf/clickhouse', () => ({
  clickHouseWritesEnabled: () => true,
  keys: () => ({ ANALYTICS_MODE: 'clickhouse' }),
  deleteProjectAnalytics: mocks.deleteProjectAnalytics,
  deleteProjectAiConversations: mocks.deleteProjectAiConversations,
  deleteProjectUsage: mocks.deleteProjectUsage,
}));
vi.mock('@nibleaf/database', () => ({
  beginUsageDeletion: mocks.beginUsageDeletion,
  prisma: {
    $transaction: async (work: (tx: unknown) => unknown) =>
      work({
        $queryRaw: mocks.queryRaw,
        organization: {
          findUniqueOrThrow: async () => ({ metadata: JSON.stringify({ plan: 'pro', git: { repo: 'acme/project-a' }, integrations: { a: 1 } }) }),
          update: mocks.organizationUpdate,
        },
        organizationGitWebhookSecret: { upsert: mocks.mirrorSecretUpsert, deleteMany: mocks.mirrorSecretDelete },
        pageRevision: { deleteMany: mocks.revisionsDelete },
        pageRevisionState: { deleteMany: mocks.revisionStatesDelete },
        pageTrash: { deleteMany: mocks.pageTrashDeleteMany },
        pageTranslationReview: { deleteMany: mocks.translationReviewsDelete },
        changeProposal: { deleteMany: mocks.changeProposalDeleteMany },
        project: { delete: mocks.projectDelete, findMany: mocks.otherWebsites },
      }),
    project: { findUnique: mocks.projectFindUnique, delete: mocks.projectDelete },
    usageStorageMarker: { findUnique: mocks.markerFindUnique },
    usageProviderCheckpoint: { updateMany: mocks.checkpointUpdateMany },
  },
}));

import { eraseProject, TenantErasureProjectNotFoundError, TenantUsageDeletionPendingError } from './tenant-erasure';

describe('shared tenant privacy erasure', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projectFindUnique.mockResolvedValue({ id: 'project-a', organizationId: 'org-after-move', dataTenantId: 'org-a' });
    mocks.beginUsageDeletion.mockResolvedValue({ exists: true, hadStorageMarker: true, pendingCount: 0 });
    mocks.deleteProjectAnalytics.mockResolvedValue(undefined);
    mocks.deleteProjectAiConversations.mockResolvedValue(undefined);
    mocks.deleteProjectUsage.mockResolvedValue(undefined);
    mocks.createJob.mockResolvedValue(undefined);
    mocks.getJob.mockResolvedValue(undefined);
    mocks.removeJob.mockResolvedValue(true);
    mocks.checkpointUpdateMany.mockResolvedValue({ count: 0 });
    mocks.projectDelete.mockResolvedValue({ id: 'org-a' });
    mocks.pageTrashDeleteMany.mockResolvedValue({ count: 0 });
    mocks.otherWebsites.mockResolvedValue([]);
    mocks.queryRaw.mockReset();
    mocks.queryRaw.mockResolvedValue([{ id: 'org-after-move', organizationId: 'org-after-move' }]);
  });

  it('fails closed before ClickHouse, search, or relational deletion while usage is pending', async () => {
    mocks.beginUsageDeletion.mockResolvedValue({ exists: true, hadStorageMarker: true, pendingCount: 1 });
    await expect(eraseProject('project-a')).rejects.toBeInstanceOf(TenantUsageDeletionPendingError);
    expect(mocks.deleteProjectUsage).not.toHaveBeenCalled();
    expect(mocks.createJob).not.toHaveBeenCalled();
    expect(mocks.projectDelete).not.toHaveBeenCalled();
    expect(mocks.pageTrashDeleteMany).not.toHaveBeenCalled();
  });

  it('tombstones retained facts, queues search and storage erasure, then deletes relational scope', async () => {
    await eraseProject('project-a');
    expect(mocks.deleteProjectUsage).toHaveBeenCalledWith('org-a', 'project-a');
    expect(mocks.createJob).toHaveBeenCalledTimes(2);
    expect(mocks.createJob).toHaveBeenCalledWith(
      'search',
      { name: 'delete-project', data: { projectId: 'project-a' } },
      { jobId: 'search-delete-project-a' },
    );
    expect(mocks.createJob).toHaveBeenCalledWith(
      'erasure',
      { name: 'erase-project-storage', data: { projectId: 'project-a' } },
      { jobId: 'erase-storage-project-a', delay: 60_000 },
    );
    expect(mocks.revisionsDelete).toHaveBeenCalledExactlyOnceWith({ where: { projectId: 'project-a' } });
    expect(mocks.revisionStatesDelete).toHaveBeenCalledExactlyOnceWith({ where: { projectId: 'project-a' } });
    expect(mocks.revisionsDelete).toHaveBeenCalledBefore(mocks.projectDelete);
    expect(mocks.translationReviewsDelete).toHaveBeenCalledExactlyOnceWith({ where: { projectId: 'project-a' } });
    expect(mocks.translationReviewsDelete).toHaveBeenCalledBefore(mocks.projectDelete);
    expect(mocks.deleteProjectUsage).toHaveBeenCalledBefore(mocks.createJob);
    expect(Math.max(...mocks.createJob.mock.invocationCallOrder)).toBeLessThan(mocks.projectDelete.mock.invocationCallOrder[0] ?? 0);
    // Trash (deleted page content, comment bodies) is purged explicitly, not only by cascade.
    expect(mocks.pageTrashDeleteMany).toHaveBeenCalledExactlyOnceWith({ where: { projectId: 'project-a' } });
    expect(mocks.pageTrashDeleteMany).toHaveBeenCalledBefore(mocks.projectDelete);
    // Proposals (page text and comment bodies) too.
    expect(mocks.changeProposalDeleteMany).toHaveBeenCalledExactlyOnceWith({ where: { projectId: 'project-a' } });
    expect(mocks.changeProposalDeleteMany).toHaveBeenCalledBefore(mocks.projectDelete);
  });

  it("hands the organization's settings mirror to the one remaining website before the delete", async () => {
    mocks.otherWebsites.mockResolvedValue([
      { gitSettings: { settings: { repo: 'acme/kept' } }, legacySettings: null, gitWebhookSecret: { secret: 'kept-secret' } },
    ]);
    await eraseProject('project-a');
    expect(mocks.organizationUpdate).toHaveBeenCalledExactlyOnceWith({
      where: { id: 'org-after-move' },
      data: { metadata: JSON.stringify({ plan: 'pro', git: { repo: 'acme/kept' } }) },
    });
    expect(mocks.mirrorSecretUpsert).toHaveBeenCalledExactlyOnceWith({
      where: { organizationId: 'org-after-move' },
      create: { organizationId: 'org-after-move', secret: 'kept-secret' },
      update: { secret: 'kept-secret' },
    });
    expect(mocks.organizationUpdate).toHaveBeenCalledBefore(mocks.projectDelete);
    expect(mocks.mirrorSecretUpsert).toHaveBeenCalledBefore(mocks.projectDelete);
  });

  it.each([0, 2])('clears the mirror when %i websites remain', async (count) => {
    mocks.otherWebsites.mockResolvedValue(
      Array.from({ length: count }, () => ({ gitSettings: { settings: { repo: 'x/y' } }, legacySettings: null, gitWebhookSecret: null })),
    );
    await eraseProject('project-a');
    expect(mocks.organizationUpdate).toHaveBeenCalledExactlyOnceWith({
      where: { id: 'org-after-move' },
      data: { metadata: JSON.stringify({ plan: 'pro' }) },
    });
    expect(mocks.mirrorSecretDelete).toHaveBeenCalledExactlyOnceWith({ where: { organizationId: 'org-after-move' } });
  });

  it('retries when the website changed organization while waiting for the lock', async () => {
    mocks.queryRaw.mockResolvedValueOnce([{ id: 'org-before-move' }]).mockResolvedValueOnce([{ organizationId: 'org-after-move' }]);
    await expect(eraseProject('project-a')).resolves.toEqual({ organizationId: 'org-after-move', projectId: 'project-a' });
    expect(mocks.organizationUpdate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ where: { id: 'org-after-move' } }));
    expect(mocks.projectDelete).toHaveBeenCalledOnce();
  });

  it('gives up without deleting when the website keeps moving, and reports one that is already gone', async () => {
    mocks.queryRaw.mockResolvedValue([{ id: 'org-before-move', organizationId: 'org-after-move' }]);
    await expect(eraseProject('project-a')).rejects.toThrow('Project moved');
    mocks.queryRaw.mockResolvedValue([]);
    await expect(eraseProject('project-a')).rejects.toBeInstanceOf(TenantErasureProjectNotFoundError);
    expect(mocks.organizationUpdate).not.toHaveBeenCalled();
    expect(mocks.projectDelete).not.toHaveBeenCalled();
  });

  it('never deletes the relational scope when storage erasure cannot be queued', async () => {
    mocks.createJob.mockRejectedValueOnce(new Error('queue unavailable'));
    await expect(eraseProject('project-a')).rejects.toThrow('queue unavailable');
    expect(mocks.projectDelete).not.toHaveBeenCalled();
  });

  it('replaces only a failed storage erasure job when deletion is retried', async () => {
    mocks.getJob.mockResolvedValue({ isFailed: async () => true });
    await eraseProject('project-a');
    expect(mocks.getJob).toHaveBeenCalledExactlyOnceWith('erasure', 'erase-storage-project-a');
    expect(mocks.removeJob).toHaveBeenCalledExactlyOnceWith('erasure', 'erase-storage-project-a');
    expect(mocks.removeJob).toHaveBeenCalledBefore(mocks.createJob);
  });

  it('leaves a waiting, delayed, or active storage erasure job alone', async () => {
    mocks.getJob.mockResolvedValue({ isFailed: async () => false });
    await eraseProject('project-a');
    expect(mocks.removeJob).not.toHaveBeenCalled();
    expect(mocks.createJob).toHaveBeenCalledWith(
      'erasure',
      expect.objectContaining({ name: 'erase-project-storage' }),
      expect.objectContaining({ jobId: 'erase-storage-project-a' }),
    );
  });
});
