import { PassThrough } from 'node:stream';
import type { ReactNode } from 'react';
import { renderToPipeableStream, renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { resolveDocHref } from '@/components/markdown';
import type { SitePage } from '@/hooks/api/types';
import { DOCUMENTATION_THEME_TEMPLATES } from './documentation-theme-provider';
import { SitePageView } from './site-page-view';
import { MobileTableOfContents, selectActiveHeading, TableOfContents } from './toc';

vi.mock('@/components/site/page-alternates-context', () => ({ useSitePageAlternates: () => ({ setAlternates: vi.fn() }) }));
vi.mock('@/providers/site-analytics-provider', () => ({ useSiteAnalytics: () => ({ track: vi.fn() }) }));

// The production reader streams Suspense content; wait for the full HTML to
// assert that the deferred renderer preserves article text and body links.
const renderCompleteHtml = (node: ReactNode): Promise<string> =>
  new Promise((resolve, reject) => {
    const output = new PassThrough();
    let html = '';
    output.on('data', (chunk) => {
      html += chunk.toString();
    });
    output.on('end', () => resolve(html));
    output.on('error', reject);
    const { pipe } = renderToPipeableStream(node, { onAllReady: () => pipe(output), onError: reject });
  });

const data = (overrides: Partial<SitePage> = {}): SitePage => ({
  project: {
    id: 'project-1',
    name: 'Example docs',
    slug: 'example',
    description: null,
    config: { visibility: 'public', addons: { feedback: false, editSuggestions: false, issueLinks: false } },
    primaryDomain: null,
  },
  page: {
    id: 'page-1',
    createdAt: '2026-09-03T00:00:00.000Z',
    updatedAt: '2026-09-03T00:00:00.000Z',
    title: 'Start',
    description: 'A public page.',
    excerpt: 'A public page.',
    icon: null,
    path: 'start',
    content: 'Public body.',
    headings: [],
    config: { mode: 'center' },
  },
  activeLanguage: 'en',
  activeVersion: 'main',
  versions: [{ id: 'version-1', name: 'Main', slug: 'main', isDefault: true }],
  languageConfig: null,
  languages: [
    { code: 'en', isDefault: true, path: 'start' },
    { code: 'ar', isDefault: false, path: 'start' },
  ],
  breadcrumbs: [{ title: 'Start', path: 'start' }],
  prev: null,
  next: null,
  ...overrides,
});

describe('published page presentation', () => {
  it.each(['en', 'ar'])(
    'uses clean navigation and body links for the configured default %s language',
    async (code) => {
      const fixture = data({
        activeLanguage: code,
        languages: [{ code, isDefault: true, path: 'start' }],
        breadcrumbs: [
          { title: 'Parent', path: 'parent' },
          { title: 'Start', path: 'start' },
        ],
        page: { ...data().page, content: '[Sibling](/sibling#setup)\n\n[Explicit](/other?lang=fr)' },
        next: { title: 'Next', path: 'next' },
      });
      const html = await renderCompleteHtml(<SitePageView data={fixture} lang={code} projectId="project-1" />);
      expect(html).toContain('href="/sites/project-1/sibling#setup"');
      expect(html).toContain('href="/sites/project-1/parent"');
      expect(html).toContain('href="/sites/project-1/next"');
      expect(html).toContain('href="/sites/project-1/other?lang=fr"');
      expect(html).not.toContain(`?lang=${code}`);
    },
    // The first deferred render also compiles the Markdown dependency graph.
    30_000,
  );

  it('keeps a non-default language and version on generated reader links', async () => {
    const fixture = data({
      activeLanguage: 'ar',
      activeVersion: 'v2',
      versions: [{ id: 'v2', name: 'V2', slug: 'v2', isDefault: false }],
      page: { ...data().page, content: '[Sibling](/sibling#setup)' },
      next: { title: 'Next', path: 'next' },
    });
    const html = await renderCompleteHtml(<SitePageView data={fixture} lang="ar" projectId="project-1" />);
    expect(html).toContain('href="/sites/project-1/ar/v2/sibling#setup"');
    expect(html).toContain('href="/sites/project-1/ar/v2/next"');
  });
  it('reads Arabic article details grammatically, with a UTC date and a breadcrumb landmark', () => {
    // CI runs in UTC; a Riyadh clock (UTC+3) is where a local-time date shows the next day.
    vi.stubEnv('TZ', 'Asia/Riyadh');
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    // The stub only works where the worker's clock follows process.env.TZ
    // (Vitest's forks pool); fail loudly rather than pass in UTC.
    expect(new Date('2026-09-03T22:30:00.000Z').getDate()).toBe(4);
    const words = Array.from({ length: 5 * 220 }, () => 'كلمة').join(' ');
    const fixture = data({
      activeLanguage: 'ar',
      breadcrumbs: [
        { title: 'Parent', path: 'parent' },
        { title: 'Start', path: 'start' },
      ],
      // 22:30 UTC is the next day in Riyadh; server and browser must agree on 3 September.
      page: { ...data().page, content: `${words}\n\n![One](/one.png)\n\n![Two](/two.png)`, updatedAt: '2026-09-03T22:30:00.000Z' },
    });
    const html = renderToStaticMarkup(<SitePageView data={fixture} lang="ar" projectId="project-1" />);
    expect(html).toContain('5 دقائق للقراءة');
    expect(html).toContain('لقطتا شاشة');
    expect(html).toContain('<time dateTime="2026-09-03T22:30:00.000Z">');
    expect(html).toContain(
      new Intl.DateTimeFormat('ar-u-nu-latn', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date('2026-09-03T22:30:00.000Z')),
    );
    expect(html).toMatch(/<nav class="[^"]*" aria-label="مسار التنقّل"><ol[^>]*><li[^>]*><a href="\/sites\/project-1\/ar\/parent"/);
  });

  it('excludes literal image examples from article screenshot counts but counts prose images', () => {
    const examples = ['````mdx', '<img src="/literal.png" />', '```', '![Example](/literal.png)', '````', '`<img src="/inline.png" />`'].join('\n');
    const render = (content: string) =>
      renderToStaticMarkup(<SitePageView data={data({ page: { ...data().page, content } })} projectId="project-1" />);
    expect(render(examples)).not.toContain('screenshot');
    expect(render(`${examples}\n![Actual](/actual.png)`)).toContain('screenshot');
    expect(render(`${examples}\n![Actual](/actual.png)`)).not.toContain('screenshots');
  });

  it('counts a light/dark image pair as one screenshot', () => {
    const pair = [
      '<Frame>',
      '  <img src="/light.png" alt="Dashboard" className="block dark:hidden" />',
      '  <img src="/dark.png" alt="Dashboard" className="hidden dark:block" />',
      '</Frame>',
    ].join('\n');
    const render = (content: string) =>
      renderToStaticMarkup(<SitePageView data={data({ page: { ...data().page, content } })} projectId="project-1" />).replaceAll('<!-- -->', '');
    expect(render(pair)).toMatch(/>\s*1 screenshot</);
    expect(render(`${pair}\n![Settings](/settings.png)`)).toMatch(/>\s*2 screenshots</);
    // The JSX expression form of the class list counts the same way.
    expect(render(pair.replace('className="hidden dark:block"', 'className={"hidden dark:block"}'))).toMatch(/>\s*1 screenshot</);
  });

  it.each(['en', 'ar'])('shows public %s content without Markdown source controls', async (language) => {
    const html = await renderCompleteHtml(<SitePageView data={data({ activeLanguage: language })} lang={language} projectId="project-1" />);
    expect(html).toContain('Public body.');
    expect(html).not.toContain('type="text/markdown"');
    expect(html).not.toMatch(/View Markdown|Copy Markdown|عرض Markdown|نسخ Markdown/);
  });

  it.each([
    { label: 'private', patch: { project: { ...data().project, config: { visibility: 'private' as const } } } },
    { label: 'noindex', patch: { page: { ...data().page, config: { seo: { noindex: true } } } } },
    { label: 'external canonical', patch: { page: { ...data().page, config: { seo: { canonicalUrl: 'https://origin.example/start' } } } } },
  ])('hides the controls for $label content', ({ patch }) => {
    const html = renderToStaticMarkup(<SitePageView data={data(patch)} projectId="project-1" />);
    expect(html).not.toContain('View Markdown');
    expect(html).not.toContain('Copy Markdown');
  });
});

describe('reader layout ergonomics', () => {
  it.each(['center', 'wide', 'default'] as const)('retains the themed shell for %s pages without an outline', (mode) => {
    const html = renderToStaticMarkup(<SitePageView data={data({ page: { ...data().page, config: { mode } } })} projectId="project-1" />);
    expect(html).toContain('data-documentation-layout="harbor-reference-page"');
    expect(html).not.toContain('data-theme-region="toc"');
  });
  it.each(Object.values(DOCUMENTATION_THEME_TEMPLATES))('retains $id padding without reserving an outline column', (template) => {
    const html = renderToStaticMarkup(template.PageLayout({ article: <article>Body</article> }));
    expect(html).toContain('data-theme-region="page-shell"');
    expect(html).toContain('Body');
    expect(html).not.toContain('data-theme-region="toc"');
    expect(html).not.toContain('xl:grid-cols-');
  });
  it.each([DOCUMENTATION_THEME_TEMPLATES.reference, DOCUMENTATION_THEME_TEMPLATES.editorial])(
    'keeps the $id outline column on a default page without an outline, so the article does not jump',
    (template) => {
      const html = renderToStaticMarkup(template.PageLayout({ article: <article>Body</article>, reserveTocColumn: true }));
      expect(html).toContain('xl:grid-cols-');
      expect(html).not.toContain('data-theme-region="toc"');
    },
  );
  it('reserves the outline column on default pages with or without headings, and not on wide or centered ones', () => {
    const layout = (page: Partial<ReturnType<typeof data>['page']>) =>
      renderToStaticMarkup(<SitePageView data={data({ page: { ...data().page, ...page } })} projectId="project-1" />).match(
        /xl:grid-cols-\[[^\]]+\]/,
      )?.[0];
    const withOutline = layout({ headings: [{ id: 'setup', text: 'Setup', depth: 2 }], config: { mode: 'default' } });
    expect(withOutline).toBeDefined();
    expect(layout({ headings: [], config: { mode: 'default' } })).toBe(withOutline);
    expect(layout({ headings: [{ id: 'setup', text: 'Setup', depth: 2 }], config: { mode: 'default', hideToc: true } })).toBe(withOutline);
    expect(layout({ headings: [], config: { mode: 'wide' } })).toBeUndefined();
    expect(layout({ headings: [], config: { mode: 'center' } })).toBeUndefined();
  });
  it('renders a collapsed mobile outline and the Signal styling hooks with a named landmark', () => {
    const headings = [{ id: 'refunds', text: 'Refunds', depth: 2 }];
    const html = renderToStaticMarkup(<MobileTableOfContents headings={headings} label="On this page" />);
    expect(html).toContain('<details');
    expect(html).not.toContain(' open=');
    expect(html).toContain('min-h-11');
    // The browser's unstyled ▶ marker is hidden; a chevron at the end replaces it in both directions.
    expect(html).toContain('list-none');
    expect(html).toContain('[&amp;::-webkit-details-marker]:hidden');
    expect(html).toContain('group-open:rotate-180');
    expect(html).toContain('aria-label="On this page"');
    const desktop = renderToStaticMarkup(<TableOfContents headings={headings} label="On this page" />);
    for (const hook of [
      'data-theme-component="toc"',
      'data-theme-region="toc-list"',
      'data-theme-region="toc-label"',
      'data-theme-region="toc-link"',
    ])
      expect(desktop).toContain(hook);
  });
  it.each(['en', 'ar'])('renders visible localized pager labels for %s', (language) => {
    const html = renderToStaticMarkup(
      <SitePageView
        data={data({ activeLanguage: language, prev: { title: 'Earlier title', path: 'earlier' }, next: { title: 'Later title', path: 'later' } })}
        projectId="project-1"
      />,
    );
    expect(html).toContain(language === 'ar' ? 'السابق' : 'Previous');
    expect(html).toContain(language === 'ar' ? 'التالي' : 'Next');
    expect(html).toContain('line-clamp-2');
    expect(html).toContain('min-h-11');
    // Chevrons mirror on their own resolved direction. Tailwind's rtl: variant matches
    // any [dir="rtl"] ancestor, which leaks into LTR-isolated blocks inside RTL pages.
    expect(html.match(/\[&amp;:dir\(rtl\)\]:-scale-x-100/g)).toHaveLength(2);
    expect(html).not.toContain('rtl:-scale-x-100"');
  });
  it('selects from all heading positions, supports reverse scrolling and forces the final heading at the end', () => {
    const headings = [
      { id: 'start', top: 100 },
      { id: 'payment', top: 600 },
      { id: 'refunds', top: 1100 },
    ];
    expect(selectActiveHeading(headings, 700, false)).toBe('payment');
    expect(selectActiveHeading(headings, 300, false)).toBe('start');
    expect(selectActiveHeading(headings, 800, true)).toBe('refunds');
    expect(selectActiveHeading(headings, 1200, false)).toBe('refunds');
    expect(selectActiveHeading([], 100, true)).toBe('');
  });
});

it('keeps Arabic on relative and absolute internal article links', async () => {
  const page = data();
  const fixture = {
    ...page,
    activeLanguage: 'ar',
    languages: [
      { code: 'en', isDefault: true, path: 'guide/start' },
      { code: 'ar', isDefault: false, path: 'guide/start' },
    ],
    page: { ...page.page, path: 'guide/start', content: '[Sibling](next#install)\n\n[Absolute](http://localhost:4310/sites/project-1/other)' },
  };
  const html = await renderCompleteHtml(<SitePageView projectId="project-1" data={fixture} lang="ar" />);
  expect(html).toContain('href="/sites/project-1/ar/guide/next#install"');
  expect(html).toContain('href="/sites/project-1/ar/other"');
});

it('keeps raw pager paths that equal the active version slug', async () => {
  const fixture = data({
    activeLanguage: 'ar',
    activeVersion: 'v2',
    versions: [...data().versions, { id: 'v2', name: 'v2', slug: 'v2', isDefault: false }],
    next: { title: 'Version guide', path: 'v2' },
  });
  const html = await renderCompleteHtml(<SitePageView projectId="project-1" data={fixture} lang="ar" />);
  expect(html).toContain('href="/sites/project-1/ar/v2/v2"');
});
it('leaves absolute links to another platform project untouched', async () => {
  const href = 'http://localhost:4310/sites/other/guide?lang=ar#install';
  const fixture = data({ page: { ...data().page, content: `[Other site](${href})` } });
  const html = await renderCompleteHtml(<SitePageView projectId="project-1" data={fixture} />);
  expect(html).toContain(`href="${href}"`);
  expect(html).not.toContain('/sites/project-1/ar/sites/other');
});

it('does not rewrite another project on the matching app.nibleaf.com origin', () => {
  const href = 'https://app.nibleaf.com/sites/other/guide?lang=ar#install';
  expect(resolveDocHref(href, { projectId: 'p1', origin: 'https://app.nibleaf.com', lang: 'ar' })).toBe(href);
});

it.each(['/app', '/sign-in', '/sites/'])('leaves platform URLs outside this project untouched: %s', (path) => {
  const href = `https://app.nibleaf.com${path}?lang=ar#install`;
  expect(resolveDocHref(href, { projectId: 'p1', origin: 'https://app.nibleaf.com', lang: 'ar' })).toBe(href);
});
it('keeps raw article paths that look like a platform base', () => {
  expect(resolveDocHref('/sites/p1/guide', { projectId: 'p1', lang: 'ar', defaultLanguage: 'en' })).toBe('/sites/p1/ar/sites/p1/guide');
});
it('rewrites an absolute project-home URL without reusing the current page path', () => {
  expect(
    resolveDocHref('https://app.nibleaf.com/sites/p1?lang=ar#install', {
      projectId: 'p1',
      origin: 'https://app.nibleaf.com',
      path: 'guides/current',
      defaultLanguage: 'en',
      languages: [{ code: 'en', isDefault: true }, { code: 'ar' }],
    }),
  ).toBe('/sites/p1/ar#install');
});

it('applies Git folder links inside language and version prefixes without changing other links', () => {
  const site = { projectId: 'p1', path: 'api/reference', lang: 'ar', defaultLanguage: 'en', version: 'v2', folderLinks: true };
  expect(resolveDocHref('./errors.md#retry', site)).toBe('/sites/p1/ar/v2/api/reference/errors#retry');
  expect(resolveDocHref('../index.mdx?x=1#top', site)).toBe('/sites/p1/ar/v2/api?x=1#top');
  expect(resolveDocHref('/index.md', site)).toBe('/sites/p1/ar/v2/index.md');
  const peer = { ...site, path: 'api/reference/errors', folderLinks: false };
  expect(resolveDocHref('./index.mdx', peer)).toBe('/sites/p1/ar/v2/api/reference');
  expect(resolveDocHref('./other.md', peer)).toBe('/sites/p1/ar/v2/api/reference/other');
  expect(resolveDocHref('./index.md', { ...peer, folderLinks: undefined })).toBe('/sites/p1/ar/v2/api/reference/index');
  expect(resolveDocHref('/api/reference/index.md', peer)).toBe('/sites/p1/ar/v2/api/reference');
  expect(resolveDocHref('/api/reference.md', peer)).toBe('/sites/p1/ar/v2/api/reference.md');
  for (const href of [
    './guide',
    './reference/errors',
    './image.png',
    './release-1.10',
    '#top',
    '?query=1',
    '/guide.md',
    './manual.pdf',
    'https://elsewhere.test/docs/index.md',
    '/api/public/assets/p/index.md',
  ]) {
    expect(resolveDocHref(href, site)).toBe(resolveDocHref(href, { ...site, folderLinks: undefined }));
  }
});

it('keeps file suffixes outside the document path intact', () => {
  const site = { projectId: 'p1', path: 'reference/intro' };
  expect(resolveDocHref('https://other.test/guide.mdx', site)).toBe('https://other.test/guide.mdx');
  expect(resolveDocHref('//other.test/guide.html', site)).toBe('//other.test/guide.html');
  expect(resolveDocHref('/api/public/assets/p/guide.mdx', site)).toBe('/api/public/assets/p/guide.mdx');
  expect(resolveDocHref('./guide?file=raw.md#example.html', site)).toBe('/sites/p1/reference/guide?file=raw.md#example.html');
});

it('keeps uploaded files outside the page, version and language prefixes', () => {
  const file = '/api/public/assets/projects/p1/assets/manual.pdf?download=1#page=2';
  const site = { projectId: 'p1', lang: 'ar', defaultLanguage: 'en', version: 'v2' };
  expect(resolveDocHref(file, site)).toBe(file);
  expect(resolveDocHref(file, undefined)).toBe(file);
  expect(resolveDocHref('/api/public/assets-other', { projectId: 'p1' })).toBe('/sites/p1/api/public/assets-other');
});

it('renders an uploaded file alongside a localized page link', async () => {
  const file = '/api/public/assets/projects/project-1/assets/manual.pdf#page=2';
  const fixture = data({ activeLanguage: 'ar', page: { ...data().page, content: `[Manual](${file}) [Guide](/guide)` } });
  const html = await renderCompleteHtml(<SitePageView data={fixture} lang="ar" projectId="project-1" />);
  expect(html).toContain(`href="${file}"`);
  expect(html).toContain('href="/sites/project-1/ar/guide"');
});

it('keeps both forms of a file address on a custom domain', () => {
  const origin = 'https://docs.example.test';
  vi.stubGlobal('window', { location: { origin, pathname: '/ar/guide' } });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const site = { projectId: 'p1', origin, lang: 'ar', defaultLanguage: 'en' };
  const file = '/api/public/assets/projects/p1/assets/manual.pdf';
  expect(resolveDocHref(file, site)).toBe(file);
  expect(resolveDocHref(origin + file, site)).toBe(origin + file);
});
