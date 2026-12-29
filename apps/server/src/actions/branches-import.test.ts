import { beforeEach, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  branch: { findMany: vi.fn(), findFirst: vi.fn(), delete: vi.fn(), updateMany: vi.fn() },
  page: { findMany: vi.fn(), deleteMany: vi.fn(), updateMany: vi.fn() },
  comment: { findMany: vi.fn() },
  audienceGrant: { findMany: vi.fn() },
  pageTranslationReview: { findMany: vi.fn() },
  project: { findUniqueOrThrow: vi.fn(), update: vi.fn() },
  $queryRaw: vi.fn(),
  $executeRaw: vi.fn(),
  $transaction: vi.fn(),
}));
vi.mock('@nibleaf/database', () => ({
  prisma: db,
  Prisma: { DbNull: 'DbNull', sql: (strings: TemplateStringsArray) => ({ text: strings.join('?') }) },
}));
// Checked against PostgreSQL in importers/import-staging.postgres.test.ts.
vi.mock('./import-staging', () => ({ settleImportStaging: async () => undefined, assertImportStaging: async () => undefined }));

import { captureImportDraft, mergeBranch, promoteImportReplacementBranch } from './branches';
import { isSameDraft } from './import-draft';

beforeEach(() => {
  vi.resetAllMocks();
  db.branch.findMany.mockResolvedValue([{ id: 'main', isDefault: true }]);
  db.branch.findFirst.mockResolvedValue({ id: 'import', isDefault: false });
  db.page.findMany.mockResolvedValue([{ id: 'page', content: 'Original' }]);
  db.project.findUniqueOrThrow.mockResolvedValue({ config: {} });
  for (const model of [db.comment, db.audienceGrant, db.pageTranslationReview]) model.findMany.mockResolvedValue([]);
  db.$transaction.mockImplementation(async (fn) => fn(db));
});
it.each(['edit', 'insert', 'delete', 'config'])('preserves concurrent %s and returns a conflict', async (change) => {
  const snapshot = await captureImportDraft('project');
  if (change === 'edit') db.page.findMany.mockResolvedValue([{ id: 'page', content: 'Edited' }]);
  if (change === 'insert') db.page.findMany.mockResolvedValue([{ id: 'page', content: 'Original' }, { id: 'new' }]);
  if (change === 'delete') db.page.findMany.mockResolvedValue([]);
  if (change === 'config') db.project.findUniqueOrThrow.mockResolvedValue({ config: { title: 'Changed' } });
  await expect(promoteImportReplacementBranch('project', 'import', undefined, snapshot)).rejects.toMatchObject({ status: 409 });
  expect(db.page.deleteMany).not.toHaveBeenCalled();
  expect(db.page.updateMany).not.toHaveBeenCalled();
});
it.each([
  ['comment', { id: 'new' }],
  ['audienceGrant', { pageId: 'page', audienceId: 'partners' }],
  ['pageTranslationReview', { pageId: 'page', reviewedAt: new Date(0) }],
] as const)('counts a new %s as a changed draft only for an import that replaces it', async (model, added) => {
  const snapshot = await captureImportDraft('project');
  db[model].findMany.mockResolvedValue([added]);
  const now = await captureImportDraft('project');
  // The import body accepts exactly this form.
  expect(now).toMatch(/^[0-9a-f]{64}$/);
  expect(isSameDraft(snapshot, now, true)).toBe(false);
  expect(isSameDraft(snapshot, now, false)).toBe(true);
  await expect(promoteImportReplacementBranch('project', 'import', undefined, snapshot)).rejects.toMatchObject({ status: 409 });
  expect(db.page.deleteMany).not.toHaveBeenCalled();
});
it('promotes an unchanged snapshot in a serializable transaction', async () => {
  const snapshot = await captureImportDraft('project');
  await promoteImportReplacementBranch('project', 'import', undefined, snapshot);
  expect(db.page.deleteMany).toHaveBeenCalledOnce();
  // Replacing main's pages is structural: the project lock comes first.
  expect(db.$queryRaw.mock.calls[0]?.[0].text).toBe('SELECT 1 FROM "project" WHERE "id" = ? FOR NO KEY UPDATE');
  expect(db.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(db.page.deleteMany.mock.invocationCallOrder[0] ?? 0);
  expect(db.$transaction).toHaveBeenLastCalledWith(expect.any(Function), { isolationLevel: 'Serializable', timeout: 30_000 });
});

it('forgets every other version’s fork point after replacing main, in the same transaction', async () => {
  await promoteImportReplacementBranch('project', 'import');
  expect(db.branch.updateMany).toHaveBeenCalledWith({
    where: { projectId: 'project', isDefault: false, id: { not: 'import' } },
    data: { forkedAt: null, forkBaseline: 'DbNull' },
  });
  expect(db.branch.updateMany.mock.invocationCallOrder[0]).toBeGreaterThan(
    db.page.updateMany.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
  );
  expect(db.branch.updateMany.mock.invocationCallOrder[0]).toBeLessThan(db.branch.delete.mock.invocationCallOrder[0] ?? 0);
});

it('returns a conflict when promotion encounters a serialization failure', async () => {
  const snapshot = await captureImportDraft('project');
  db.$transaction.mockRejectedValueOnce({ code: 'P2034' });
  await expect(promoteImportReplacementBranch('project', 'import', undefined, snapshot)).rejects.toMatchObject({ status: 409 });
});

it.each([
  ['a failed raw query', { code: 'P2010', meta: { code: '40001' } }],
  ['the driver adapter', { code: 'P2010', meta: { driverAdapterError: { cause: { originalCode: '40001' } } } }],
])('answers 409 on both import paths when %s reports a serialization failure', async (_source, failure) => {
  for (const preserveExisting of [false, true]) {
    db.$transaction.mockRejectedValueOnce(failure);
    await expect(promoteImportReplacementBranch('project', 'import', undefined, 'draft', preserveExisting)).rejects.toMatchObject({ status: 409 });
  }
});

it('uses metadata without loading page content for fingerprints', async () => {
  await captureImportDraft('project');
  const args = db.page.findMany.mock.calls[0]?.[0];
  expect(args.select.updatedAt).toBe(true);
  expect(args.select.content).toBeUndefined();
});
it('maps transaction expiration on snapshot and promotion', async () => {
  db.$transaction.mockRejectedValueOnce({ code: 'P2028' });
  await expect(captureImportDraft('project')).rejects.toMatchObject({ status: 503, code: 'import:busy' });
  db.$transaction.mockRejectedValueOnce({ code: 'P2028' });
  await expect(promoteImportReplacementBranch('project', 'import')).rejects.toMatchObject({ status: 503 });
});

// GitBook, Mintlify and Ghost all promote an ordinary re-import this way.
it('answers busy when a preserving import runs out of time, and leaves a version promote as it was', async () => {
  const expired = { code: 'P2028' };
  db.$transaction.mockRejectedValueOnce(expired);
  await expect(promoteImportReplacementBranch('project', 'import', undefined, 'draft', true)).rejects.toMatchObject({
    status: 503,
    code: 'import:busy',
  });
  db.$transaction.mockRejectedValueOnce(expired);
  await expect(mergeBranch('project', 'version')).rejects.toBe(expired);
});
