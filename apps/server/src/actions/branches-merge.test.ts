import { PAGE_REVISION_MAX_BYTES } from '@nibleaf/shared/page-history';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = {
  id: string;
  branchId: string;
  parentId: string | null;
  kind: string;
  title: string;
  slug: string;
  path: string;
  languageId: string;
  position: number;
  createdAt: Date;
  updatedAt: Date;
  icon: string | null;
  description: string | null;
  hidden: boolean;
  translationKey: string | null;
  contentHash: string;
  configHash: string;
  content: string;
  config: { seoTitle: string } | null;
  hash: string;
};

const state = vi.hoisted(() => ({
  rows: [] as Row[],
  branches: {} as Record<string, Record<string, unknown>>,
  sql: [] as string[],
}));
const db = vi.hoisted(() => ({
  branch: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
  page: { findMany: vi.fn(), findFirst: vi.fn(), createMany: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn(), count: vi.fn() },
  comment: { groupBy: vi.fn(), updateMany: vi.fn() },
  audienceGrant: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn(), delete: vi.fn() },
  pageRevisionState: { findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
  pageTrash: { updateMany: vi.fn() },
  pageRevision: { groupBy: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
  pageGitImportSource: { findMany: vi.fn(), createMany: vi.fn(), updateMany: vi.fn() },
  language: { findMany: vi.fn() },
  $queryRaw: vi.fn(),
  $executeRaw: vi.fn(),
  $transaction: vi.fn(),
}));
const recompute = vi.hoisted(() => vi.fn());
const warn = vi.hoisted(() => vi.fn());
vi.mock('@nibleaf/logger', () => ({ createLogger: () => ({ warn }) }));
vi.mock('@nibleaf/database', () => {
  type Fragment = { text: string };
  const sql = (strings: TemplateStringsArray, ...values: unknown[]): Fragment => ({
    text: strings.reduce((out, part, i) => out + part + (i < values.length ? ((values[i] as Fragment | undefined)?.text ?? '?') : ''), ''),
  });
  const join = (values: unknown[]): Fragment => ({ text: values.map(() => '?').join(', ') });
  return { prisma: db, Prisma: { sql, join, empty: { text: '' }, DbNull: 'DbNull' } };
});
vi.mock('./pages', () => ({ recomputeProjectPaths: recompute }));
// Checked against PostgreSQL in importers/import-staging.postgres.test.ts.
vi.mock('./import-staging', () => ({ settleImportStaging: async () => undefined, assertImportStaging: async () => undefined }));

import { createBranch, getMergePreview, mergeBranch, promoteImportReplacementBranch } from './branches';
import { createImportHistory, importHistoryWarnings } from './import-overwrite';

const FORK = new Date('2026-11-01T10:00:00.000Z');
const AFTER = new Date('2026-11-02T10:00:00.000Z');
/** Stand-in for the SQL hash: any field change changes it. */
const rehash = (r: Row) =>
  Object.assign(r, {
    hash: JSON.stringify([r.kind, r.title, r.slug, r.icon, r.description, r.contentHash, r.configHash, r.translationKey, r.hidden]),
  });
const row = (id: string, branchId: string, overrides: Partial<Row> = {}): Row =>
  rehash({
    id,
    branchId,
    parentId: null,
    kind: 'PAGE',
    title: id,
    slug: id,
    path: id,
    languageId: 'lang-en',
    position: 0,
    createdAt: FORK,
    updatedAt: FORK,
    icon: null,
    description: null,
    hidden: false,
    translationKey: null,
    contentHash: `text:${id}`,
    configHash: 'cfg',
    content: `Text of ${id}`,
    config: null,
    hash: '',
    ...overrides,
  });
const find = (id: string) => {
  const found = state.rows.find((r) => r.id === id);
  if (!found) throw new Error(`no row ${id}`);
  return found;
};
const edit = (id: string, change: Partial<Row>) => rehash(Object.assign(find(id), change));

beforeEach(() => {
  vi.resetAllMocks();
  state.sql = [];
  state.branches = { main: { id: 'main', projectId: 'project', isDefault: true, createdAt: FORK, forkedAt: null, forkBaseline: null } };
  db.branch.findMany.mockResolvedValue([{ id: 'main', isDefault: true, createdAt: FORK, forkedAt: null }]);
  db.branch.findFirst.mockImplementation(async ({ where }) => state.branches[where.id] ?? null);
  db.branch.create.mockImplementation(async ({ data }) => ({ id: 'v2', ...data }));
  db.page.findMany.mockImplementation(async ({ where }) => {
    if (where.revisions) return [];
    if (where.parentId) return state.rows.filter((r) => where.parentId.in.includes(r.parentId));
    if (where.id) return state.rows.filter((r) => where.id.in.includes(r.id));
    return state.rows.filter((r) => r.branchId === where.branchId);
  });
  db.page.findFirst.mockImplementation(async ({ where }) => state.rows.find((r) => r.id === where.id) ?? null);
  db.page.updateMany.mockResolvedValue({ count: 1 });
  db.page.deleteMany.mockImplementation(async ({ where }) => ({ count: where.id.in.length }));
  db.page.count.mockResolvedValue(0);
  db.comment.groupBy.mockResolvedValue([]);
  db.audienceGrant.findMany.mockResolvedValue([]);
  db.pageRevision.groupBy.mockResolvedValue([]);
  db.pageRevisionState.findMany.mockResolvedValue([]);
  db.pageGitImportSource.findMany.mockResolvedValue([]);
  db.language.findMany.mockResolvedValue([{ id: 'lang-en', code: 'en' }]);
  db.$queryRaw.mockImplementation(async (query: { text: string }) => {
    state.sql.push(query.text);
    if (query.text.includes('FROM "branch"')) return [{ id: 'v2' }];
    if (query.text.includes('"position"')) return state.rows.map((r) => ({ ...r }));
    if (query.text.includes('AS "hash"')) return state.rows.map((r) => ({ id: r.id, hash: r.hash, configHash: r.configHash }));
    return [];
  });
  db.$transaction.mockImplementation(async (fn) => fn(db));
});

/** Fork main (`billing`, `intro`) through createBranch, so the baseline comes
 *  from the real fork code. Returns main id → copy id. */
const forkMain = async (ids = ['billing', 'intro']) => {
  state.rows = ids.map((id) => row(id, 'main'));
  db.page.createMany.mockImplementationOnce(async ({ data }: { data: Row[] }) => {
    for (const c of data) state.rows.push(row(c.id, 'v2', { title: c.title, slug: c.slug, path: c.path, contentHash: `text:${c.title}` }));
  });
  await createBranch('project', { name: 'v2' });
  const created = db.branch.create.mock.calls[0]?.[0].data;
  const forkBaseline = db.branch.update.mock.calls[0]?.[0].data.forkBaseline as { pages: Record<string, { copyId: string }> };
  state.branches.v2 = { id: 'v2', projectId: 'project', isDefault: false, createdAt: FORK, ...created, forkBaseline };
  state.sql = [];
  return (mainId: string) => forkBaseline.pages[mainId]?.copyId as string;
};
/** The 409 a promote answers, or null when it went through. */
const attempt = (body?: Parameters<typeof mergeBranch>[2]) =>
  mergeBranch('project', 'v2', body).then(
    () => null,
    (error: { status?: number; code?: string; details?: { fingerprint?: string; reason?: string } }) => error,
  );

describe('createBranch', () => {
  it('takes the project lock first, then reads pages, hashes and per-field values in one statement', async () => {
    const copyOf = await forkMain();
    expect(db.$queryRaw.mock.calls[0]?.[0].text).toBe('SELECT 1 FROM "project" WHERE "id" = ? FOR NO KEY UPDATE');
    const read = db.$queryRaw.mock.calls[1]?.[0].text as string;
    expect(read).toMatch(/"content", "config".*md5\(coalesce\("content", ''\)\) AS "contentHash".*AS "hash"\s+FROM "page"/s);
    expect(db.$queryRaw.mock.invocationCallOrder[1]).toBeLessThan(db.page.createMany.mock.invocationCallOrder[0] ?? 0);
    expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 30_000 });
    expect(db.branch.update.mock.calls[0]?.[0].data.forkBaseline).toMatchObject({
      version: 2,
      pages: {
        billing: {
          copyId: copyOf('billing'),
          parentId: null,
          position: 0,
          fields: { slug: 'billing', title: 'billing', hidden: false, contentHash: 'text:billing', configHash: 'cfg' },
        },
      },
    });
  });
});

describe('mergeBranch', () => {
  it('locks project, version, both branches’ pages, then the rows it deletes, in that order', async () => {
    await forkMain();
    await mergeBranch('project', 'v2');
    expect(state.sql.filter((s) => /FOR (NO KEY )?UPDATE/.test(s)).map((s) => s.match(/FROM "(\w+)"/)?.[1])).toEqual([
      'project',
      'branch',
      'page',
      'page',
    ]);
    expect(state.sql[0]).toMatch(/FOR NO KEY UPDATE$/);
    expect(state.sql[1]).toMatch(/FROM "branch".*FOR UPDATE$/);
    expect(state.sql[2]).toMatch(/"branchId" IN \(\?, \?\)\s+ORDER BY "id" ASC FOR NO KEY UPDATE$/);
    expect(state.sql[3]).toMatch(/"id" IN \(\?, \?\) ORDER BY "id" ASC FOR UPDATE$/);
  });

  it('promotes an untouched main without confirmation: folds the copies, writes no page content', async () => {
    const copyOf = await forkMain();
    await mergeBranch('project', 'v2');
    expect(db.page.updateMany).not.toHaveBeenCalled();
    expect(db.page.deleteMany).toHaveBeenCalledWith({ where: { projectId: 'project', id: { in: [copyOf('billing'), copyOf('intro')].sort() } } });
    expect(db.branch.delete).toHaveBeenCalledWith({ where: { id: 'v2' }, select: { id: true } });
    expect(recompute).toHaveBeenCalledWith('project', db);
  });

  it('refuses until the confirmation matches the preview computed under the locks', async () => {
    const copyOf = await forkMain();
    edit('billing', { title: 'Billing (typo fixed)', updatedAt: AFTER });
    edit(copyOf('billing'), { contentHash: 'version text', updatedAt: AFTER });
    const first = await attempt();
    expect(first).toMatchObject({ status: 409, code: 'branch:main_changed' });
    expect(first?.details?.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    // Someone edits billing again between the dialog and the click: the old confirmation no longer fits.
    edit('billing', { contentHash: 'edited again', updatedAt: new Date(AFTER.getTime() + 1000) });
    const stale = await attempt({ confirmPreview: first?.details?.fingerprint });
    expect(stale).toMatchObject({ status: 409, code: 'branch:main_changed' });
    expect(stale?.details?.fingerprint).not.toBe(first?.details?.fingerprint);
    expect(db.page.deleteMany).not.toHaveBeenCalled();
    // The fresh preview's fingerprint goes through.
    await expect(attempt({ confirmPreview: stale?.details?.fingerprint })).resolves.toBeNull();
    expect(db.branch.delete).toHaveBeenCalled();
  });

  it('writes only the fields the version changed into the main row', async () => {
    const copyOf = await forkMain();
    edit('billing', { slug: 'plans', path: 'plans', updatedAt: AFTER });
    edit(copyOf('billing'), { title: 'Billing v2', updatedAt: AFTER });
    const { details } = (await attempt()) ?? {};
    await mergeBranch('project', 'v2', { confirmPreview: details?.fingerprint });
    expect(db.page.updateMany).toHaveBeenCalledWith({
      where: { id: 'billing', updatedAt: AFTER, projectId: 'project', branchId: 'main' },
      data: { title: 'Billing v2' },
    });
  });

  it('refuses a version without a baseline, like #334, with the same details', async () => {
    await forkMain();
    state.branches.v2 = { ...state.branches.v2, forkBaseline: null };
    db.page.count.mockResolvedValueOnce(3);
    await expect(attempt()).resolves.toMatchObject({
      status: 409,
      code: 'branch:baseline_missing',
      details: { since: (state.branches.v2 as { forkedAt: Date }).forkedAt.toISOString(), mainPagesEditedOrCreatedSince: 3 },
    });
    expect(db.page.deleteMany).not.toHaveBeenCalled();
  });

  it('refuses when a main page created after the read takes an address the version brings in', async () => {
    await forkMain();
    state.rows.push(row('v-new', 'v2', { slug: 'refunds', path: 'refunds' }));
    db.page.findMany.mockImplementation(async ({ where }) =>
      where.branchId === 'main'
        ? [
            ...state.rows.filter((r) => r.branchId === 'main'),
            { id: 'late', languageId: 'lang-en', path: 'refunds', slug: 'refunds', parentId: null },
          ]
        : [],
    );
    await expect(attempt()).resolves.toMatchObject({ status: 409, details: { reason: 'promote_raced' } });
    expect(db.page.deleteMany).not.toHaveBeenCalled();
  });

  it("re-scopes a moved page's Git import identity to main, unless main already holds that file (#349)", async () => {
    const copyOf = await forkMain();
    state.rows.push(row('v-new', 'v2', { slug: 'refunds', path: 'refunds' }), row('v-dup', 'v2', { slug: 'faq', path: 'faq' }));
    type Source = { pageId: string; branchId: string; languageId: string; path: string };
    const sources: Source[] = [
      { pageId: 'billing', branchId: 'main', languageId: 'lang-en', path: 'docs/billing.md' },
      { pageId: copyOf('billing'), branchId: 'v2', languageId: 'lang-en', path: 'docs/billing.md' },
      { pageId: 'v-new', branchId: 'v2', languageId: 'lang-en', path: 'docs/refunds.md' },
      // Imported in the version from a file main's billing page already holds.
      { pageId: 'v-dup', branchId: 'v2', languageId: 'lang-en', path: 'docs/billing.md' },
    ];
    db.pageGitImportSource.findMany.mockImplementation(
      async ({ where }: { where: { pageId?: { in: string[] }; branchId: string | { not: string }; OR?: { languageId: string; path: string }[] } }) =>
        sources.filter(
          (s) =>
            (!where.pageId || where.pageId.in.includes(s.pageId)) &&
            (typeof where.branchId === 'string' ? s.branchId === where.branchId : s.branchId !== where.branchId.not) &&
            (!where.OR || where.OR.some((o) => o.languageId === s.languageId && o.path === s.path)),
        ),
    );
    await mergeBranch('project', 'v2');
    expect(db.pageGitImportSource.updateMany).toHaveBeenCalledTimes(1);
    expect(db.pageGitImportSource.updateMany).toHaveBeenCalledWith({
      where: { projectId: 'project', pageId: { in: ['v-new'] } },
      data: { branchId: 'main' },
    });
    // After the copies are gone, so a main page the version deleted frees its file.
    expect(db.pageGitImportSource.updateMany.mock.invocationCallOrder[0]).toBeGreaterThan(db.page.deleteMany.mock.invocationCallOrder[0] ?? 0);
  });

  it('writes no import identity when no page moved onto main', async () => {
    await forkMain();
    await mergeBranch('project', 'v2');
    expect(db.pageGitImportSource.updateMany).not.toHaveBeenCalled();
  });

  it("moves a consumed copy's reader grants to the main page, dropping duplicates", async () => {
    const copyOf = await forkMain();
    db.audienceGrant.findMany.mockResolvedValueOnce([
      { id: 'g1', audienceId: 'partners', pageId: copyOf('billing') },
      { id: 'g2', audienceId: 'staff', pageId: copyOf('intro') },
    ]);
    db.audienceGrant.findUnique.mockImplementation(async ({ where }) =>
      where.audienceId_scopeKey.audienceId === 'staff' ? { id: 'existing' } : null,
    );
    await mergeBranch('project', 'v2');
    expect(db.audienceGrant.update).toHaveBeenCalledWith({ where: { id: 'g1' }, data: { pageId: 'billing', scopeKey: 'PAGE:billing' } });
    expect(db.audienceGrant.delete).toHaveBeenCalledWith({ where: { id: 'g2' } });
  });

  it('takes the save dates of a changed copy to its main page, keeping the later one and clearing the snapshot date', async () => {
    const copyOf = await forkMain();
    edit(copyOf('billing'), { title: 'Billing v2', updatedAt: AFTER });
    const later = new Date(AFTER.getTime() + 1000);
    db.pageRevisionState.findMany.mockResolvedValue([
      { pageId: copyOf('billing'), userId: 'sami', lastSavedAt: AFTER },
      { pageId: copyOf('billing'), userId: 'noor', lastSavedAt: AFTER },
    ]);
    db.pageRevisionState.findUnique.mockImplementation(async ({ where }) => (where.pageId_userId.userId === 'noor' ? { lastSavedAt: later } : null));
    await mergeBranch('project', 'v2');
    // Only the copy whose changes landed: the untouched one changed nothing on main.
    expect(db.pageRevisionState.findMany.mock.calls.map(([query]) => query.where)).toEqual([
      { projectId: 'project', pageId: { in: [copyOf('billing')] } },
    ]);
    expect(db.pageRevisionState.upsert.mock.calls.map(([query]) => query)).toEqual([
      {
        where: { pageId_userId: { pageId: 'billing', userId: 'sami' } },
        create: { projectId: 'project', pageId: 'billing', userId: 'sami', lastSavedAt: AFTER },
        update: { lastSavedAt: AFTER, lastSnapshotAt: null },
      },
      {
        where: { pageId_userId: { pageId: 'billing', userId: 'noor' } },
        create: { projectId: 'project', pageId: 'billing', userId: 'noor', lastSavedAt: later },
        update: { lastSavedAt: later, lastSnapshotAt: null },
      },
    ]);
    // Before the copies go, and their rows with them.
    expect(db.pageRevisionState.upsert.mock.invocationCallOrder[1]).toBeLessThan(db.page.deleteMany.mock.invocationCallOrder[0] ?? 0);
    expect(db.pageRevisionState.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { projectId: 'project', pageId: { in: ['billing'] } },
      data: { lastSnapshotAt: null },
    });
    expect(db.pageRevisionState.deleteMany).not.toHaveBeenCalled();
  });

  it('forgets the save dates of the pages an import wrote, changed or not, and of no other', async () => {
    const copyOf = await forkMain();
    edit(copyOf('billing'), { contentHash: 'imported text', updatedAt: AFTER });
    await promoteImportReplacementBranch('project', 'v2', undefined, undefined, true);
    expect(db.pageRevisionState.deleteMany.mock.calls).toEqual([[{ where: { projectId: 'project', pageId: { in: ['billing'] } } }]]);
    db.pageRevisionState.deleteMany.mockClear();
    await promoteImportReplacementBranch('project', 'v2', undefined, undefined, true, [copyOf('billing'), copyOf('intro')]);
    expect(db.pageRevisionState.deleteMany.mock.calls).toEqual([[{ where: { projectId: 'project', pageId: { in: ['billing', 'intro'] } } }]]);
    expect(db.pageRevisionState.upsert).not.toHaveBeenCalled();
    expect(db.pageRevisionState.updateMany).not.toHaveBeenCalled();
  });

  it('puts the main page in its history before promoting a version', async () => {
    const copyOf = await forkMain();
    edit(copyOf('billing'), { content: 'Version edit', contentHash: 'edited', updatedAt: AFTER });
    await mergeBranch('project', 'v2');
    expect(db.pageRevision.create).toHaveBeenCalledExactlyOnceWith({
      data: expect.objectContaining({ pageId: 'billing', content: 'Text of billing', reason: 'autosave' }),
    });
    expect(db.pageRevision.create).toHaveBeenCalledBefore(db.page.updateMany);
  });

  it('records the earlier visibility when the version changes visibility alone', async () => {
    const copyOf = await forkMain();
    edit(copyOf('billing'), { hidden: true, updatedAt: AFTER });
    await mergeBranch('project', 'v2');
    expect(db.page.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { hidden: true } }));
    expect(db.pageRevision.create).toHaveBeenCalledExactlyOnceWith({ data: expect.objectContaining({ pageId: 'billing', hidden: false }) });
  });

  it('records the earlier settings when only the page settings change', async () => {
    const copyOf = await forkMain();
    edit('billing', { config: { seoTitle: 'Original' } });
    edit(copyOf('billing'), { config: { seoTitle: 'New' }, configHash: 'new', updatedAt: AFTER });
    await mergeBranch('project', 'v2');
    expect(db.pageRevision.create).toHaveBeenCalledExactlyOnceWith({
      data: expect.objectContaining({ pageId: 'billing', config: { seoTitle: 'Original' } }),
    });
  });

  it('records the earlier icon but skips a slug-only change', async () => {
    const copyOf = await forkMain();
    edit(copyOf('billing'), { icon: 'book', updatedAt: AFTER });
    edit(copyOf('intro'), { slug: 'start', updatedAt: AFTER });
    await mergeBranch('project', 'v2');
    expect(db.pageRevision.create).toHaveBeenCalledExactlyOnceWith({ data: expect.objectContaining({ pageId: 'billing', icon: null }) });
  });

  it('does not warn about lost text when only the title of an oversized page changes', async () => {
    const copyOf = await forkMain();
    edit('billing', { content: 'x'.repeat(PAGE_REVISION_MAX_BYTES) });
    edit(copyOf('billing'), { title: 'New title', updatedAt: AFTER });
    expect(await mergeBranch('project', 'v2')).not.toHaveProperty('withoutHistory');
    expect(db.pageRevision.create).not.toHaveBeenCalled();
  });

  it('promotes even if the earlier text is too large for History and returns the affected address', async () => {
    const copyOf = await forkMain();
    edit('billing', { content: 'x'.repeat(PAGE_REVISION_MAX_BYTES) });
    edit(copyOf('billing'), { content: 'Version edit', contentHash: 'edited', updatedAt: AFTER });
    await expect(mergeBranch('project', 'v2')).resolves.toMatchObject({ id: 'main', withoutHistory: ['/billing'] });
    expect(db.pageRevision.create).not.toHaveBeenCalled();
    expect(db.page.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { content: 'Version edit' } }));
  });

  it('returns every missing address but logs at most 20 after promotion', async () => {
    const ids = Array.from({ length: 21 }, (_, i) => `page-${i}`);
    const copyOf = await forkMain(ids);
    const content = 'x'.repeat(PAGE_REVISION_MAX_BYTES);
    for (const id of ids) {
      edit(id, { content });
      edit(copyOf(id), { content: 'Version edit', contentHash: 'edited', updatedAt: AFTER });
    }
    const result = await mergeBranch('project', 'v2');
    expect(result).toMatchObject({ withoutHistory: expect.arrayContaining(ids.map((id) => `/${id}`)) });
    const addresses = 'withoutHistory' in result ? result.withoutHistory : [];
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pagesOverHistoryLimit: addresses.slice(0, 20) }), expect.any(String));
  });

  it('puts a page in its history before an import overwrites it', async () => {
    const copyOf = await forkMain();
    edit(copyOf('billing'), { content: 'Imported.', contentHash: 'imported', updatedAt: AFTER });
    const history = createImportHistory('importer');
    await promoteImportReplacementBranch('project', 'v2', undefined, undefined, true, [], history);
    expect(db.pageRevision.create).toHaveBeenCalledExactlyOnceWith({
      data: expect.objectContaining({ pageId: 'billing', userId: 'importer', content: 'Text of billing', reason: 'autosave' }),
    });
    expect(db.pageRevision.create).toHaveBeenCalledBefore(db.page.updateMany);
    expect(importHistoryWarnings(history)).toEqual([]);
  });

  it('names a page whose text is too large for the history, and still imports it', async () => {
    const copyOf = await forkMain();
    edit('billing', { content: 'x'.repeat(PAGE_REVISION_MAX_BYTES) });
    edit(copyOf('billing'), { content: 'Imported.', contentHash: 'imported', updatedAt: AFTER });
    const history = createImportHistory();
    await promoteImportReplacementBranch('project', 'v2', undefined, undefined, true, [], history);
    expect(db.pageRevision.create).not.toHaveBeenCalled();
    expect(db.page.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { content: 'Imported.' } }));
    expect(importHistoryWarnings(history)).toEqual([
      'The earlier text of this page was over the page history limit of 512 KB, so History does not have it: /billing.',
    ]);
  });

  it('refuses to copy a version body that would grow a main page past the size cap, and writes nothing', async () => {
    const copyOf = await forkMain();
    edit(copyOf('billing'), { content: 'x'.repeat(2 * 1024 * 1024 + 1), contentHash: 'huge', updatedAt: AFTER });
    await expect(attempt()).resolves.toMatchObject({
      status: 413,
      code: 'page:too_large',
      details: { bytes: 2 * 1024 * 1024 + 1, limit: 2 * 1024 * 1024, pages: [{ id: 'billing', path: 'billing', bytes: 2 * 1024 * 1024 + 1 }] },
    });
    expect(db.page.updateMany).not.toHaveBeenCalled();
    expect(db.branch.delete).not.toHaveBeenCalled();
  });

  it('promotes a version body that shrinks a main page already over the size cap', async () => {
    const copyOf = await forkMain();
    edit('billing', { content: 'x'.repeat(3 * 1024 * 1024) });
    edit(copyOf('billing'), { content: 'x'.repeat(2.5 * 1024 * 1024), contentHash: 'shrunk', updatedAt: AFTER });
    await expect(attempt()).resolves.toBeNull();
    expect(db.page.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: 'billing' }), data: { content: 'x'.repeat(2.5 * 1024 * 1024) } }),
    );
  });

  it('rolls back with a retryable conflict when a row changed after the locked read', async () => {
    const copyOf = await forkMain();
    edit(copyOf('billing'), { title: 'Edited', updatedAt: AFTER });
    db.page.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(attempt()).resolves.toMatchObject({ status: 409, code: 'database:conflict', details: { reason: 'promote_raced' } });
    expect(db.branch.delete).not.toHaveBeenCalled();
  });

  it('refuses to delete a version page it never read', async () => {
    await forkMain();
    db.page.count.mockImplementation(async ({ where }) => (where.branchId === 'v2' ? 1 : 0));
    await expect(attempt()).resolves.toMatchObject({ details: { reason: 'promote_raced' } });
    expect(db.branch.delete).not.toHaveBeenCalled();
  });

  it.each([
    ['a serialization failure', { code: 'P2034' }],
    ['a deadlock', { code: 'P2010', meta: { code: '40P01' } }],
  ])('turns %s into a retryable promote_raced', async (_label, failure) => {
    await forkMain();
    db.$transaction.mockRejectedValueOnce(failure);
    await expect(attempt()).resolves.toMatchObject({ status: 409, code: 'database:conflict', details: { reason: 'promote_raced' } });
  });

  it('answers not found when the version disappears before the lock', async () => {
    await forkMain();
    db.$queryRaw.mockImplementation(async () => []);
    await expect(attempt()).resolves.toMatchObject({ status: 404 });
  });
});

describe('getMergePreview', () => {
  it('is a plain read: no transaction, no locks', async () => {
    await forkMain();
    db.$transaction.mockClear();
    await expect(getMergePreview('project', 'v2')).resolves.toMatchObject({ changedOnMainSinceFork: [], baselineComplete: true });
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(state.sql.some((s) => s.includes('FOR NO KEY UPDATE'))).toBe(false);
  });
});
