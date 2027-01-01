// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ApiResponseError } from '@/hooks/api/client-helpers';
import type { SitePage, SiteShell } from '@/hooks/api/types';

const mocks = vi.hoisted(() => ({ getSite: vi.fn(), getSitePage: vi.fn(), listChangelog: vi.fn() }));
vi.mock('@/functions/site', () => ({ getSiteFn: mocks.getSite, getSitePageFn: mocks.getSitePage, listSiteChangelogFn: mocks.listChangelog }));
vi.mock('@/lib/site-redirects', () => ({ redirectIfConfigured: async () => undefined }));
vi.mock('@/lib/site-origin', () => ({ customDomainOrigin: () => null }));
vi.mock('@/providers/site-analytics-provider', () => ({
  SiteAnalyticsProvider: ({ children }: { children: unknown }) => children,
  useSiteAnalytics: () => ({ track: vi.fn() }),
}));
vi.mock('@/components/site/site-analytics-consent', () => ({ SiteAnalyticsConsent: () => null, PrivacyChoicesLink: () => null }));
vi.mock('@/lib/document-recovery', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/document-recovery')>();
  return { ...actual, runOptionalLoad: vi.fn(actual.runOptionalLoad) };
});
// Plain buttons stand in for the dropdown, so a test can pick a language.
vi.mock('@/components/site/language-switcher', () => ({
  LanguageSwitcher: ({ languages, onChange }: { languages: Array<{ code: string }>; onChange: (code: string) => void }) =>
    languages.map((language) => (
      <button key={language.code} type="button" data-switch-language={language.code} onClick={() => onChange(language.code)}>
        {language.code}
      </button>
    )),
}));

import { runOptionalLoad } from '@/lib/document-recovery';
// Loaded up front: a first import on a busy machine could outlast the switch's time budget.
import '@/lib/language-section';
import { Route as SplatRoute } from './$';
import { Route as ChangelogRoute } from './changelog';
import { Route as SiteRoute } from './route';

const shell: SiteShell = {
  project: { id: 'docs', name: 'Acme Docs', slug: 'docs', description: null, config: null, primaryDomain: null },
  nav: [],
  languages: [
    { code: 'en', label: 'English', direction: 'LTR', isDefault: true },
    { code: 'ar', label: 'العربية', direction: 'RTL', isDefault: false },
  ],
  versions: [
    { id: 'v-main', name: 'main', slug: 'main', isDefault: true },
    { id: 'v-next', name: 'next', slug: 'next', isDefault: false },
  ],
  activeLanguage: 'ar',
  activeVersion: 'next',
  languageConfig: null,
  version: 1,
  generatedAt: '2026-11-01T00:00:00.000Z',
};

const rootRoute = createRootRoute({ component: () => <Outlet /> });
const siteRoute = SiteRoute.update({ id: '/sites/$projectId', path: '/sites/$projectId', getParentRoute: () => rootRoute } as never);
const splatRoute = SplatRoute.update({ id: '/$', path: '/$', getParentRoute: () => siteRoute } as never);
const changelogRoute = ChangelogRoute.update({ id: '/changelog', path: '/changelog', getParentRoute: () => siteRoute } as never);
const routeTree = rootRoute.addChildren([siteRoute.addChildren([changelogRoute, splatRoute])]);
let root: Root | undefined;

beforeEach(() => {
  // Each test re-arms React's act environment: afterEach unstubs every global.
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Element.prototype.getAnimations = vi.fn(() => []);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  );
  mocks.getSite.mockResolvedValue(shell);
  mocks.getSitePage.mockRejectedValue(new ApiResponseError('Page not found', 404, 'NOT_FOUND'));
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

async function renderReader(url: string, ready: string) {
  window.history.replaceState(null, '', url);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [url] }),
    defaultPendingMs: 0,
    Wrap: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
  });
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(<RouterProvider router={router} />));
  // The router shows a pending page for at least 500 ms, and the first page also loads its modules.
  await vi.waitFor(() => expect(container.querySelector(ready)).not.toBeNull(), { timeout: 3000 });
  return Object.assign(container, { router, queryClient });
}

type PageRequest = { data: { path: string; language?: string } };
const slug = (text: string) => text.toLowerCase().replaceAll(' ', '-');

/** A page of the site, with the headings its content has (`## Install`). */
function sitePage(language: string, path: string, headings: string[], paths: Record<string, string | null>): SitePage {
  return {
    project: shell.project,
    page: {
      id: `${language}-${path}`,
      createdAt: '2026-10-17T00:00:00.000Z',
      updatedAt: '2026-10-17T00:00:00.000Z',
      title: path,
      description: null,
      excerpt: '',
      icon: null,
      path,
      content: headings.join('\n\n'),
      headings: headings.map((heading) => {
        const depth = heading.indexOf(' ');
        return { depth, text: heading.slice(depth + 1), id: slug(heading.slice(depth + 1)) };
      }),
      config: null,
    },
    activeLanguage: language,
    activeVersion: 'main',
    versions: shell.versions,
    languageConfig: null,
    languages: shell.languages.map(({ code, isDefault }) => ({ code, isDefault, path: paths[code] ?? null })),
    breadcrumbs: [],
    prev: null,
    next: null,
  };
}

describe('switching language keeps the section (#966)', () => {
  const translated = { en: 'webhooks', ar: 'الإشعارات' };
  const english = sitePage('en', 'webhooks', ['## Register', '## Verify', '## Event catalogue'], translated);
  const ENGLISH = '/sites/docs/webhooks';
  const ARABIC = `/sites/docs/ar/${encodeURIComponent(translated.ar)}`;
  let arabic: () => Promise<SitePage>;

  beforeEach(() => {
    mocks.getSitePage.mockClear();
    mocks.getSite.mockImplementation(async ({ data }: { data: { language?: string } }) => ({
      ...shell,
      activeLanguage: data.language ?? 'en',
      activeVersion: 'main',
    }));
    arabic = async () => sitePage('ar', translated.ar, ['## التسجيل', '## التحقق', '## فهرس الأحداث'], translated);
    mocks.getSitePage.mockImplementation(({ data }: PageRequest) => {
      if (data.language === 'ar') return arabic();
      return Promise.resolve(data.path === 'other' ? sitePage('en', 'other', ['## Other'], { en: 'other' }) : english);
    });
    // jsdom has no layout: every heading is on screen, so the address names the section.
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  });
  afterEach(() => {
    vi.mocked(Element.prototype.getClientRects).mockRestore();
  });

  /** The English page, once it has told the header its translations. */
  async function openEnglish(hash: string) {
    const container = await renderReader(`${ENGLISH}${hash}`, '#event-catalogue');
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
    return container;
  }
  async function pick(container: HTMLElement, code: string) {
    const button = container.querySelector<HTMLButtonElement>(`[data-switch-language="${code}"]`);
    await act(async () => {
      button?.focus();
      button?.click();
    });
  }
  const opened = async (container: Awaited<ReturnType<typeof renderReader>>, pathname: string) => {
    await act(async () => {
      await vi.waitFor(() => expect(container.router.state.resolvedLocation?.pathname).toBe(decodeURIComponent(pathname)), { timeout: 3000 });
    });
    return container.router.state.location;
  };

  it('opens the same section in one navigation, with focus on its heading', async () => {
    const container = await openEnglish('#event-catalogue');
    const navigations: string[] = [];
    container.router.subscribe('onBeforeNavigate', ({ toLocation }) => navigations.push(toLocation.href));
    const entries = container.router.history.length;
    await pick(container, 'ar');
    const location = await opened(container, ARABIC);
    expect(location.hash).toBe('فهرس-الأحداث');
    expect(navigations).toHaveLength(1);
    expect(container.router.history.length).toBe(entries + 1);
    await act(async () => {
      await vi.waitFor(() => expect(document.activeElement?.id).toBe('فهرس-الأحداث'));
    });
  });

  it('opens the top when the translation is organised differently', async () => {
    arabic = async () => sitePage('ar', translated.ar, ['## التسجيل', '## فهرس الأحداث'], translated);
    const container = await openEnglish('#event-catalogue');
    await pick(container, 'ar');
    expect((await opened(container, ARABIC)).hash).toBe('');
    await act(async () => {
      await vi.waitFor(() => expect(document.activeElement?.tagName).toBe('H1'));
    });
  });

  it('opens the top from the introduction, without loading the translation first', async () => {
    vi.mocked(Element.prototype.getClientRects).mockReturnValue([] as unknown as DOMRectList);
    const container = await openEnglish('');
    await pick(container, 'ar');
    expect((await opened(container, ARABIC)).hash).toBe('');
    expect(mocks.getSitePage.mock.calls.filter(([{ data }]) => data.language === 'ar')).toHaveLength(1);
  });

  it('still switches when the reader may not open the translation, and says no more about it', async () => {
    arabic = () => Promise.reject(new ApiResponseError('Page not found', 404, 'NOT_FOUND'));
    const container = await openEnglish('#event-catalogue');
    await pick(container, 'ar');
    expect((await opened(container, ARABIC)).hash).toBe('');
    await vi.waitFor(() => expect(container.querySelector('[data-site-not-found]')).not.toBeNull());
  });

  it('keeps the section of a page that has no translation', async () => {
    const untranslated = { en: 'webhooks', ar: null };
    const page = sitePage('en', 'webhooks', ['## Register', '## Verify', '## Event catalogue'], untranslated);
    mocks.getSitePage.mockResolvedValue(page);
    const container = await openEnglish('#event-catalogue');
    await pick(container, 'ar');
    expect((await opened(container, '/sites/docs/ar/webhooks')).hash).toBe('event-catalogue');
  });

  it('gives way to the reader changing their mind, or going elsewhere', async () => {
    let answer: (page: SitePage) => void = () => undefined;
    const answered = arabic();
    arabic = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    const container = await openEnglish('#event-catalogue');
    const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)));
    await pick(container, 'ar');
    await pick(container, 'en');
    await act(async () => answer(await answered));
    await settle();
    expect(container.router.state.location.pathname).toBe(ENGLISH);

    container.queryClient.clear();
    await pick(container, 'ar');
    await act(() => container.router.navigate({ href: '/sites/docs/other' }));
    await act(async () => answer(await answered));
    await settle();
    expect(container.router.state.location.pathname).toBe('/sites/docs/other');
  });

  /** Keeps the section module from arriving until the test says so. */
  function holdSectionModule() {
    let arrive: () => void = () => undefined;
    let fail: () => void = () => undefined;
    const gate = new Promise<void>((resolve, reject) => {
      arrive = resolve;
      fail = () => reject(new Error('Failed to fetch dynamically imported module'));
    });
    vi.doMock('@/lib/language-section', async (importActual) => {
      await gate;
      return importActual<typeof import('@/lib/language-section')>();
    });
    onTestFinished(() => {
      arrive();
      vi.doUnmock('@/lib/language-section');
    });
    return { arrive, fail };
  }

  it.each(['arrive', 'fail'] as const)('leaves the reader on the page they opened while the first download was slow to %s', async (outcome) => {
    const download = holdSectionModule();
    const container = await openEnglish('#event-catalogue');
    await pick(container, 'ar');
    await act(() => container.router.navigate({ href: '/sites/docs/other' }));
    await act(async () => {
      download[outcome]();
      await vi.dynamicImportSettled();
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(container.router.state.location.pathname).toBe('/sites/docs/other');
  });

  it('opens the section the reader scrolled to while the translation loaded', async () => {
    const page = await arabic();
    let answer: (page: SitePage) => void = () => undefined;
    arabic = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    const container = await openEnglish('#event-catalogue');
    await pick(container, 'ar');
    // The section the address names is now below the screen, and "Verify" is being read.
    const rects = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const top = this.id === 'event-catalogue' ? 5000 : 0;
      return { x: 0, y: top, top, bottom: top, left: 0, right: 0, width: 0, height: 0 } as DOMRect;
    });
    onTestFinished(() => rects.mockRestore());
    arabic = async () => page;
    await act(async () => answer(page));
    expect((await opened(container, ARABIC)).hash).toBe('التحقق');
  });

  it.each([
    ['fails', () => Promise.reject(new Error('Failed to fetch dynamically imported module'))],
    // Vite's helper resolves with nothing when a prefetch is running (lib/chunk-reload.ts).
    ['fails beside a prefetch', () => Promise.resolve(undefined)],
  ])('opens the top when the download %s', async (_name, load) => {
    const container = await openEnglish('#event-catalogue');
    vi.mocked(runOptionalLoad).mockImplementationOnce(load as never);
    await pick(container, 'ar');
    expect((await opened(container, ARABIC)).hash).toBe('');
  });

  it.each(['download', 'translation'])('opens the top after about a second when the %s is slow', async (slow) => {
    if (slow === 'download') holdSectionModule();
    else arabic = () => new Promise(() => undefined);
    const container = await openEnglish('#event-catalogue');
    await pick(container, 'ar');
    expect(container.router.state.location.pathname).toBe(ENGLISH);
    await act(async () => {
      await vi.waitFor(() => expect(container.router.state.location.pathname).toBe(decodeURIComponent(ARABIC)), { timeout: 2500 });
    });
    expect(container.router.state.location.hash).toBe('');
  });

  it('stays on the page when the reader picks its language again while the translation is opening', async () => {
    arabic = () => new Promise(() => undefined);
    const container = await openEnglish('#event-catalogue');
    await pick(container, 'ar');
    await act(async () => {
      await vi.waitFor(() => expect(container.router.state.location.pathname).toBe(decodeURIComponent(ARABIC)), { timeout: 2500 });
    });
    await pick(container, 'en');
    // At once, at the same address, section included.
    expect(container.router.state.location.href).toBe(`${ENGLISH}#event-catalogue`);
    await act(async () => {
      await vi.waitFor(() => expect(container.router.state.status).toBe('idle'));
    });
    expect(container.router.state.location.pathname).toBe(ENGLISH);
    expect(container.querySelector('#event-catalogue')).not.toBeNull();
  });

  it('does nothing when the reader picks the current language and no page is opening', async () => {
    const container = await openEnglish('#event-catalogue');
    const navigations: string[] = [];
    container.router.subscribe('onBeforeNavigate', ({ toLocation }) => navigations.push(toLocation.href));
    await pick(container, 'en');
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)));
    expect(navigations).toEqual([]);
    expect(container.router.state.location.href).toBe(`${ENGLISH}#event-catalogue`);
  });
});

describe('reader language and access', () => {
  it('migrates old client URLs without losing hashes and keeps prefixes during navigation', async () => {
    const container = await renderReader('/sites/docs/next/moved-page?lang=ar&tab=cli#install', '[data-site-not-found]');
    expect(container.router.state.location.href).toBe('/sites/docs/ar/next/moved-page?tab=cli#install');
    await act(async () => {
      await container.router.navigate({ href: '/sites/docs/ar/next/another' });
    });
    expect(container.router.state.location.href).toBe('/sites/docs/ar/next/another');
    expect(mocks.getSitePage).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { projectId: 'docs', path: 'next/another', language: 'ar', version: 'next' } }),
    );
  });

  it('switches language on a page with no known translation without leaving it or its version', async () => {
    const container = await renderReader('/sites/docs/next/moved-page?lang=ar', '[data-site-not-found]');
    await act(async () => container.querySelector<HTMLButtonElement>('[data-switch-language="en"]')?.click());
    await vi.waitFor(() => expect(container.router.state.location.href).toBe('/sites/docs/next/moved-page'));
  });

  it('reads the changelog in the site’s default Arabic, with UTC dates and no page count', async () => {
    // CI runs in UTC; a Riyadh clock (UTC+3) is where a local-time month moves on.
    vi.stubEnv('TZ', 'Asia/Riyadh');
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    // The stub only works where the worker's clock follows process.env.TZ
    // (Vitest's forks pool); fail loudly rather than pass in UTC.
    expect(new Date('2026-09-03T22:30:00.000Z').getDate()).toBe(4);
    mocks.getSite.mockResolvedValue({
      ...shell,
      languages: [
        { ...shell.languages[1], isDefault: true },
        { ...shell.languages[0], isDefault: false },
      ],
      activeVersion: 'main',
    });
    mocks.listChangelog.mockResolvedValue([
      // 22:30 UTC on 30 September is already October in Riyadh; the reader still files it under September.
      { version: 3, title: 'Release 3', date: '2026-09-30T22:30:00.000Z' },
      { version: 2, title: 'Release 2', date: '2026-08-01T00:00:00.000Z' },
    ]);
    const container = await renderReader('/sites/docs/changelog', 'article');
    expect(container.querySelector('main h1')?.textContent).toBe('سجل التغييرات');
    const months = [...container.querySelectorAll('main section h2')].map((heading) => heading.textContent);
    expect(months).toEqual([
      new Date(Date.UTC(2026, 8, 1)).toLocaleDateString('ar-u-nu-latn', { year: 'numeric', month: 'long', timeZone: 'UTC' }),
      expect.any(String),
    ]);
    expect(container.querySelector('#release-v3 time')?.getAttribute('dateTime')).toBe('2026-09-30T22:30:00.000Z');
    expect(container.querySelector('#release-v3')?.textContent).toBe('v3Release 3إصدار30 سبتمبر 2026');
  });

  it('keeps a reader on the changelog when they switch language there', async () => {
    mocks.listChangelog.mockResolvedValue([]);
    const container = await renderReader('/sites/docs/changelog?lang=ar', 'main h1');
    await act(async () => container.querySelector<HTMLButtonElement>('[data-switch-language="en"]')?.click());
    await vi.waitFor(() => expect(container.router.state.location.href).toBe('/sites/docs/changelog'));
  });

  it('states the current theme on the theme toggle', async () => {
    const container = await renderReader('/sites/docs/next/moved-page?lang=ar', '[data-site-not-found]');
    const toggle = container.querySelector('button[aria-label="الوضع الداكن"]');
    expect(toggle?.getAttribute('aria-pressed')).toBe('false');
  });

  it('shows the private site sign-in screen in its own name and the requested language', async () => {
    const gate = { projectId: 'docs', name: 'Acme', mode: 'READERS', language: { code: 'en', direction: 'LTR' }, config: null };
    mocks.getSite.mockRejectedValue(
      new ApiResponseError('site not found', 404, 'database:not_found', undefined, undefined, undefined, undefined, { reason: 'private', gate }),
    );
    const container = await renderReader('/sites/docs/guide?lang=ar', 'div');
    // The screen loads on demand: let the lazy chunk resolve and React commit it.
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    await vi.waitFor(() => expect(container.querySelector('h1')?.textContent).toBe('سجّل الدخول إلى Acme'));
    expect(container.querySelector('input[type="email"]')).not.toBeNull();
    expect(container.textContent).not.toContain('المحرر');
    // Readers sign in on the site itself; there is no detour through the dashboard.
    expect(container.querySelector('a[href="/sign-in"]')).toBeNull();
    expect(container.querySelector('[dir="rtl"]')).not.toBeNull();
  });

  it('keeps the not-published screen for a site that is not published', async () => {
    mocks.getSite.mockRejectedValue(
      new ApiResponseError('site not found', 404, 'database:not_found', undefined, undefined, undefined, undefined, { reason: 'not_published' }),
    );
    const container = await renderReader('/sites/docs/guide', 'h1');
    expect(container.querySelector('h1')?.textContent).toBe('Not published yet');
    expect(container.querySelector('a[href="/sign-in"]')).toBeNull();
  });

  it('says there is no site at an address the API does not know (or a taken-down site), not that it is unpublished', async () => {
    for (const details of [undefined, { reason: 'takedown' }]) {
      mocks.getSite.mockRejectedValue(
        new ApiResponseError('site not found', 404, 'database:not_found', undefined, undefined, undefined, undefined, details),
      );
      const container = await renderReader('/sites/joodpms', 'h1');
      expect(container.querySelector('h1')?.textContent).toBe('No site at this address');
      expect(container.textContent).not.toContain('editor');
    }
  });
});
