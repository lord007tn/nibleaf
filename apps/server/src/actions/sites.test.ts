import type { SiteSnapshot, SnapshotPage } from '@nibleaf/shared/site';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  starter: vi.fn(),
  auto: vi.fn(),
  projectFindUnique: vi.fn(),
  deploymentFindFirst: vi.fn(),
  deploymentFindUnique: vi.fn(),
  searchDocs: vi.fn(),
  runPublishedSearch: vi.fn(),
  getCachedIndex: vi.fn(),
}));

vi.mock('@nibleaf/database', () => ({
  // The canonical free plan as seeded in production: no entitlement rows.
  deliveryPlanSelect: {},
  loadDefaultDeliveryPlan: async () => ({ key: 'free', active: true, entitlements: [] }),
  prisma: {
    project: { findUnique: mocks.projectFindUnique, findFirst: mocks.starter },
    platformEvent: { findFirst: mocks.auto },
    deployment: { findFirst: mocks.deploymentFindFirst, findUnique: mocks.deploymentFindUnique },
  },
}));
vi.mock('@nibleaf/search', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@nibleaf/search')>()),
  searchDocs: mocks.searchDocs,
}));
vi.mock('hono/context-storage', () => ({ getContext: () => ({ req: { raw: { headers: new Headers() } } }) }));
vi.mock('@/env', () => ({ env: { APP_URL: 'https://app.example.test' } }));
vi.mock('@nibleaf/storage', () => ({ getObjectStream: vi.fn() }));
vi.mock('@/actions/importers/ghost-assets', () => ({ fetchPublicImage: vi.fn() }));
vi.mock('@/lib/ai-search/quota', () => ({ consumeAnswerQuota: vi.fn(), recordAnswerServed: vi.fn(async () => undefined) }));
vi.mock('@/lib/ai-search/runtime', () => ({
  answerPublishedSearch: vi.fn(),
  answerSearchAvailable: vi.fn(),
  publishedSearchAnswerHint: vi.fn(() => false),
  runPublishedSearch: mocks.runPublishedSearch,
}));
vi.mock('@/lib/search-cache', () => ({ getCachedIndex: mocks.getCachedIndex }));
vi.mock('./analytics', () => ({ trackProjectEvent: vi.fn(), trackProjectEvents: vi.fn(async () => undefined) }));
vi.mock('./notifications', () => ({ createNotificationsForOrgMembers: vi.fn() }));
vi.mock('./reader-access', () => ({ resolveViewerAccess: vi.fn(async () => ({ kind: 'public', allowedPageIds: null })) }));

import { llmsFullTxtCache, llmsTxtCache, siteOgImages } from '@/lib/published-response-cache';
import og from '@/modules/public/sites/og';
import { trackProjectEvents } from './analytics';
import { resolveViewerAccess } from './reader-access';
import {
  getSite,
  getSiteLlmsFullTxt,
  getSiteLlmsTxt,
  getSiteOgData,
  getSitePage,
  getSitePageMarkdown,
  getSiteRobots,
  getSiteSitemap,
  invalidatePublishedSiteConfig,
  searchSite,
} from './sites';

const page = (over: Partial<SnapshotPage> & Pick<SnapshotPage, 'id' | 'path' | 'position'>): SnapshotPage => ({
  parentId: null,
  versionId: 'version-1',
  updatedAt: '2026-08-01T00:00:00.000Z',
  languageCode: 'en',
  kind: 'PAGE',
  title: over.path,
  slug: over.path,
  icon: null,
  description: null,
  content: '',
  config: null,
  translationKey: null,
  hidden: false,
  ...over,
});

const body =
  'Get started with the Acme API in about ten minutes. This guide walks you through creating an API key, making your first request, and paginating through results.';

const snapshot: SiteSnapshot = {
  project: {
    id: 'project-1',
    name: 'Docs',
    slug: 'docs',
    description: null,
    icon: null,
    config: {},
    languages: [{ code: 'en', label: 'English', direction: 'LTR', isDefault: true, config: null }],
    versions: [{ id: 'version-1', name: 'main', slug: 'main', isDefault: true }],
  },
  pages: [
    page({ id: 'page-lede', path: 'authentication', position: 0, title: 'Authentication', description: '  How tokens work.  ', content: body }),
    page({ id: 'page-no-lede', path: 'getting-started', position: 1, title: 'Getting started', content: `# Getting started\n\n${body}` }),
  ],
  generatedAt: '2026-08-01T00:00:00.000Z',
};

describe('getSitePage lede vs excerpt', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invalidatePublishedSiteConfig('project-1');
    vi.mocked(resolveViewerAccess).mockReset().mockResolvedValue({ kind: 'public', allowedPageIds: null });
    mocks.projectFindUnique.mockImplementation(async ({ select }: { select: Record<string, unknown> }) =>
      'name' in select
        ? {
            name: 'Docs',
            description: null,
            icon: null,
            config: {},
            accessMode: 'PUBLIC',
            takedownAt: null,
            domains: [],
            languages: [{ code: 'en', enabled: true, config: null, projectTranslations: [] }],
            addons: [],
            organization: { usagePlan: null },
          }
        : { id: 'project-1', accessMode: 'PUBLIC' },
    );
    mocks.deploymentFindFirst.mockResolvedValue({ id: `deployment-${Math.random()}`, version: 1 });
    mocks.deploymentFindUnique.mockResolvedValue({ snapshot });
  });

  const firstPublish = { id: 'initial', version: 1, pagesCount: 2, commitMessage: 'Publish starter site', createdAt: new Date('2026-08-02') };

  it('never falls back to public access when the current setting cannot be read', async () => {
    await getSite('project-1');
    const lookup = mocks.projectFindUnique.getMockImplementation();
    mocks.projectFindUnique.mockImplementation(async (query) => {
      if (query.select.accessMode) throw new Error('visibility unavailable');
      return lookup?.(query);
    });
    await expect(getSite('project-1')).rejects.toThrow('visibility unavailable');
    expect(resolveViewerAccess).toHaveBeenCalledTimes(1);
  });

  it('uses the plain site not-found response for an unknown id', async () => {
    mocks.projectFindUnique.mockResolvedValueOnce(null);
    await expect(getSite('unknown')).rejects.toHaveProperty('details', { identifier: 'unknown' });
  });

  it('evicts public documents and cards only for the site whose mode changed', async () => {
    const app = new Hono().route('/sites', og);
    await getSiteLlmsTxt('project-1');
    await getSiteLlmsFullTxt('project-1');
    expect((await app.request('/sites/project-1/og/authentication.png')).status).toBe(200);
    const hasResponse = (cache: { keys(): Iterable<string> }) => [...cache.keys()].some((key) => key.startsWith('project-1:'));
    const caches = [llmsTxtCache, llmsFullTxtCache, siteOgImages];
    expect(caches.every(hasResponse)).toBe(true);
    llmsTxtCache.set('project-10:other', 'other docs');
    onTestFinished(() => {
      llmsTxtCache.delete('project-10:other');
    });

    const lookup = mocks.projectFindUnique.getMockImplementation();
    mocks.projectFindUnique.mockImplementation(async (query) => ({ ...(await lookup?.(query)), accessMode: 'WORKSPACE' }));
    vi.mocked(resolveViewerAccess).mockResolvedValue(null);
    await expect(getSite('project-1')).rejects.toMatchObject({ status: 404 });
    expect(caches.some(hasResponse)).toBe(false);
    expect(llmsTxtCache.get('project-10:other')).toBe('other docs');
  });

  it.each([{ version: 2 }, { commitMessage: null }, { commitMessage: 'Release' }])('keeps customer publishes discoverable %j', async (change) => {
    mocks.deploymentFindFirst.mockResolvedValue({ ...firstPublish, ...change });
    expect((await getSiteSitemap('project-1')).body).toContain('authentication');
    expect(mocks.starter).not.toHaveBeenCalled();
  });

  it('does not trust a customer-supplied starter commit message', async () => {
    mocks.deploymentFindFirst.mockResolvedValue(firstPublish);
    mocks.auto.mockResolvedValue(null);
    mocks.starter.mockResolvedValue({ _count: { pages: 2 } });
    expect((await getSiteRobots('project-1')).body).toContain('Allow: /');
  });

  it('advertises a normal sitemap but respects an owner disabling indexing, even on an automatic publish', async () => {
    expect((await getSiteRobots('project-1')).body).toContain('Sitemap:');
    invalidatePublishedSiteConfig('project-1');
    const find = mocks.projectFindUnique.getMockImplementation();
    mocks.projectFindUnique.mockImplementation(async (args) => ({ ...(await find?.(args)), config: { seo: { allowIndex: false } } }));
    mocks.deploymentFindFirst.mockResolvedValue(firstPublish);
    mocks.auto.mockResolvedValue({ id: 'auto' });
    mocks.starter.mockResolvedValue({ _count: { pages: 2 } });
    expect((await getSiteRobots('project-1')).body).toBe('User-agent: *\nDisallow: /\n');
  });

  it('keeps the auto-publish public but out of discovery until a draft changes on the same deployment', async () => {
    mocks.deploymentFindFirst.mockResolvedValue(firstPublish);
    mocks.auto.mockResolvedValue({ id: 'auto' });
    mocks.starter.mockResolvedValue({ _count: { pages: 2 } });
    expect((await getSite('project-1')).project.config).toMatchObject({ visibility: 'public', seo: { allowIndex: false } });
    expect((await getSiteRobots('project-1')).body).toBe('User-agent: *\nAllow: /\n');
    expect((await getSiteSitemap('project-1')).body).not.toContain('<loc>');
    expect((await getSiteLlmsTxt('project-1')).body).toBe('');
    expect((await getSiteLlmsFullTxt('project-1')).body).toBe('');
    await expect(getSitePageMarkdown('project-1', 'authentication')).rejects.toMatchObject({ status: 404 });
    expect(mocks.starter).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'project-1',
          deployments: { every: { id: 'initial' } },
          domains: { none: { verified: true } },
          pages: { none: { updatedAt: { gt: firstPublish.createdAt } } },
        }),
      }),
    );
    expect(mocks.auto).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'publish-ready:initial',
          projectId: 'project-1',
          type: 'publish_ready',
          metadata: { path: ['auto'], equals: true },
        },
      }),
    );
    mocks.starter.mockResolvedValue(null);
    expect((await getSiteSitemap('project-1')).body).toContain('authentication');
    expect((await getSitePageMarkdown('project-1', 'authentication')).body).toContain(body);
  });

  it('lists every language and version in one sitemap with canonical path prefixes', async () => {
    const languages = [...snapshot.project.languages, { code: 'ar', label: 'Arabic', direction: 'RTL' as const, isDefault: false, config: null }];
    mocks.deploymentFindUnique.mockResolvedValue({
      snapshot: {
        ...snapshot,
        project: {
          ...snapshot.project,
          languages,
          versions: [...snapshot.project.versions, { id: 'version-2', name: 'v2', slug: 'v2', isDefault: false }],
        },
        pages: [
          ...snapshot.pages,
          page({ id: 'arabic', path: 'guide', position: 2, languageCode: 'ar' }),
          page({ id: 'arabic-v2', path: 'guide', position: 2, languageCode: 'ar', versionId: 'version-2' }),
        ],
      },
    });
    const sitemap = await getSiteSitemap('project-1');
    expect(sitemap.body).toContain('/sites/project-1/authentication</loc>');
    expect(sitemap.body).toContain('/sites/project-1/ar/guide</loc>');
    expect(sitemap.body).toContain('/sites/project-1/ar/v2/guide</loc>');
    expect(sitemap.body).not.toContain('?lang=');
  });

  it('uses one collision policy in the shell, pages and sitemap without republishing', async () => {
    const languages = [...snapshot.project.languages, { code: 'ar', label: 'Arabic', direction: 'RTL' as const, isDefault: false, config: null }];
    mocks.deploymentFindUnique.mockResolvedValue({
      snapshot: {
        ...snapshot,
        project: { ...snapshot.project, languages },
        pages: [
          ...snapshot.pages,
          page({ id: 'default-collision', path: 'ar/guide', position: 2 }),
          page({ id: 'arabic-collision', path: 'ar/guide', languageCode: 'ar', position: 2 }),
        ],
      },
    });
    const shell = await getSite('project-1');
    expect(shell.languages.find((item) => item.code === 'ar')?.pathPrefix).toBe('~lang/ar');
    const content = await getSitePage('project-1', 'ar/guide', 'ar');
    expect(content.languages.find((item) => item.code === 'ar')?.pathPrefix).toBe('~lang/ar');
    const sitemap = await getSiteSitemap('project-1');
    expect(sitemap.body).toContain('/sites/project-1/ar/guide</loc>');
    expect(sitemap.body).toContain('/sites/project-1/~lang/ar/ar/guide</loc>');
  });

  it('serves a real 1200×630 public PNG, revalidates it and changes ETag with the published title', async () => {
    const app = new Hono().route('/sites', og);
    const response = await app.request('/sites/project-1/og/authentication.png');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(response.headers.get('cache-control')).toBe('public, no-cache, must-revalidate');
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([1200, 630]);
    const etag = response.headers.get('etag') ?? '';
    const unchanged = await app.request('/sites/project-1/og/authentication.png', { headers: { 'if-none-match': etag } });
    expect(unchanged.status).toBe(304);
    expect(await unchanged.text()).toBe('');
    mocks.deploymentFindFirst.mockResolvedValue({ id: 'deployment-new-title', version: 2 });
    mocks.deploymentFindUnique.mockResolvedValue({ snapshot: { ...snapshot, pages: [{ ...snapshot.pages[0], title: 'New title' }] } });
    const changed = await app.request('/sites/project-1/og/authentication.png', { headers: { 'if-none-match': etag } });
    expect(changed.status).toBe(200);
    expect(changed.headers.get('etag')).not.toBe(etag);
  });

  it.each(['WORKSPACE', 'READERS', 'takedown', 'unpublished', 'missing-page'])(
    'returns 404/no-store for %s, even after a cached public card',
    async (state) => {
      const app = new Hono().route('/sites', og);
      const publicResponse = await app.request('/sites/project-1/og/authentication.png');
      expect(publicResponse.status).toBe(200);
      const lookup = mocks.projectFindUnique.getMockImplementation();
      mocks.projectFindUnique.mockImplementation(async (query) => {
        const result = await lookup?.(query);
        return 'name' in query.select
          ? {
              ...result,
              accessMode: ['WORKSPACE', 'READERS'].includes(state) ? state : 'PUBLIC',
              takedownAt: state === 'takedown' ? new Date() : null,
            }
          : result;
      });
      // On a private site even an authenticated reader is refused a public card. Every
      // other state keeps a PUBLIC viewer, so the 404 comes from page resolution, not the viewer gate.
      vi.mocked(resolveViewerAccess).mockResolvedValueOnce(
        ['WORKSPACE', 'READERS'].includes(state) ? { kind: 'workspace', allowedPageIds: null } : { kind: 'public', allowedPageIds: null },
      );
      if (state === 'unpublished') mocks.deploymentFindFirst.mockResolvedValue(null);
      invalidatePublishedSiteConfig('project-1');
      const response = await app.request(`/sites/project-1/og/${state === 'missing-page' ? 'missing' : 'authentication'}.png`, {
        headers: { 'if-none-match': publicResponse.headers.get('etag') ?? '' },
      });
      expect(response.status).toBe(404);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(await response.text()).toBe('');
    },
  );

  it('serves the trimmed author-written description as the lede alongside the excerpt', async () => {
    const result = await getSitePage('project-1', 'authentication');
    expect(result.page.description).toBe('How tokens work.');
    expect(result.page.excerpt).toBe(body);
  });

  it('returns the published page image dimensions and accepts older snapshots without them', async () => {
    const imageDimensions = { '/api/public/assets/projects/project-1/assets/a.png': { width: 1313, height: 900 } };
    mocks.deploymentFindUnique.mockResolvedValueOnce({
      snapshot: { ...snapshot, pages: [{ ...snapshot.pages[0], imageDimensions }, snapshot.pages[1]] },
    });
    expect((await getSitePage('project-1', 'authentication')).page.imageDimensions).toEqual(imageDimensions);
    expect((await getSitePage('project-1', 'getting-started')).page.imageDimensions).toBeUndefined();
  });

  it('never promotes the derived excerpt to a lede when the author wrote no description', async () => {
    const result = await getSitePage('project-1', 'getting-started');
    expect(result.page.description).toBeNull();
    // The excerpt still exists for SEO/social meta — cut on a word boundary.
    expect(result.page.excerpt).toBe(
      'Getting started Get started with the Acme API in about ten minutes. This guide walks you through creating an API key, making your first request, and…',
    );
    expect(result.page.excerpt.length).toBeLessThanOrEqual(160);
  });

  it.each([true, false])('delivers the frozen folderLinks value (%s) without any source fields', async (folderLinks) => {
    mocks.deploymentFindFirst.mockResolvedValueOnce({ id: `deployment-folder-${folderLinks}`, version: 1 });
    mocks.deploymentFindUnique.mockResolvedValueOnce({
      snapshot: { ...snapshot, pages: [{ ...snapshot.pages[0], folderLinks, gitImportSource: { path: 'private-root/index.md' } }] },
    });
    const result = await getSitePage('project-1', 'authentication');
    expect(result.page.folderLinks).toBe(folderLinks);
    expect(JSON.stringify(result)).not.toMatch(/private-root|gitImportSource/);
  });

  it('serves a public page as title, summary, and authored Markdown', async () => {
    const result = await getSitePageMarkdown('project-1', 'authentication');
    expect(result).toEqual({
      body: `# Authentication\n\n> How tokens work.\n\n${body}\n`,
      isPrivate: false,
    });
  });

  it('serves an exact Arabic path and rejects a requested locale that fell back to English', async () => {
    const languages = [
      { code: 'en', label: 'English', direction: 'LTR' as const, isDefault: true, config: null },
      { code: 'ar', label: 'Arabic', direction: 'RTL' as const, isDefault: false, config: null },
    ];
    mocks.projectFindUnique.mockImplementation(async ({ select }: { select: Record<string, unknown> }) =>
      'name' in select
        ? {
            name: 'Docs',
            description: null,
            icon: null,
            config: {},
            accessMode: 'PUBLIC',
            takedownAt: null,
            domains: [],
            languages: languages.map((language) => ({ code: language.code, enabled: true, config: null, projectTranslations: [] })),
            addons: [],
            organization: { usagePlan: null },
          }
        : { id: 'project-1' },
    );
    invalidatePublishedSiteConfig('project-1');
    mocks.deploymentFindFirst.mockResolvedValue({ id: `deployment-ar-${Math.random()}`, version: 1 });
    mocks.deploymentFindUnique.mockResolvedValue({
      snapshot: {
        ...snapshot,
        project: { ...snapshot.project, languages },
        pages: [snapshot.pages[0], page({ id: 'page-ar', path: 'المقدمة', position: 1, languageCode: 'ar', title: 'المقدمة', content: 'ابدأ هنا.' })],
      },
    });

    await expect(getSitePageMarkdown('project-1', 'المقدمة', 'ar')).resolves.toMatchObject({ body: '# المقدمة\n\nابدأ هنا.\n' });
    await expect(getSitePageMarkdown('project-1', 'authentication', 'ar')).rejects.toMatchObject({
      status: 404,
      details: { language: 'ar', reason: 'language_fallback' },
    });
  });

  it('fails closed for noindex, canonicalized and hidden public pages, and serves private pages only to their authorized viewer as private', async () => {
    mocks.deploymentFindFirst.mockResolvedValueOnce({ id: `deployment-noindex-${Math.random()}`, version: 1 });
    mocks.deploymentFindUnique.mockResolvedValueOnce({
      snapshot: {
        ...snapshot,
        pages: [{ ...snapshot.pages[0], config: { seo: { noindex: true } } }],
      },
    });
    await expect(getSitePageMarkdown('project-1', 'authentication')).rejects.toMatchObject({ status: 404 });

    mocks.deploymentFindFirst.mockResolvedValueOnce({ id: `deployment-canonical-${Math.random()}`, version: 1 });
    mocks.deploymentFindUnique.mockResolvedValueOnce({
      snapshot: {
        ...snapshot,
        pages: [{ ...snapshot.pages[0], config: { seo: { canonicalUrl: 'https://origin.example/authentication' } } }],
      },
    });
    await expect(getSitePageMarkdown('project-1', 'authentication')).rejects.toMatchObject({ status: 404 });

    mocks.deploymentFindFirst.mockResolvedValueOnce({ id: `deployment-hidden-${Math.random()}`, version: 1 });
    mocks.deploymentFindUnique.mockResolvedValueOnce({
      snapshot: { ...snapshot, pages: [{ ...snapshot.pages[0], hidden: true }] },
    });
    await expect(getSitePageMarkdown('project-1', 'authentication')).rejects.toMatchObject({ status: 404 });

    mocks.projectFindUnique.mockImplementation(async ({ select }: { select: Record<string, unknown> }) =>
      'name' in select
        ? {
            name: 'Docs',
            description: null,
            icon: null,
            config: {},
            accessMode: 'READERS',
            takedownAt: null,
            domains: [],
            languages: [{ code: 'en', enabled: true, config: null, projectTranslations: [] }],
            addons: [],
            organization: { usagePlan: null },
          }
        : { id: 'project-1' },
    );
    invalidatePublishedSiteConfig('project-1');
    mocks.deploymentFindFirst.mockResolvedValueOnce({ id: `deployment-private-${Math.random()}`, version: 1 });
    mocks.deploymentFindUnique.mockResolvedValueOnce({ snapshot });
    // The viewer passed the access gate, so a private page's Markdown is theirs,
    // marked private (never shared-cached).
    await expect(getSitePageMarkdown('project-1', 'authentication')).resolves.toMatchObject({ isPrivate: true });
  });

  it('fails closed when the resolved language disables indexing', async () => {
    mocks.projectFindUnique.mockImplementation(async ({ select }: { select: Record<string, unknown> }) =>
      'name' in select
        ? {
            name: 'Docs',
            description: null,
            icon: null,
            config: {},
            accessMode: 'PUBLIC',
            takedownAt: null,
            domains: [],
            languages: [{ code: 'en', enabled: true, config: { seo: { allowIndex: false } }, projectTranslations: [] }],
            addons: [],
            organization: { usagePlan: null },
          }
        : { id: 'project-1' },
    );
    invalidatePublishedSiteConfig('project-1');
    mocks.deploymentFindFirst.mockResolvedValueOnce({ id: `deployment-language-noindex-${Math.random()}`, version: 1 });
    mocks.deploymentFindUnique.mockResolvedValueOnce({
      snapshot: {
        ...snapshot,
        project: {
          ...snapshot.project,
          languages: [{ ...snapshot.project.languages[0], config: { seo: { allowIndex: false } } }],
        },
      },
    });

    await expect(getSitePageMarkdown('project-1', 'authentication', 'en')).rejects.toMatchObject({ status: 404 });
  });
});

describe('searchSite multilingual scope', () => {
  const multilingualSnapshot: SiteSnapshot = {
    ...snapshot,
    project: {
      ...snapshot.project,
      languages: [
        { code: 'en', label: 'English', direction: 'LTR', isDefault: true, config: null },
        { code: 'ar', label: 'Arabic', direction: 'RTL', isDefault: false, config: null },
      ],
    },
    pages: [
      page({
        id: 'page-en',
        path: 'authentication',
        position: 0,
        languageCode: 'en',
        title: 'Authentication',
        content: ['Sign requests.', '', '## API keys', '', 'Create a token in the dashboard.'].join('\n'),
      }),
      page({ id: 'page-ar', path: 'authentication', position: 0, languageCode: 'ar', title: 'المصادقة' }),
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projectFindUnique.mockImplementation(async ({ select }: { select: Record<string, unknown> }) =>
      'name' in select
        ? {
            name: 'Docs',
            description: null,
            icon: null,
            config: {},
            accessMode: 'PUBLIC',
            takedownAt: null,
            domains: [],
            languages: [
              { code: 'en', enabled: true, config: null, projectTranslations: [] },
              { code: 'ar', enabled: true, config: null, projectTranslations: [] },
            ],
            addons: [],
            organization: { usagePlan: null },
          }
        : { id: 'project-1' },
    );
    mocks.deploymentFindFirst.mockResolvedValue({ id: `deployment-search-${Math.random()}`, version: 1 });
    mocks.deploymentFindUnique.mockResolvedValue({ snapshot: multilingualSnapshot });
    mocks.getCachedIndex.mockImplementation(async (_projectId: string, _key: string, language: string) => ({ language }));
    mocks.searchDocs.mockImplementation(async (index: { language: string }) => [
      {
        id: `page-${index.language}`,
        title: index.language === 'ar' ? 'المصادقة' : 'Authentication',
        path: 'authentication',
        description: '',
        snippet: index.language === 'ar' ? 'استخدم رمزاً' : 'Use a token',
        score: index.language === 'ar' ? 20 : 10,
      },
    ]);
    mocks.runPublishedSearch.mockImplementation(async (_scope: unknown, _query: string, _limit: number, legacy: () => Promise<unknown[]>) => ({
      hits: await legacy(),
      runtime: 'legacy',
    }));
  });

  it('searches all published languages and annotates each result for localized routing', async () => {
    const result = await searchSite('project-1', 'token');
    expect(mocks.getCachedIndex.mock.calls.map((call) => call[2])).toEqual(['en', 'ar']);
    // The default language first, then the other languages; raw scores from
    // separate indexes are never compared.
    expect(result.hits).toEqual([
      expect.objectContaining({ id: 'page-en', language: 'en' }),
      expect.objectContaining({ id: 'page-ar', language: 'ar' }),
    ]);
  });

  it('refuses anonymous search on a private site before consulting any index', async () => {
    invalidatePublishedSiteConfig('project-1');
    const original = mocks.projectFindUnique.getMockImplementation();
    mocks.projectFindUnique.mockImplementation(async (args) => {
      const value = await original?.(args);
      return value && 'name' in value ? { ...value, accessMode: 'READERS' } : value;
    });
    vi.mocked(resolveViewerAccess).mockResolvedValueOnce(null);
    await expect(searchSite('project-1', 'invoice')).rejects.toMatchObject({ status: 404 });
    expect(resolveViewerAccess).toHaveBeenCalledWith('project-1', 'READERS', expect.any(Headers));
    expect(mocks.runPublishedSearch).not.toHaveBeenCalled();
    expect(mocks.getCachedIndex).not.toHaveBeenCalled();
    invalidatePublishedSiteConfig('project-1');
  });

  it('records analytics without waiting for the write to finish', async () => {
    let finish!: () => void;
    vi.mocked(trackProjectEvents).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    const result = await searchSite('project-1', 'invoice');
    expect(result.hits.length).toBeGreaterThan(0);
    expect(trackProjectEvents).toHaveBeenCalledWith(
      'project-1',
      expect.arrayContaining([
        expect.objectContaining({ name: 'search_query_submitted', query: 'invoice' }),
        expect.objectContaining({ name: 'search_results_returned' }),
      ]),
      expect.any(Object),
    );
    finish();
  });

  // The served setting comes from the site's add-on rows; without a row the site asks for consent.
  it.each([
    ['the site asks and the reader agreed', true, 'granted', true],
    ['the site asks, but the browser says it need not', true, 'not_required', false],
    ['the site asks and the reader has not answered', true, 'unknown', false],
    ['the site asks and the reader refused', true, 'denied', false],
    ['the site does not ask', false, 'not_required', true],
    ['the site does not ask, and the browser says nothing', false, 'unknown', false],
  ] as const)('uses the network to count a search only with consent: %s', async (_label, asks, consentState, used) => {
    const read = mocks.projectFindUnique.getMockImplementation() as (args: { select: Record<string, unknown> }) => Promise<object>;
    mocks.projectFindUnique.mockImplementation(async (args) => {
      const project = await read(args);
      return 'addons' in project && !asks ? { ...project, addons: [{ key: 'consent-banner', enabled: false, config: {} }] } : project;
    });
    invalidatePublishedSiteConfig('project-1');
    await searchSite('project-1', 'invoice', undefined, undefined, undefined, { sessionId: 'session', consentState, network: '203.0.113.7' });
    const options = vi.mocked(trackProjectEvents).mock.lastCall?.[2];
    // Everything else the event stores is as the browser declared it.
    expect(options).toMatchObject({ consentState, sessionId: 'session' });
    expect(options?.network).toBe(used ? '203.0.113.7' : undefined);
    invalidatePublishedSiteConfig('project-1');
  });

  it('reports the runtime of the language that actually returned hits', async () => {
    mocks.runPublishedSearch.mockImplementation(async (scope: { language: string }) => ({
      hits: scope.language === 'ar' ? [{ id: 'page-ar', title: 'المصادقة', path: 'authentication', description: '', snippet: '', score: 1 }] : [],
      runtime: scope.language === 'ar' ? 'hybrid' : 'legacy-fallback',
    }));
    expect((await searchSite('project-1', 'المصادقة')).runtime).toBe('hybrid');
  });

  it('reports mixed for returned hybrid and fallback hits, and fallback when all scopes fall back', async () => {
    mocks.runPublishedSearch.mockImplementation(async (scope: { language: string }) => ({
      hits: [{ id: `page-${scope.language}`, title: 'Token', path: 'authentication', description: '', snippet: '', score: 1 }],
      runtime: scope.language === 'ar' ? 'hybrid' : 'legacy-fallback',
    }));
    expect((await searchSite('project-1', 'token')).runtime).toBe('mixed');
    mocks.runPublishedSearch.mockResolvedValue({ hits: [], runtime: 'legacy-fallback' });
    expect((await searchSite('project-1', 'missing')).runtime).toBe('legacy-fallback');
  });

  it('keeps an Arabic reader’s result at a one-result limit on an English-default site, still searching every language', async () => {
    const result = await searchSite('project-1', 'token', undefined, 1, undefined, {}, 'ar');
    expect(mocks.getCachedIndex.mock.calls.map((call) => call[2])).toEqual(['en', 'ar']);
    expect(result.hits).toEqual([expect.objectContaining({ id: 'page-ar', language: 'ar' })]);
  });

  it('matches the preferred language by its base and ignores a language the site does not serve', async () => {
    expect((await searchSite('project-1', 'token', undefined, 1, undefined, {}, 'ar-SA')).hits[0]).toMatchObject({ language: 'ar' });
    expect((await searchSite('project-1', 'token', undefined, 1, undefined, {}, 'fr')).hits[0]).toMatchObject({ language: 'en' });
  });

  it('never widens a reader’s page grants: the same scope and pages with and without prefer', async () => {
    vi.mocked(resolveViewerAccess).mockResolvedValue({ kind: 'reader', allowedPageIds: new Set(['page-en']) } as never);
    onTestFinished(() => {
      vi.mocked(resolveViewerAccess).mockResolvedValue({ kind: 'public', allowedPageIds: null } as never);
    });
    const scopes = async (prefer?: string) => {
      vi.clearAllMocks();
      await searchSite('project-1', 'token', undefined, 10, undefined, {}, prefer);
      return {
        scopes: mocks.runPublishedSearch.mock.calls.map(([scope]) => scope),
        indexes: mocks.getCachedIndex.mock.calls.map(([, , language, pages, allowed]) => ({
          language,
          pages: (pages as Array<{ id: string }>).map((item) => item.id),
          allowed,
        })),
      };
    };
    const without = await scopes();
    const withPrefer = await scopes('ar');
    expect(withPrefer).toEqual(without);
    expect(without.indexes.every((index) => index.pages.join() === 'page-en')).toBe(true);
    expect(without.indexes.every((index) => JSON.stringify([...(index.allowed as Set<string>)]) === JSON.stringify(['page-en']))).toBe(true);
  });

  it('never widens a page-scoped reader on a three-language site, with or without prefer', async () => {
    const trilingual: SiteSnapshot = {
      ...multilingualSnapshot,
      project: {
        ...multilingualSnapshot.project,
        languages: [...multilingualSnapshot.project.languages, { code: 'fr', label: 'Français', direction: 'LTR', isDefault: false, config: null }],
      },
      pages: [
        ...multilingualSnapshot.pages,
        page({ id: 'page-fr', path: 'authentication', position: 0, languageCode: 'fr', title: 'Authentification' }),
      ],
    };
    mocks.deploymentFindUnique.mockResolvedValue({ snapshot: trilingual });
    vi.mocked(resolveViewerAccess).mockResolvedValue({ kind: 'reader', allowedPageIds: new Set(['page-en', 'page-fr']) } as never);
    onTestFinished(() => {
      vi.mocked(resolveViewerAccess).mockResolvedValue({ kind: 'public', allowedPageIds: null } as never);
    });
    const scopes = async (prefer?: string) => {
      vi.clearAllMocks();
      mocks.deploymentFindFirst.mockResolvedValue({ id: `deployment-trilingual-${prefer ?? 'none'}`, version: 1 });
      await searchSite('project-1', 'token', undefined, 10, undefined, {}, prefer);
      return {
        scopes: mocks.runPublishedSearch.mock.calls.map(([scope]) => scope),
        indexes: mocks.getCachedIndex.mock.calls.map(([, , language, pages, allowed]) => ({
          language,
          pages: (pages as Array<{ id: string }>).map((item) => item.id).sort(),
          allowed,
        })),
      };
    };
    const without = await scopes();
    expect(without.indexes.map((index) => index.language)).toEqual(['en', 'ar', 'fr']);
    for (const prefer of ['fr', 'ar']) {
      const withPrefer = await scopes(prefer);
      expect(withPrefer.indexes).toEqual(without.indexes);
      expect(withPrefer.scopes.map((scope) => ({ ...(scope as object), deploymentId: undefined }))).toEqual(
        without.scopes.map((scope) => ({ ...(scope as object), deploymentId: undefined })),
      );
    }
    expect(without.indexes.every((index) => index.pages.join() === 'page-en,page-fr')).toBe(true);
    expect(without.indexes.every((index) => JSON.stringify([...(index.allowed as Set<string>)]) === JSON.stringify(['page-en', 'page-fr']))).toBe(
      true,
    );
  });

  it('points a hit at the section that matched, with a preview from that section', async () => {
    const result = await searchSite('project-1', 'token');
    expect(result.hits.find((hit) => hit.id === 'page-en')).toMatchObject({
      section: { id: 'api-keys', title: 'API keys' },
      snippet: 'Create a token in the dashboard.',
    });
    expect(result.hits.find((hit) => hit.id === 'page-ar')).not.toHaveProperty('section');
  });

  it('keeps an explicit language scope for API clients', async () => {
    const result = await searchSite('project-1', 'token', 'ar');
    expect(mocks.getCachedIndex).toHaveBeenCalledTimes(1);
    expect(mocks.getCachedIndex.mock.calls[0]?.[2]).toBe('ar');
    expect(result.hits).toEqual([expect.objectContaining({ id: 'page-ar', language: 'ar' })]);
  });
});

describe('OG card page resolution: hidden pages, languages and versions', () => {
  const rich: SiteSnapshot = {
    ...snapshot,
    project: {
      ...snapshot.project,
      languages: [
        { code: 'en', label: 'English', direction: 'LTR', isDefault: true, config: null },
        { code: 'ar', label: 'العربية', direction: 'RTL', isDefault: false, config: null },
      ],
      versions: [
        { id: 'version-1', name: 'main', slug: 'main', isDefault: true },
        { id: 'version-2', name: 'v2', slug: 'v2', isDefault: false },
      ],
    },
    pages: [
      ...snapshot.pages,
      page({ id: 'hidden', path: 'internal', position: 5, title: 'Internal plan', hidden: true }),
      page({ id: 'ar-auth', path: 'authentication', position: 0, languageCode: 'ar', title: 'المصادقة' }),
      page({ id: 'v2-auth', path: 'authentication', position: 0, versionId: 'version-2', title: 'Authentication v2' }),
    ],
  };
  const liveLanguages = (arEnabled: boolean) => [
    { code: 'en', enabled: true, config: null, projectTranslations: [] },
    { code: 'ar', enabled: arEnabled, config: null, projectTranslations: [] },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(resolveViewerAccess).mockReset().mockResolvedValue({ kind: 'public', allowedPageIds: null });
    mocks.deploymentFindFirst.mockResolvedValue({ id: `og-${Math.random()}`, version: 1 });
    mocks.deploymentFindUnique.mockResolvedValue({ snapshot: rich });
  });

  const live = (arEnabled: boolean) =>
    mocks.projectFindUnique.mockImplementation(async ({ select }: { select: Record<string, unknown> }) =>
      'name' in select
        ? {
            name: 'Docs',
            description: null,
            icon: null,
            config: {},
            accessMode: 'PUBLIC',
            takedownAt: null,
            domains: [],
            languages: liveLanguages(arEnabled),
            addons: [],
            organization: { usagePlan: null },
          }
        : { id: 'project-1' },
    );

  it('never makes a card for a hidden page', async () => {
    live(true);
    invalidatePublishedSiteConfig('project-1');
    await expect(getSiteOgData('project-1', 'internal')).rejects.toMatchObject({ status: 404 });
  });

  it('uses the language card when the language is enabled, RTL included', async () => {
    live(true);
    invalidatePublishedSiteConfig('project-1');
    await expect(getSiteOgData('project-1', 'authentication', 'ar')).resolves.toMatchObject({ title: 'المصادقة', rtl: true });
  });

  it('never leaks a disabled language: it falls back to the default-language card', async () => {
    live(false);
    invalidatePublishedSiteConfig('project-1');
    const card = await getSiteOgData('project-1', 'authentication', 'ar');
    expect(card).toMatchObject({ title: 'Authentication', rtl: false });
  });

  it('resolves a versioned path to that version, and an unknown page to 404', async () => {
    live(true);
    invalidatePublishedSiteConfig('project-1');
    await expect(getSiteOgData('project-1', 'v2/authentication', undefined, 'v2')).resolves.toMatchObject({ title: 'Authentication v2' });
    await expect(getSiteOgData('project-1', 'v2/no-such-page', undefined, 'v2')).rejects.toMatchObject({ status: 404 });
  });
});

describe('another page never names a hidden page', () => {
  const inCategory = { category: 'Billing' };
  const tree: SiteSnapshot = {
    ...snapshot,
    pages: [
      page({ id: 'guides', path: 'guides', position: 0, kind: 'GROUP', title: 'Guides' }),
      page({ id: 'secret-parent', path: 'secret-parent', parentId: 'guides', position: 0, title: 'Secret parent', hidden: true }),
      page({ id: 'setup', path: 'setup', parentId: 'secret-parent', position: 0, title: 'Setup' }),
      page({ id: 'install', path: 'install', parentId: 'setup', position: 0, title: 'Install' }),
      page({ id: 'secret-group', path: 'secret-group', position: 1, kind: 'GROUP', title: 'Secret group', hidden: true }),
      page({ id: 'orphan', path: 'orphan', parentId: 'secret-group', position: 0, title: 'Orphan' }),
      page({ id: 'secret-first', path: 'secret-first', position: 2, title: 'Secret first', hidden: true, config: inCategory }),
      page({ id: 'invoices', path: 'invoices', position: 3, title: 'Invoices', config: inCategory }),
      page({ id: 'secret-middle', path: 'secret-middle', position: 4, title: 'Secret middle', hidden: true, config: inCategory }),
      page({ id: 'refunds', path: 'refunds', position: 5, title: 'Refunds', config: inCategory }),
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    invalidatePublishedSiteConfig('project-1');
    vi.mocked(resolveViewerAccess).mockReset().mockResolvedValue({ kind: 'public', allowedPageIds: null });
    mocks.projectFindUnique.mockImplementation(async ({ select }: { select: Record<string, unknown> }) =>
      'name' in select
        ? {
            name: 'Docs',
            description: null,
            icon: null,
            config: {},
            accessMode: 'PUBLIC',
            takedownAt: null,
            domains: [],
            languages: [{ code: 'en', enabled: true, config: null, projectTranslations: [] }],
            addons: [],
            organization: { usagePlan: null },
          }
        : { id: 'project-1' },
    );
    mocks.deploymentFindFirst.mockResolvedValue({ id: `hidden-names-${Math.random()}`, version: 1 });
    mocks.deploymentFindUnique.mockResolvedValue({ snapshot: tree });
  });

  it('leaves a hidden parent out of the trail and keeps the rest in order', async () => {
    expect((await getSitePage('project-1', 'install')).breadcrumbs).toEqual([
      { title: 'Guides', path: 'guides', section: true },
      { title: 'Setup', path: 'setup' },
      { title: 'Install', path: 'install' },
    ]);
  });

  it('leaves a hidden group out of the trail', async () => {
    expect((await getSitePage('project-1', 'orphan')).breadcrumbs).toEqual([{ title: 'Orphan', path: 'orphan' }]);
  });

  it('gives a category the address of its first visible page', async () => {
    expect((await getSitePage('project-1', 'refunds')).breadcrumbs).toEqual([
      { title: 'Billing', path: 'invoices', section: true },
      { title: 'Refunds', path: 'refunds' },
    ]);
  });

  it('gives a category no other address when the page being read is its only visible one', async () => {
    const pages = tree.pages.filter((item) => item.id !== 'invoices');
    mocks.deploymentFindUnique.mockResolvedValue({ snapshot: { ...tree, pages } });
    expect((await getSitePage('project-1', 'refunds')).breadcrumbs).toEqual([
      { title: 'Billing', path: 'refunds', section: true },
      { title: 'Refunds', path: 'refunds' },
    ]);
  });

  it.each([
    [23, 1],
    [24, 2],
  ])('counts only visible pages towards automatic categories: %i of them and a hidden one', async (visible, steps) => {
    const pages = Array.from({ length: visible + 1 }, (_, position) =>
      page({ id: `flat-${position}`, path: `flat-${position}`, position, title: `Topic ${position}`, hidden: position === 0 }),
    );
    mocks.deploymentFindUnique.mockResolvedValue({ snapshot: { ...tree, pages } });
    expect((await getSitePage('project-1', 'flat-1')).breadcrumbs).toHaveLength(steps);
    // The navigation groups the pages at the same number.
    expect((await getSite('project-1')).nav).toHaveLength(steps === 1 ? visible : 1);
  });

  it.each([
    ['language', 'ar', undefined, { languageCode: 'ar' }],
    ['version', undefined, 'v2', { versionId: 'version-2' }],
  ])('leaves a hidden parent out in a second %s', async (_scope, lang, version, scope) => {
    const second = tree.pages.map((item) => ({ ...item, ...scope, id: `second-${item.id}`, parentId: item.parentId && `second-${item.parentId}` }));
    mocks.projectFindUnique.mockResolvedValue({
      id: 'project-1',
      name: 'Docs',
      description: null,
      icon: null,
      config: {},
      accessMode: 'PUBLIC',
      takedownAt: null,
      domains: [],
      languages: ['en', 'ar'].map((code) => ({ code, enabled: true, config: null, projectTranslations: [] })),
      addons: [],
      organization: { usagePlan: null },
    });
    mocks.deploymentFindUnique.mockResolvedValue({
      snapshot: {
        ...tree,
        project: {
          ...tree.project,
          languages: [...tree.project.languages, { code: 'ar', label: 'العربية', direction: 'RTL', isDefault: false, config: null }],
          versions: [...tree.project.versions, { id: 'version-2', name: 'v2', slug: 'v2', isDefault: false }],
        },
        pages: [...tree.pages, ...second],
      },
    });
    const result = await getSitePage('project-1', version ? `${version}/install` : 'install', lang, version);
    expect(result.page.id).toBe('second-install');
    expect(result.breadcrumbs.map((crumb) => crumb.path)).toEqual(['guides', 'setup', 'install']);
  });

  it.each(['', 'team'])('sends the visible page when a hidden one has the same address: "%s"', async (path) => {
    const pages = [
      page({ id: 'secret-twin', path: 'team/start', position: 0, title: 'Secret twin', content: 'Secret text', hidden: true }),
      page({ id: 'start', path: 'team/start', position: 1, title: 'Start' }),
    ];
    mocks.deploymentFindUnique.mockResolvedValue({ snapshot: { ...tree, pages } });
    const result = await getSitePage('project-1', path);
    expect(result.page.id).toBe('start');
    expect(JSON.stringify(result)).not.toMatch(/secret/i);
  });

  it.each(['setup', 'install', 'orphan', 'invoices', 'refunds'])('names no hidden page in the data, Markdown or navigation: %s', async (path) => {
    expect(JSON.stringify(await getSitePage('project-1', path))).not.toMatch(/secret/i);
    expect((await getSitePageMarkdown('project-1', path)).body).not.toMatch(/secret/i);
    expect(JSON.stringify((await getSite('project-1')).nav)).not.toMatch(/secret/i);
  });
});
