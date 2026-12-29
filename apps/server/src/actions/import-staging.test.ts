import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ log: vi.fn(), deleteMany: vi.fn(), executeRaw: vi.fn() }));
vi.mock('@nibleaf/logger', () => ({ createLogger: () => ({ error: mocks.log, warn: mocks.log }) }));
vi.mock('@nibleaf/database', () => ({
  prisma: { branch: { deleteMany: mocks.deleteMany }, $executeRaw: mocks.executeRaw },
  Prisma: { join: (ids: unknown[]) => ids, ModelName: {} },
}));

import { discardImportStaging, settleImportStaging, startImportStaging } from './import-staging';
import { cleanUpImport } from './importers/import-failure';
import { startImportProgress } from './importers/types';

const lost = Object.assign(new Error('SECRET lost'), { code: 'P1001' });
beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
});

it('hands a failed deletion on, and logs nothing itself', async () => {
  mocks.deleteMany.mockRejectedValue(lost);
  await expect(discardImportStaging('project', 'staging')).rejects.toBe(lost);
  expect(mocks.log).not.toHaveBeenCalled();
});

it.each([
  [2, false],
  [1, true],
  [0, true],
])('is confirmed only when both of two versions are gone: %i deleted', async (count, mayHaveChanged) => {
  mocks.deleteMany.mockResolvedValue({ count });
  const progress = startImportProgress('pages');
  await cleanUpImport({ projectId: 'project', importer: 'mintlify', progress }, 2, () => discardImportStaging('project', 'staging', ['v2']));
  expect(progress.mayHaveChanged).toBe(mayHaveChanged);
});

it('logs a mark that could not be renewed, or confirmed, by step and without the message', async () => {
  mocks.executeRaw.mockRejectedValue(lost);
  await startImportStaging('project', 'staging');
  await expect(settleImportStaging('project', 'staging')).rejects.toMatchObject({ code: 'import:busy' });
  expect(mocks.log.mock.calls.map(([event]) => event)).toEqual([
    expect.objectContaining({ projectId: 'project', stage: 'renew', cause: expect.objectContaining({ code: 'P1001' }) }),
    expect.objectContaining({ projectId: 'project', stage: 'confirm', cause: expect.objectContaining({ code: 'P1001' }) }),
  ]);
  expect(JSON.stringify(mocks.log.mock.calls)).not.toContain('SECRET');
});
