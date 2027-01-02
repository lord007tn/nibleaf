import { beforeEach, describe, expect, it, vi } from 'vitest';
import { retryGitOperation } from './conflicts';

const mocks = vi.hoisted(() => ({ createJob: vi.fn(), getJob: vi.fn(), query: vi.fn() }));
vi.mock('@nibleaf/bullmq', () => ({ createJob: mocks.createJob, getJob: mocks.getJob, QueueNames: { GIT: 'git' } }));
vi.mock('@/lib/access', () => ({ activeSiteRole: async () => 'member' }));
vi.mock('@nibleaf/database', () => ({
  prisma: { $transaction: (work: (tx: unknown) => Promise<unknown>) => work({ $queryRaw: mocks.query }) },
}));

describe('retryGitOperation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.query
      .mockResolvedValueOnce([{ id: 'connection' }])
      .mockResolvedValueOnce([{ id: 'sync' }])
      .mockResolvedValueOnce([{ version: '42' }]);
  });

  it.each(['missing', 'expired'])('adds a %s job for the saved round', async (state) => {
    mocks.getJob.mockResolvedValueOnce(state === 'missing' ? undefined : { getState: async () => 'unknown' });
    await retryGitOperation('site', 'actor', 'sync');
    expect(mocks.getJob).toHaveBeenCalledWith('git', 'sync-resolved-42');
    expect(mocks.createJob.mock.calls).toEqual([
      ['git', { name: 'process-git-operation', data: { operationId: 'sync' } }, { jobId: 'sync-resolved-42' }],
    ]);
  });

  it.each(['failed', 'waiting', 'active'])('only retries a retained job if it failed (%s)', async (state) => {
    const retry = vi.fn();
    mocks.getJob.mockResolvedValueOnce({ getState: async () => state, retry });
    await retryGitOperation('site', 'actor', 'sync');
    expect(mocks.getJob).toHaveBeenCalledWith('git', 'sync-resolved-42');
    expect(mocks.createJob).not.toHaveBeenCalled();
    expect(retry.mock.calls).toEqual(state === 'failed' ? [['failed', { resetAttemptsMade: true }]] : []);
  });
});
