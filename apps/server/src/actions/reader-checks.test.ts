import type { SiteSnapshot, SnapshotPage } from '@nibleaf/shared/site';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  projectFindUnique: vi.fn(),
  deploymentFindFirst: vi.fn(),
  deploymentFindUnique: vi.fn(),
  languageFindFirst: vi.fn(),
  pageFindMany: vi.fn(),
  checks: { findMany: vi.fn(), findFirst: vi.fn(), count: vi.fn(), create: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
  queryRaw: vi.fn(),
  currentSnapshot: vi.fn(),
  getContext: vi.fn(),
}));

vi.mock('@nibleaf/database', () => {
  const prisma = {
    project: { findUnique: mocks.projectFindUnique },
    deployment: { findFirst: mocks.deploymentFindFirst, findUnique: mocks.deploymentFindUnique },
    language: { findFirst: mocks.languageFindFirst },
    page: { findMany: mocks.pageFindMany },
    readerCheck: mocks.checks,
    $queryRaw: mocks.queryRaw,
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(prisma),
  };
  return {
    deliveryPlanSelect: {},
    loadDefaultDeliveryPlan: async () => ({ key: 'free', active: true, entitlements: [] }),
    Prisma: { sql: (parts: TemplateStringsArray, ...values: unknown[]) => ({ text: parts.join('?'), values }) },
    prisma,
  };
});
vi.mock('hono/context-storage', () => ({ getContext: mocks.getContext }));
vi.mock('@/env', () => ({ env: {} }));
vi.mock('@nibleaf/storage', () => ({ getObjectStream: vi.fn() }));
vi.mock('@/actions/importers/ghost-assets', () => ({ fetchPublicImage: vi.fn() }));
vi.mock('@/lib/ai-search/quota', () => ({ consumeAnswerQuota: vi.fn(), recordAnswerServed: vi.fn(async () => undefined) }));
vi.mock('@/lib/ai-search/runtime', () => ({
  answerPublishedSearch: vi.fn(),
  answerSearchAvailable: vi.fn(),
  publishedSearchAnswerHint: vi.fn(() => false),
  // Keyword search, as public search runs it without the optional services.
  runPublishedSearch: async (_scope: unknown, _query: string, _limit: number, keyword: () => Promise<unknown[]>) => ({
    hits: await keyword(),
    runtime: 'legacy',
  }),
}));
vi.mock('./analytics', () => ({ trackProjectEvent: vi.fn(), trackProjectEvents: vi.fn(async () => undefined) }));
vi.mock('./notifications', () => ({ createNotificationsForOrgMembers: vi.fn() }));
vi.mock('./reader-access', () => ({ resolveViewerAccess: vi.fn(async () => ({ kind: 'public', allowedPageIds: null })) }));
vi.mock('./deployments', () => ({ getCurrentSnapshot: mocks.currentSnapshot }));

import * as searchCache from '@/lib/search-cache';
import { trackProjectEvent, trackProjectEvents } from './analytics';
import { createReaderCheck, deleteReaderCheck, getReaderCheckResults, listReaderChecks, updateReaderCheck } from './reader-checks';
import { invalidatePublishedSiteConfig, searchSite } from './sites';

const page = (over: Partial<SnapshotPage> & Pick<SnapshotPage, 'id' | 'title' | 'content'>): SnapshotPage => ({
  parentId: null,
  versionId: 'version-1',
  updatedAt: '2026-12-01T00:00:00.000Z',
  languageCode: 'en',
  kind: 'PAGE',
  slug: over.id,
  path: over.id,
  position: 0,
  icon: null,
  description: null,
  config: null,
  translationKey: null,
  hidden: false,
  ...over,
});

const exportPage = page({
  id: 'migration',
  title: 'Migration',
  content:
    '# Migration\n\nMove between tools.\n\n## Import pages\n\nBring pages in.\n\n## Create a one-time archive\n\nGet a ZIP file.\n\n## Limits\n\nSizes.\n',
});
const arabicExportPage = page({
  id: 'migration-ar',
  languageCode: 'ar',
  title: 'الترحيل',
  content:
    '# الترحيل\n\nانتقل بين الأدوات.\n\n## استيراد الصفحات\n\nأضف الصفحات.\n\n## إنشاء أرشيف لمرة واحدة\n\nاحصل على ملف مضغوط.\n\n## الحدود\n\nالأحجام.\n',
});
const filler = page({
  id: 'backups',
  title: 'Backups',
  content: '# Backups\n\nDownload a copy of a backup, then keep the copy of your docs safe.\n',
});

const site = (pages: SnapshotPage[]): SiteSnapshot => ({
  project: {
    id: 'project-1',
    name: 'Docs',
    slug: 'docs',
    description: null,
    icon: null,
    config: {},
    languages: [
      { code: 'en', label: 'English', direction: 'LTR', isDefault: true, config: null },
      { code: 'ar', label: 'العربية', direction: 'RTL', isDefault: false, config: null },
    ],
    versions: [{ id: 'version-1', name: 'main', slug: 'main', isDefault: true }],
  },
  pages,
  generatedAt: '2026-12-01T00:00:00.000Z',
});

const livePages = [filler, exportPage, arabicExportPage];
const english = {
  id: 'en',
  question: 'how do I download a copy of my docs',
  languageCode: 'en',
  targets: [{ pageId: 'migration', sectionId: 'create-a-one-time-archive', sectionTitle: 'Create a one-time archive' }],
};
const arabic = {
  id: 'ar',
  question: 'تنزيل نسخة من المستندات',
  languageCode: 'ar',
  targets: [{ pageId: 'migration-ar', sectionId: 'إنشاء-أرشيف-لمرة-واحدة', sectionTitle: 'إنشاء أرشيف لمرة واحدة' }],
};
const renamedEnglish = { ...exportPage, content: exportPage.content.replace('Create a one-time archive', 'Download a copy of your docs') };
const renamedArabic = { ...arabicExportPage, content: arabicExportPage.content.replace('إنشاء أرشيف لمرة واحدة', 'تنزيل نسخة من المستندات') };

let deployments = 0;
let languagesEnabled: Record<string, boolean>;
let accessMode: string;
let takedownAt: Date | null;

const publish = (pages: SnapshotPage[] | null) => {
  deployments += 1;
  mocks.deploymentFindFirst.mockResolvedValue(pages ? { id: `deployment-${deployments}`, version: deployments } : null);
  mocks.deploymentFindUnique.mockResolvedValue(pages ? { snapshot: site(pages) } : null);
  invalidatePublishedSiteConfig('project-1');
};
const results = async () => {
  const run = await getReaderCheckResults('project-1');
  if (run.status !== 'ready') throw new Error(run.status);
  return run;
};

beforeEach(() => {
  vi.clearAllMocks();
  languagesEnabled = { en: true, ar: true };
  accessMode = 'PUBLIC';
  takedownAt = null;
  mocks.getContext.mockImplementation(() => {
    throw new Error('A check must not read the request');
  });
  mocks.projectFindUnique.mockImplementation(async ({ select }: { select: Record<string, unknown> }) =>
    'name' in select
      ? {
          name: 'Docs',
          description: null,
          icon: null,
          config: {},
          accessMode,
          takedownAt,
          domains: [],
          languages: Object.entries(languagesEnabled).map(([code, enabled]) => ({ code, enabled, config: null, projectTranslations: [] })),
          addons: [],
          organization: { usagePlan: null },
        }
      : { id: 'project-1', accessMode },
  );
  mocks.checks.findMany.mockResolvedValue([english, arabic]);
  publish(livePages);
  mocks.currentSnapshot.mockResolvedValue(site([filler, renamedEnglish, renamedArabic]));
});

describe('getReaderCheckResults', () => {
  it('shows what two renamed headings change, in English and Arabic', async () => {
    const run = await results();
    expect(run).toMatchObject({ hasLiveVersion: true, accessMode: 'PUBLIC' });
    expect(run.results).toEqual([
      expect.objectContaining({
        id: 'en',
        change: 'improved',
        problem: null,
        renamedSection: {
          pageId: 'migration',
          fromId: 'create-a-one-time-archive',
          id: 'download-a-copy-of-your-docs',
          title: 'Download a copy of your docs',
        },
        draft: expect.objectContaining({
          level: 3,
          lands: expect.objectContaining({ pageId: 'migration', section: expect.objectContaining({ id: 'download-a-copy-of-your-docs' }) }),
        }),
      }),
      expect.objectContaining({
        id: 'ar',
        change: 'improved',
        problem: null,
        renamedSection: expect.objectContaining({ pageId: 'migration-ar', title: 'تنزيل نسخة من المستندات' }),
        draft: expect.objectContaining({ level: 3, rank: 1 }),
      }),
    ]);
  });

  it('gives the same pages, order and sections as public search, for each version', async () => {
    mocks.checks.findMany.mockResolvedValue([
      english,
      arabic,
      { id: 'mixed', question: 'migration pages', languageCode: 'ar', targets: [{ pageId: 'migration' }] },
    ]);
    const { results: checked } = await results();
    mocks.getContext.mockReturnValue({ req: { raw: { headers: new Headers() } } });
    const firstPublic = async (question: string, target: string, language: string) => {
      const { hits } = await searchSite('project-1', question, undefined, undefined, undefined, {}, language);
      const index = hits.findIndex((hit) => hit.id === target);
      const opened = hits[index === -1 ? 0 : index];
      return { rank: index === -1 ? null : index + 1, pageId: opened?.id, section: opened?.section?.id ?? null };
    };
    const seen = (landing: (typeof checked)[number]['live']) => ({
      rank: landing?.rank,
      pageId: landing?.lands?.pageId,
      section: landing?.lands?.section?.id ?? null,
    });
    const questions = [
      [english.question, 'migration', 'en'],
      [arabic.question, 'migration-ar', 'ar'],
      ['migration pages', 'migration', 'ar'],
    ] as const;
    for (const [index, [question, target, language]] of questions.entries())
      expect(seen(checked[index]?.live ?? null)).toEqual(await firstPublic(question, target, language));
    // Publish the draft: public search now gives what the check promised.
    publish([filler, renamedEnglish, renamedArabic]);
    for (const [index, [question, target, language]] of questions.entries())
      expect(seen(checked[index]?.draft ?? null)).toEqual(await firstPublic(question, target, language));
  });

  it('leaves public search on the published text: no draft page, wording or section reaches a reader', async () => {
    mocks.currentSnapshot.mockResolvedValue(
      site([
        filler,
        { ...exportPage, content: '# Migration\n\n## Zanzibar launch\n\nThe zanzibar plan.\n\n## Create a one-time archive\n\nGet a ZIP file.\n' },
      ]),
    );
    mocks.checks.findMany.mockResolvedValue([
      { ...english, question: 'zanzibar launch' },
      { ...english, id: 'zip', question: 'one-time archive' },
    ]);
    expect((await results()).results[0]?.draft).toMatchObject({ rank: 1 });
    mocks.getContext.mockReturnValue({ req: { raw: { headers: new Headers() } } });
    expect((await searchSite('project-1', 'zanzibar launch')).hits).toEqual([]);
    const [hit] = (await searchSite('project-1', 'one-time archive')).hits;
    expect(hit).toMatchObject({ id: 'migration', section: { id: 'create-a-one-time-archive' } });
    expect(JSON.stringify(hit)).not.toMatch(/zanzibar/i);
  });

  it('records no reader analytics and reads no request', async () => {
    await results();
    expect(trackProjectEvent).not.toHaveBeenCalled();
    expect(trackProjectEvents).not.toHaveBeenCalled();
    expect(mocks.getContext).not.toHaveBeenCalled();
  });

  it('returns names and addresses, never page text', async () => {
    expect(JSON.stringify(await results())).not.toMatch(/ZIP file|Move between tools|snippet/);
  });

  it('checks only the draft before the first publish, and while the site is taken down', async () => {
    publish(null);
    expect(await results()).toMatchObject({
      hasLiveVersion: false,
      results: [
        { live: null, change: 'none' },
        { live: null, change: 'none' },
      ],
    });
    publish(livePages);
    takedownAt = new Date();
    invalidatePublishedSiteConfig('project-1');
    expect(await results()).toMatchObject({ hasLiveVersion: false });
  });

  it('says when a question’s language is turned off', async () => {
    const draft = site([filler, renamedEnglish, renamedArabic]);
    draft.project.languages = draft.project.languages.map((language) => ({ ...language, enabled: language.code !== 'ar' }));
    mocks.currentSnapshot.mockResolvedValue(draft);
    languagesEnabled = { en: true, ar: false };
    invalidatePublishedSiteConfig('project-1');
    expect((await results()).results.map((result) => result.problem)).toEqual([null, 'language-not-served']);
  });

  it('refuses to index a very large draft', async () => {
    const large = page({ id: 'large', title: 'Large', content: 'reservation guide '.repeat(400_000) });
    mocks.currentSnapshot.mockResolvedValue(site([...livePages, large]));
    expect(await getReaderCheckResults('project-1')).toEqual({ status: 'too-large' });
  });

  it('loads no version of the site without a saved question', async () => {
    mocks.checks.findMany.mockResolvedValue([]);
    expect(await results()).toMatchObject({ results: [] });
    expect(mocks.currentSnapshot).not.toHaveBeenCalled();
    expect(mocks.deploymentFindFirst).not.toHaveBeenCalled();
  });

  it('names who the results are for', async () => {
    accessMode = 'READERS';
    expect(await results()).toMatchObject({ accessMode: 'READERS' });
  });
});

describe('runs at the same time', () => {
  /** Draft reads that wait to be answered, in the order they were asked for. */
  const held: Array<{ projectId: string; release: () => void }> = [];
  const read = (count: number) => vi.waitFor(() => expect(held).toHaveLength(count));
  /** Long enough for anything not waiting its turn to have started. */
  const idle = () => new Promise((resolve) => setTimeout(resolve, 20));

  beforeEach(() => {
    held.length = 0;
    mocks.currentSnapshot.mockImplementation(
      (projectId: string) =>
        new Promise((resolve) => held.push({ projectId, release: () => resolve(site([filler, renamedEnglish, renamedArabic])) })),
    );
  });

  it('shares one run between requests for the same site, draft and questions', async () => {
    const first = getReaderCheckResults('project-1', 'draft-1');
    await read(1);
    // Asked for while the first is under way, as separate HTTP requests are.
    const others = Array.from({ length: 4 }, () => getReaderCheckResults('project-1', 'draft-1'));
    await idle();
    expect(mocks.currentSnapshot).toHaveBeenCalledOnce();
    held[0]?.release();
    const [one, ...rest] = await Promise.all([first, ...others]);
    expect(one).toMatchObject({ status: 'ready' });
    for (const other of rest) expect(other).toBe(one);
    expect(mocks.currentSnapshot).toHaveBeenCalledOnce();
    // Nothing is kept once it is done: the next request runs again.
    const next = getReaderCheckResults('project-1', 'draft-1');
    await read(2);
    held[1]?.release();
    await next;
  });

  it.each([
    ['the draft', () => undefined, 'draft-2'],
    ['a question', () => mocks.checks.findMany.mockResolvedValue([{ ...english, question: 'export my docs' }]), 'draft-1'],
    ['the live version', () => publish([filler, renamedEnglish, arabicExportPage]), 'draft-1'],
  ])('starts a new run when %s changed after the first began, once the first is done', async (_name, change, draft) => {
    const first = getReaderCheckResults('project-1', 'draft-1');
    await read(1);
    change();
    const second = getReaderCheckResults('project-1', draft);
    await idle();
    expect(held).toHaveLength(1);
    held[0]?.release();
    await first;
    await read(2);
    held[1]?.release();
    expect(await second).not.toBe(await first);
  });

  it('runs two sites one after the other, and goes on after a failure', async () => {
    const first = getReaderCheckResults('project-1', 'draft-1');
    await read(1);
    const second = getReaderCheckResults('project-2', 'draft-1');
    await idle();
    expect(held.map((entry) => entry.projectId)).toEqual(['project-1']);
    held[0]?.release();
    await first;
    await read(2);
    expect(held[1]?.projectId).toBe('project-2');
    mocks.currentSnapshot.mockRejectedValueOnce(new Error('offline'));
    const broken = expect(getReaderCheckResults('project-1', 'draft-2')).rejects.toThrow('offline');
    const last = getReaderCheckResults('project-1', 'draft-3');
    await idle();
    held[1]?.release();
    await second;
    await broken;
    await read(3);
    held[2]?.release();
    expect(await last).toMatchObject({ status: 'ready' });
  });

  it('limits the whole run even when every index finishes within ten seconds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const cached = searchCache.getCachedIndex;
    const build = searchCache.buildSearchIndex;
    const delay = async <T>(result: Promise<T>) => {
      await Promise.resolve();
      vi.setSystemTime(Date.now() + 8000);
      return result;
    };
    const live = vi.spyOn(searchCache, 'getCachedIndex').mockImplementation((...args) => delay(cached(...args)));
    const draft = vi.spyOn(searchCache, 'buildSearchIndex').mockImplementation((...args) => delay(build(...args)));
    try {
      mocks.currentSnapshot.mockResolvedValue(site([filler, renamedEnglish, renamedArabic]));
      await expect(getReaderCheckResults('project-1')).rejects.toMatchObject({ code: 'search:unavailable' });
      expect(live).toHaveBeenCalledTimes(2);
      expect(draft).toHaveBeenCalledTimes(2);
    } finally {
      live.mockRestore();
      draft.mockRestore();
      vi.useRealTimers();
    }
  });

  it('fails a stuck draft query and starts the next site', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const started = new Promise<void>((resolve) => {
        mocks.currentSnapshot.mockImplementationOnce(() => {
          resolve();
          return new Promise(() => undefined);
        });
      });
      const failed = vi.fn();
      void getReaderCheckResults('project-1', 'draft').catch(failed);
      await started;
      const next = getReaderCheckResults('project-2', 'draft');
      await new Promise<void>((resolve) => setImmediate(resolve));
      await vi.advanceTimersByTimeAsync(9999);
      expect(mocks.currentSnapshot).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      expect(failed).toHaveBeenCalledWith(expect.objectContaining({ code: 'search:unavailable', message: expect.stringContaining('timed out') }));
      expect(held[0]?.projectId).toBe('project-2');
      held[0]?.release();
      await expect(next).resolves.toMatchObject({ status: 'ready' });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('saving questions', () => {
  const body = { question: 'How do I export?', languageCode: 'en', targets: [{ pageId: 'migration' }] };
  const saved = { id: 'check-1', ...body };
  beforeEach(() => {
    mocks.languageFindFirst.mockResolvedValue({ id: 'language' });
    mocks.pageFindMany.mockResolvedValue([{ id: 'migration' }]);
    mocks.checks.count.mockResolvedValue(0);
    mocks.checks.create.mockResolvedValue(saved);
    mocks.checks.findFirst.mockResolvedValue(saved);
    mocks.checks.update.mockResolvedValue(saved);
    mocks.checks.deleteMany.mockResolvedValue({ count: 1 });
  });

  it('saves a question about a page of this site', async () => {
    expect(await createReaderCheck('project-1', body)).toEqual(saved);
    expect(mocks.pageFindMany).toHaveBeenCalledWith({
      where: { id: { in: ['migration'] }, projectId: 'project-1', kind: 'PAGE', branch: { isDefault: true } },
      select: { id: true },
    });
    expect(mocks.checks.create.mock.calls[0]?.[0].data).toMatchObject({ projectId: 'project-1' });
  });

  it('refuses a page of another site with the same answer as one that does not exist', async () => {
    mocks.pageFindMany.mockResolvedValue([]);
    await expect(createReaderCheck('project-1', body)).rejects.toMatchObject({ code: 'database:not_found', entityType: 'page' });
    expect(mocks.checks.create).not.toHaveBeenCalled();
  });

  it('refuses a language the site does not have', async () => {
    mocks.languageFindFirst.mockResolvedValue(null);
    await expect(createReaderCheck('project-1', body)).rejects.toMatchObject({ details: { reason: 'reader_check_language' } });
  });

  it('locks the site, then refuses the 51st question', async () => {
    mocks.checks.count.mockResolvedValue(50);
    await expect(createReaderCheck('project-1', body)).rejects.toMatchObject({
      code: 'database:conflict',
      details: { reason: 'reader_check_limit', limit: 50 },
    });
    expect(mocks.queryRaw.mock.invocationCallOrder[0]).toBeLessThan(mocks.checks.count.mock.invocationCallOrder[0] ?? 0);
    expect(mocks.checks.create).not.toHaveBeenCalled();
  });

  it('names a question that is already saved', async () => {
    const taken = Object.assign(new Error('unique'), { code: 'P2002' });
    mocks.checks.create.mockRejectedValue(taken);
    mocks.checks.update.mockRejectedValue(taken);
    const duplicate = { code: 'database:conflict', details: { reason: 'reader_check_duplicate' } };
    await expect(createReaderCheck('project-1', body)).rejects.toMatchObject(duplicate);
    await expect(updateReaderCheck('project-1', 'check-1', { question: 'Other' })).rejects.toMatchObject(duplicate);
  });

  it('still changes the wording when the saved page is in the trash', async () => {
    mocks.pageFindMany.mockResolvedValue([]);
    await updateReaderCheck('project-1', 'check-1', { question: 'New', targets: body.targets });
    expect(mocks.pageFindMany).not.toHaveBeenCalled();
    await expect(updateReaderCheck('project-1', 'check-1', { targets: [...body.targets, { pageId: 'foreign' }] })).rejects.toMatchObject({
      entityType: 'page',
    });
  });

  it('reads, changes and deletes a question only within its own site', async () => {
    await updateReaderCheck('project-1', 'check-1', { question: 'New' });
    await deleteReaderCheck('project-1', 'check-1');
    for (const call of [mocks.checks.findFirst, mocks.checks.update, mocks.checks.deleteMany]) {
      expect(call.mock.calls[0]?.[0].where).toEqual({ id: 'check-1', projectId: 'project-1' });
    }
    mocks.checks.findFirst.mockResolvedValue(null);
    mocks.checks.deleteMany.mockResolvedValue({ count: 0 });
    await expect(updateReaderCheck('project-2', 'check-1', { question: 'New' })).rejects.toMatchObject({ code: 'database:not_found' });
    await expect(deleteReaderCheck('project-2', 'check-1')).rejects.toMatchObject({ code: 'database:not_found' });
  });

  it('answers not found when the question is deleted while it is being changed', async () => {
    mocks.checks.update.mockRejectedValue(Object.assign(new Error('gone'), { code: 'P2025' }));
    await expect(updateReaderCheck('project-1', 'check-1', { question: 'New' })).rejects.toMatchObject({ code: 'database:not_found' });
  });

  it('lists a row whose saved answers it cannot read as a question without answers', async () => {
    mocks.checks.findMany.mockResolvedValue([{ ...saved, targets: { from: 'a newer release' } }]);
    expect(await listReaderChecks('project-1')).toEqual([{ ...saved, targets: [] }]);
  });
});
