import { STARTER_GETTING_STARTED_CONTENT, STARTER_GETTING_STARTED_ICON, STARTER_GETTING_STARTED_TITLE } from '@nibleaf/auth/starter-content';
import { INTERFACE_LOCALES } from '@nibleaf/i18n/locales';
import { newsite_starter_welcome_content } from '@nibleaf/i18n/messages/newsite_starter_welcome_content';
import { newsite_starter_welcome_title } from '@nibleaf/i18n/messages/newsite_starter_welcome_title';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = {
  id: string;
  parentId: string | null;
  slug: string;
  title: string;
  icon: string | null;
  description: string | null;
  hidden: boolean;
  config: unknown;
  translationKey: string | null;
  content: string;
  /** Something a person left on the page: a comment, a grant, a review, history. */
  attached?: boolean;
};
type Where = {
  id?: { in: string[] };
  parentId?: null | { in: string[] };
  slug?: string | { in: string[] };
  OR?: object[];
};

const mocks = vi.hoisted(() => ({
  rows: [] as Row[],
  branch: null as null | { forkedAt: Date; forkBaseline: unknown },
  /** Runs when the cleanup takes each lock, to simulate a writer that commits just before. */
  onLock: [] as Array<(sql: string) => void>,
  prisma: {
    branch: { findFirst: vi.fn() },
    page: { findMany: vi.fn(), deleteMany: vi.fn() },
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
    $transaction: vi.fn(),
  },
}));

vi.mock('@nibleaf/database', () => ({ prisma: mocks.prisma, Prisma: { join: (values: unknown[]) => values } }));
vi.mock('../branches', () => ({ getDefaultBranch: vi.fn() }));
vi.mock('../languages', () => ({ getDefaultLanguage: vi.fn() }));
vi.mock('../pages', () => ({ createPage: vi.fn() }));

import { isPristineStarterPage, removeImportPlaceholders } from './persistence';

const target = { projectId: 'project-1', branchId: 'branch-1', languageId: 'language-1' };
const starter = (fields: Partial<Row> = {}): Row => ({
  id: 'starter',
  parentId: null,
  slug: 'getting-started',
  title: STARTER_GETTING_STARTED_TITLE,
  icon: STARTER_GETTING_STARTED_ICON,
  description: null,
  hidden: false,
  config: null,
  translationKey: null,
  content: STARTER_GETTING_STARTED_CONTENT,
  ...fields,
});
const locks = () => mocks.prisma.$queryRaw.mock.calls.map(([sql]) => (sql as string[]).join('?'));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rows = [];
  mocks.branch = null;
  mocks.prisma.branch.findFirst.mockImplementation(async () => mocks.branch);
  mocks.onLock = [];
  mocks.prisma.page.findMany.mockImplementation(async ({ where }: { where: Where }) =>
    mocks.rows
      .filter((row) => {
        if (where.id && !where.id.in.includes(row.id)) return false;
        if (where.slug && (typeof where.slug === 'string' ? where.slug !== row.slug : !where.slug.in.includes(row.slug))) return false;
        if (where.OR && !row.attached) return false;
        if (where.parentId === null) return row.parentId === null;
        if (where.parentId) return where.parentId.in.includes(row.parentId ?? '');
        return true;
      })
      .map((row) => ({ ...row })),
  );
  mocks.prisma.page.deleteMany.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) => {
    const before = mocks.rows.length;
    mocks.rows = mocks.rows.filter((row) => !where.id.in.includes(row.id));
    return { count: before - mocks.rows.length };
  });
  mocks.prisma.$queryRaw.mockImplementation(async (sql: string[]) => {
    mocks.onLock.shift()?.(sql.join('?'));
    return [];
  });
  mocks.prisma.$transaction.mockImplementation(async (run: (tx: typeof mocks.prisma) => Promise<unknown>) => run(mocks.prisma));
});

describe('removeImportPlaceholders', () => {
  it.each(INTERFACE_LOCALES.filter(({ code }) => code !== 'en'))(
    'recognizes the $code introduction without matching a rename',
    ({ code: locale }) => {
      const title = newsite_starter_welcome_title(undefined, { locale });
      const welcome = starter({ slug: 'welcome', title, icon: null, content: newsite_starter_welcome_content(undefined, { locale }) });
      expect(isPristineStarterPage(welcome)).toBe(true);
      expect(isPristineStarterPage({ ...welcome, title: 'Our introduction' })).toBe(false);
    },
  );

  it('removes only the unedited Arabic welcome page', async () => {
    const welcome = starter({ slug: 'welcome', title: 'مرحباً', icon: null, content: newsite_starter_welcome_content(undefined, { locale: 'ar' }) });
    mocks.rows.push(welcome);
    await expect(removeImportPlaceholders(target)).resolves.toBe(1);
    const edited = { ...welcome, content: `${welcome.content}منتجنا` };
    mocks.rows.push(edited);
    await expect(removeImportPlaceholders(target)).resolves.toBe(0);
    expect(mocks.rows).toEqual([edited]);
  });

  it('removes a starter page that is still exactly as sign-up made it, ignoring whitespace', async () => {
    mocks.rows.push(starter({ content: STARTER_GETTING_STARTED_CONTENT.replace(/\n/g, '\n\n  ') }));

    await expect(removeImportPlaceholders(target)).resolves.toBe(1);
    expect(mocks.rows).toEqual([]);
    // Project lock first, then the candidate rows in ascending id order.
    expect(locks()[0]).toContain('FROM "project"');
    expect(locks()[0]).toContain('FOR NO KEY UPDATE');
    expect(locks()[1]).toContain('ORDER BY "id" FOR UPDATE');
    // Every lock wait is capped first.
    expect(String(mocks.prisma.$executeRaw.mock.calls[0]?.[0])).toContain("SET LOCAL lock_timeout = '10s'");
    expect(mocks.prisma.$queryRaw.mock.calls[1]?.[1]).toEqual(['starter']);
  });

  it('keeps a starter page whose intro stays but which has new writing', async () => {
    mocks.rows.push(starter({ content: `${STARTER_GETTING_STARTED_CONTENT}\n\nOur product syncs invoices.` }));

    await expect(removeImportPlaceholders(target)).resolves.toBe(0);
    expect(mocks.rows).toHaveLength(1);
    expect(mocks.prisma.page.deleteMany).not.toHaveBeenCalled();
  });

  it('keeps a starter page the writer renamed, even with its text untouched', async () => {
    mocks.rows.push(starter({ title: 'Introduction' }));

    await expect(removeImportPlaceholders(target)).resolves.toBe(0);
    expect(mocks.rows).toHaveLength(1);
  });

  it.each([
    ['icon', { icon: 'book' }],
    ['description', { description: 'What our product does.' }],
    ['hidden', { hidden: true }],
    ['settings', { config: { sidebarTitle: 'Start' } }],
    ['translation link', { translationKey: 'intro' }],
  ])('keeps a starter page whose %s changed, even with its text untouched', async (_field, fields) => {
    mocks.rows.push(starter(fields));

    await expect(removeImportPlaceholders(target)).resolves.toBe(0);
    expect(mocks.rows).toHaveLength(1);
  });

  // Which attachments count is proved on PostgreSQL (import-safety.postgres.test.ts).
  it('keeps an untouched starter page that has something on it', async () => {
    mocks.rows.push(starter({ attached: true }));

    await expect(removeImportPlaceholders(target)).resolves.toBe(0);
    expect(mocks.rows).toHaveLength(1);
    expect(mocks.prisma.page.deleteMany).not.toHaveBeenCalled();
  });

  it.each([
    ['keeps', true, 0],
    ['removes', false, 1],
  ])('%s the import branch copy of a starter page by what is on the original', async (_verb, attached, removed) => {
    mocks.rows.push(starter({ id: 'copy' }), starter({ id: 'original', slug: 'main-row', attached }));
    const entry = {
      copyId: 'copy',
      hash: '',
      copyHash: '',
      parentId: null,
      position: 0,
      updatedAt: new Date(0).toISOString(),
      title: '',
      path: '',
      languageId: 'language-1',
      kind: 'PAGE',
    };
    mocks.branch = { forkedAt: new Date(0), forkBaseline: { version: 2, provenance: 'three-way', pages: { original: entry } } };

    await expect(removeImportPlaceholders(target)).resolves.toBe(removed);
    expect(mocks.rows.map((row) => row.id)).toEqual(attached ? ['copy', 'original'] : ['original']);
  });

  it('keeps a Welcome page whose starter text was cleared', async () => {
    mocks.rows.push(starter({ slug: 'welcome', title: 'Welcome', icon: null, content: '' }));

    await expect(removeImportPlaceholders(target)).resolves.toBe(0);
    expect(mocks.rows).toHaveLength(1);
  });

  it('keeps an untouched starter page that has an authored child page', async () => {
    mocks.rows.push(starter());
    mocks.rows.push({ ...starter({ id: 'child', parentId: 'starter', slug: 'billing', title: 'Billing' }), content: 'Our billing guide.' });

    await expect(removeImportPlaceholders(target)).resolves.toBe(0);
    expect(mocks.rows.map((row) => row.id)).toEqual(['starter', 'child']);
  });

  it('keeps a starter page an autosave changed after the first read', async () => {
    mocks.rows.push(starter());
    // The autosave holds the page row; it commits just before the cleanup gets the lock.
    mocks.onLock.push(
      () => undefined,
      () => {
        (mocks.rows[0] as Row).content = `${STARTER_GETTING_STARTED_CONTENT}\n\nSaved by the writer.`;
      },
    );

    await expect(removeImportPlaceholders(target)).resolves.toBe(0);
    expect(mocks.rows[0]?.content).toContain('Saved by the writer.');
    expect(mocks.prisma.page.deleteMany).not.toHaveBeenCalled();
  });

  it('keeps a starter page that gained a child after the first read', async () => {
    mocks.rows.push(starter());
    mocks.onLock.push(() => {
      mocks.rows.push({ ...starter({ id: 'child', parentId: 'starter', slug: 'new', title: 'New' }), content: 'A new page.' });
    });

    await expect(removeImportPlaceholders(target)).resolves.toBe(0);
    expect(mocks.rows.map((row) => row.id)).toEqual(['starter', 'child']);
  });

  it.each([
    ['the transaction times out', { code: 'P2028' }],
    ['a lock wait hits lock_timeout', { code: 'P2010', meta: { code: '55P03' } }],
  ])('keeps the starter page when %s', async (_what, failure) => {
    mocks.rows.push(starter());
    mocks.prisma.$transaction.mockImplementationOnce(async () => {
      throw Object.assign(new Error('Cleanup gave up'), failure);
    });

    await expect(removeImportPlaceholders(target)).resolves.toBe(0);
    expect(mocks.rows).toHaveLength(1);
    expect(mocks.prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 30_000, maxWait: 10_000 });
  });

  it('recognises only the exact signature', () => {
    expect(isPristineStarterPage(starter())).toBe(true);
    expect(isPristineStarterPage(starter({ content: STARTER_GETTING_STARTED_CONTENT.replace('your product', 'Acme') }))).toBe(false);
    expect(isPristineStarterPage(starter({ slug: 'welcome', title: 'Welcome', icon: null, content: '' }))).toBe(false);
  });
});
