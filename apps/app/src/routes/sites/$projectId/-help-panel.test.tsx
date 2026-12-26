// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type AnyRoute, createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiResponseError } from '@/hooks/api/client-helpers';
import type { SitePage, SiteShell } from '@/hooks/api/types';

const mocks = vi.hoisted(() => ({ getSite: vi.fn(), getSitePage: vi.fn(), consent: vi.fn(() => null) }));
vi.mock('@/functions/site', () => ({ getSiteFn: mocks.getSite, getSitePageFn: mocks.getSitePage, listSiteChangelogFn: vi.fn() }));
vi.mock('@/lib/site-origin', () => ({ customDomainOrigin: () => null }));
vi.mock('@/providers/site-analytics-provider', () => ({
  SiteAnalyticsProvider: ({ children }: { children: unknown }) => children,
  useSiteAnalytics: () => ({ track: vi.fn() }),
}));
vi.mock('@/components/site/site-analytics-consent', () => ({ SiteAnalyticsConsent: mocks.consent, PrivacyChoicesLink: () => null }));

import { ErrorPage } from '@/components/error-page';
import { helpPanelDocumentSite } from '@/lib/help-panel-guard';
import { Route as RealRootRoute } from '@/routes/__root';
import { Route as SplatRoute } from './$';
import { Route as SiteHomeRoute } from './index';
import { Route as SiteRoute } from './route';

const PRODUCT = 'https://app.example.com';
const heading = (id: string, depth = 2) => ({ id, text: id, depth });
/** One page in two languages, each with its own address and section ids. */
const PAGES: Record<string, { path: string; title: string; headings: ReturnType<typeof heading>[] }> = {
  en: { path: 'install', title: 'Install', headings: [heading('requirements'), heading('first-run')] },
  ar: { path: 'التثبيت', title: 'التثبيت', headings: [heading('المتطلبات'), heading('التشغيل-الأول')] },
};
const OTHER = { path: 'billing', title: 'Billing', headings: [] };

const APP = window.location.origin;
/** Rules a site's own Admin can save: every kind of place one can lead. */
const REDIRECTS: Record<string, string> = {
  '/to-sign-in': `${APP}/sign-in`,
  '/to-app': `${APP}/app`,
  '/to-other-site': `${APP}/sites/other/install?embed=panel`,
  '/to-own-site': `${APP}/sites/docs/billing?v=2#terms`,
  '/to-look-alike': `${APP}/sites/docs-2/billing`,
  '/to-elsewhere': 'https://elsewhere.example/page',
  '/to-billing': '/billing',
};

const shell = (activeLanguage: string): SiteShell =>
  ({
    project: {
      id: 'docs',
      name: 'Acme docs',
      slug: 'docs',
      description: null,
      primaryDomain: null,
      config: {
        visibility: 'public',
        navbar: { ctaLabel: 'Book a demo', ctaUrl: '/demo', tabs: [{ label: 'Guides', href: '/guides' }] },
        footer: { copyright: '© Acme' },
        banner: { enabled: true, content: 'We moved' },
        addons: { helpPanel: { allowedOrigins: [PRODUCT, 'https://other.example.com'] } },
        redirects: Object.entries(REDIRECTS).map(([from, to]) => ({ from, to })),
      },
    },
    nav: [{ id: 'p', kind: 'PAGE', title: 'Install', path: 'install', icon: null, tag: null, children: [] }],
    languages: [
      { code: 'en', label: 'English', direction: 'LTR', isDefault: true },
      { code: 'ar', label: 'العربية', direction: 'RTL', isDefault: false },
    ],
    versions: [{ id: 'v', name: 'main', slug: 'main', isDefault: true }],
    activeLanguage,
    activeVersion: 'main',
    languageConfig: null,
    version: 1,
    generatedAt: '2026-11-01T00:00:00.000Z',
  }) as unknown as SiteShell;

/** The published page API: a path in another language answers in the language that has it. */
const page = (path: string, language = 'en'): SitePage => {
  const decoded = decodeURIComponent(path);
  if (decoded === 'broken') throw new Error('The API answered 500.');
  if (REDIRECTS[`/${decoded}`]) throw new ApiResponseError('Page not found.', 404, 'not_found');
  const activeLanguage = Object.keys(PAGES).find((code) => PAGES[code]?.path === decoded) ?? 'en';
  const found = decoded === OTHER.path ? OTHER : PAGES[activeLanguage === language ? language : activeLanguage];
  if (!found) throw new Error(path);
  return {
    project: shell(activeLanguage).project,
    page: {
      ...found,
      id: `${activeLanguage}-${found.path}`,
      createdAt: '2026-10-17T00:00:00.000Z',
      updatedAt: '2026-10-17T00:00:00.000Z',
      description: null,
      excerpt: '',
      icon: null,
      content: `${found.headings.map((item) => `## ${item.id}\n\nText.`).join('\n\n')}\n\n[Billing](/sites/docs/billing) [Elsewhere](https://elsewhere.example)\n`,
      config: null,
    },
    activeLanguage,
    activeVersion: 'main',
    versions: shell(activeLanguage).versions,
    languageConfig: null,
    languages: Object.entries(PAGES).map(([code, item]) => ({ code, isDefault: code === 'en', path: found === OTHER ? null : item.path })),
    breadcrumbs: [],
    prev: null,
    next: null,
  } as unknown as SitePage;
};

/** The app's real root guard, around stand-ins for the pages no frame may show. */
const rootRoute = createRootRoute({ component: Outlet, beforeLoad: RealRootRoute.options.beforeLoad as never }) as unknown as AnyRoute;
const FOREIGN = 'data-foreign-page';
const foreignRoutes = ['/', '/sign-in', '/app', '/oauth/consent'].map((path) =>
  createRoute({ getParentRoute: () => rootRoute, path, component: () => <p {...{ [FOREIGN]: path }} /> }),
);
const siteRoute = SiteRoute.update({ id: '/sites/$projectId', path: '/sites/$projectId', getParentRoute: () => rootRoute } as never);
const splatRoute = SplatRoute.update({ id: '/$', path: '/$', getParentRoute: () => siteRoute } as never);
const homeRoute = SiteHomeRoute.update({ id: '/', path: '/', getParentRoute: () => siteRoute } as never);
const routeTree = rootRoute.addChildren([...foreignRoutes, siteRoute.addChildren([homeRoute, splatRoute])]);
let root: Root | undefined;
let container: HTMLElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Element.prototype.getAnimations = vi.fn(() => []);
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  );
  localStorage.clear();
  mocks.getSite.mockImplementation(async ({ data }: { data: { language?: string } }) => shell(data.language ?? 'en'));
  mocks.getSitePage.mockImplementation(async ({ data }: { data: { path: string; language?: string } }) => page(data.path, data.language));
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function open(url: string, ready = 'article h1') {
  window.history.replaceState(null, '', url);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree,
    context: { queryClient, panelSite: helpPanelDocumentSite() },
    history: createMemoryHistory({ initialEntries: [url] }),
    defaultErrorComponent: ErrorPage,
    defaultNotFoundComponent: () => <p {...{ [FOREIGN]: 'not found' }} />,
    Wrap: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(<RouterProvider router={router} />));
  await vi.waitFor(() => expect(container.querySelector(ready)).not.toBeNull(), { timeout: 15_000 });
  return router;
}

/** Puts the page in a frame of `embedder` and collects what it tells it. */
function inFrameOf(embedder: string | null) {
  const postMessage = vi.fn();
  vi.stubGlobal('parent', { postMessage });
  vi.spyOn(document, 'referrer', 'get').mockReturnValue(embedder ? `${embedder}/` : '');
  return postMessage;
}

describe('the reader in a help panel', () => {
  it('is the article with a slim header, and none of the site’s own chrome', async () => {
    await open('/sites/docs/install?embed=panel');
    expect(container.querySelector('article h1')?.textContent).toBe('Install');
    const header = container.querySelector('header');
    expect(header?.textContent).toContain('Acme docs');
    expect(header?.querySelector('button')?.getAttribute('aria-label')).toBeTruthy();
    expect(container.querySelector('[data-theme-region="footer"], [data-theme-region="tabs"], [data-theme-region="sidebar"]')).toBeNull();
    for (const text of ['Book a demo', 'We moved', '© Acme', 'العربية']) expect(container.textContent).not.toContain(text);
    // The component that loads a site's Google Analytics or Plausible never runs here.
    expect(mocks.consent).not.toHaveBeenCalled();
  }, 30_000);

  it('is the ordinary reader without exactly that parameter', async () => {
    await open('/sites/docs/install?embed=1');
    expect(container.textContent).toContain('Book a demo');
    expect(mocks.consent).toHaveBeenCalled();
  }, 30_000);

  it('stays a panel from page to page, and drops the section', async () => {
    const router = await open('/sites/docs/install?embed=panel&section=first-run');
    await act(async () => router.navigate({ href: '/sites/docs/billing' } as never));
    await vi.waitFor(() => expect(container.querySelector('article h1')?.textContent).toBe('Billing'));
    expect(router.state.location.search).toEqual({ embed: 'panel' });
    expect(container.textContent).not.toContain('Book a demo');
  }, 30_000);

  it('never adds the panel’s parameter to an ordinary reader’s links', async () => {
    const router = await open('/sites/docs/install');
    await act(async () => router.navigate({ href: '/sites/docs/billing' } as never));
    expect(router.state.location.href).toBe('/sites/docs/billing');
  }, 30_000);

  it('opens the docs site at the same page, without the panel’s parameters', async () => {
    await open('/sites/docs/install?embed=panel&section=first-run#first-run');
    const link = container.querySelector<HTMLAnchorElement>('header a[target="_blank"]');
    link?.focus();
    expect(link?.href).toBe(`${window.location.origin}/sites/docs/install#first-run`);
  }, 30_000);

  it('copies a clean section address', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
    await open('/sites/docs/install?embed=panel');
    const button = await vi.waitFor(() => {
      const found = container.querySelector<HTMLButtonElement>('.reader-section-link');
      if (!found) throw new Error('no section link yet');
      return found;
    });
    await act(async () => button.click());
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/sites/docs/install#requirements`);
  }, 30_000);

  it('sends links out of the docs to a new tab, and keeps the rest', async () => {
    await open('/sites/docs/install?embed=panel');
    const link = (text: string) => [...container.querySelectorAll<HTMLAnchorElement>('article a')].find((item) => item.textContent?.includes(text));
    const stop = (event: Event) => event.preventDefault();
    window.addEventListener('click', stop);
    await act(async () => link('Elsewhere')?.click());
    expect(link('Elsewhere')?.target).toBe('_blank');
    expect(link('Billing')?.target ?? '').toBe('');
    window.removeEventListener('click', stop);
  }, 30_000);
});

/** The addresses the router loaded as documents, so that their own headers decide about the frame. */
function documentLoads(router: Awaited<ReturnType<typeof open>>) {
  const loads: unknown[] = [];
  const navigate = router.navigate;
  router.navigate = (async (options: { reloadDocument?: boolean; href?: string }) => {
    if (options.reloadDocument || /^https?:/.test(options.href ?? '')) loads.push(options.href);
    else await navigate(options as never);
  }) as never;
  return loads;
}

/** The first missing page imports the redirect rules' module. */
const SLOW_IMPORT = { timeout: 15_000 };

describe('a page the panel may not show', () => {
  /** Nothing but the page that was open, and nothing asked about another site. */
  const expectOnlyInstall = () => {
    expect(container.querySelector(`[${FOREIGN}]`)).toBeNull();
    expect(container.querySelector('article h1')?.textContent).toBe('Install');
    expect(mocks.getSite.mock.calls.every(([{ data }]) => data.projectId === 'docs')).toBe(true);
    expect(mocks.getSitePage.mock.calls.every(([{ data }]) => data.projectId === 'docs')).toBe(true);
  };

  it.each([
    ['the sign-in page', 'to-sign-in', `${APP}/sign-in`],
    ['the dashboard', 'to-app', `${APP}/app`],
    ['another site, itself in panel mode', 'to-other-site', `${APP}/sites/other/install?embed=panel`],
    ['this site by its full address, still in panel mode', 'to-own-site', `${APP}/sites/docs/billing?v=2&embed=panel#terms`],
    ['a site whose id only starts like this one’s', 'to-look-alike', `${APP}/sites/docs-2/billing`],
    ['another website', 'to-elsewhere', 'https://elsewhere.example/page'],
  ])(
    'is loaded as a document when a redirect rule leads to %s',
    async (_name, from, to) => {
      const router = await open('/sites/docs/install?embed=panel');
      const loads = documentLoads(router);
      // Not awaited: a navigation that ends in a document load never settles.
      await act(async () => void router.navigate({ href: `/sites/docs/${from}` } as never));
      await vi.waitFor(() => expect(loads).toHaveLength(1), SLOW_IMPORT);
      // The router turns this origin's own address into its path.
      expect(new URL(String(loads[0]), APP).href).toBe(to);
      expectOnlyInstall();
    },
    30_000,
  );

  it('stays in the panel when a rule leads to another page of the docs', async () => {
    const router = await open('/sites/docs/install?embed=panel');
    const loads = documentLoads(router);
    await act(async () => router.navigate({ href: '/sites/docs/to-billing' } as never));
    await vi.waitFor(() => expect(container.querySelector('article h1')?.textContent).toBe('Billing'), SLOW_IMPORT);
    expect(loads).toEqual([]);
    expect(router.state.location.search).toEqual({ embed: 'panel' });
  }, 30_000);

  it.each([
    ['/sign-in', '/sign-in'],
    ['/app', '/app'],
    ['/oauth/consent?client=1', '/oauth/consent?client=1'],
    ['/', '/'],
    ['/no-such-page', '/no-such-page'],
    ['/sites/other/install?embed=panel', '/sites/other/install?embed=panel'],
    // A browser takes the same address with a fragment for a jump, not a load.
    ['/sign-in#form', '/sign-in'],
  ])(
    'is loaded as a document however the router gets to %s',
    async (href, loaded) => {
      const router = await open('/sites/docs/install?embed=panel');
      const loads = documentLoads(router);
      // What a link, a redirect, Back and code that writes the history all end in.
      await act(async () => router.history.push(href));
      await vi.waitFor(() => expect(loads).toEqual([loaded]));
      expectOnlyInstall();
      await act(async () => void router.navigate({ href } as never));
      await vi.waitFor(() => expect(loads).toEqual([loaded, loaded]));
      expectOnlyInstall();
    },
    30_000,
  );

  it('is never where a language choice leads: going back to the open page keeps the panel', async () => {
    const router = await open('/sites/docs/install?embed=panel&section=first-run#first-run');
    const loads = documentLoads(router);
    const settled = router.state.resolvedLocation?.href;
    expect(settled).toBe('/sites/docs/install?embed=panel&section=first-run#first-run');
    // A translation that never finishes opening…
    const answer = mocks.getSitePage.getMockImplementation();
    mocks.getSitePage.mockImplementation(({ data }) => (data.path === 'billing' ? new Promise(() => undefined) : answer?.({ data })));
    await act(async () => void router.navigate({ href: '/sites/docs/billing' } as never));
    expect(router.state.location.href).toBe('/sites/docs/billing?embed=panel');
    // …and what the reader's language menu then does (route.tsx, changeLanguage).
    await act(async () => void router.navigate({ href: settled } as never));
    await vi.waitFor(() => expect(router.state.status).toBe('idle'));
    expect(router.state.location.href).toBe(settled);
    expect(loads).toEqual([]);
    expectOnlyInstall();
    // The panel has no such menu itself: the product chooses the language.
    expect(container.querySelector('header [aria-haspopup="menu"], header select')).toBeNull();
  }, 30_000);

  it('includes this site outside panel mode', async () => {
    const router = await open('/sites/docs/install?embed=panel');
    const loads = documentLoads(router);
    await act(async () => router.history.push('/sites/docs/billing'));
    await vi.waitFor(() => expect(loads).toEqual(['/sites/docs/billing']));
    expectOnlyInstall();
  }, 30_000);

  it('is not loaded by a preload', async () => {
    const router = await open('/sites/docs/install?embed=panel');
    const loads = documentLoads(router);
    await act(async () => void (await router.preloadRoute({ href: '/sign-in' } as never)));
    expect(loads).toEqual([]);
    expectOnlyInstall();
  }, 30_000);

  it('is a document for the ordinary reader too when a rule gives a full address', async () => {
    const router = await open('/sites/docs/install');
    const loads = documentLoads(router);
    await act(async () => void router.navigate({ href: '/sites/docs/to-sign-in' } as never));
    await vi.waitFor(() => expect(loads).toEqual(['/sign-in']), SLOW_IMPORT);
    expect(container.querySelector(`[${FOREIGN}]`)).toBeNull();
  }, 30_000);

  it('gets no panel parameter from the ordinary reader', async () => {
    const router = await open('/sites/docs/install');
    const loads = documentLoads(router);
    await act(async () => void router.navigate({ href: '/sites/docs/to-own-site' } as never));
    await vi.waitFor(() => expect(loads).toEqual(['/sites/docs/billing?v=2#terms']), SLOW_IMPORT);
  }, 30_000);

  it.each([
    ['/sites/docs/broken?embed=panel', '/sites/docs?embed=panel'],
    ['/sites/docs/broken', '/'],
  ])(
    'is not where “Back home” leads when %s fails',
    async (url, home) => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      await open(url, 'h1');
      const links = [...container.querySelectorAll('a')].filter((item) => item.textContent === 'Back home');
      expect(links.map((item) => item.getAttribute('href'))).toEqual([home]);
    },
    30_000,
  );

  it('changes nothing for the ordinary reader', async () => {
    const router = await open('/sites/docs/install');
    const loads = documentLoads(router);
    await act(async () => router.navigate({ href: '/sign-in' } as never));
    await vi.waitFor(() => expect(container.querySelector(`[${FOREIGN}="/sign-in"]`)).not.toBeNull());
    expect(loads).toEqual([]);
  }, 30_000);
});

describe('section and language', () => {
  it.each([
    ['the language’s own page and section', '/sites/docs/ar/install?embed=panel&section=first-run', 'التثبيت', 'التشغيل-الأول'],
    [
      'its section on a page already translated',
      `/sites/docs/ar/${encodeURIComponent('التثبيت')}?embed=panel&section=requirements`,
      'التثبيت',
      'المتطلبات',
    ],
    ['the page’s top for a section nobody has', '/sites/docs/ar/install?embed=panel&section=gone', 'التثبيت', ''],
    ['the same page when it has the section', '/sites/docs/install?embed=panel&section=first-run#first-run', 'Install', 'first-run'],
  ])(
    'opens %s',
    async (_name, url, title, hash) => {
      const router = await open(url);
      await vi.waitFor(() => expect(container.querySelector('article h1')?.textContent).toBe(title));
      expect(decodeURIComponent(router.state.location.hash)).toBe(hash);
      expect(router.state.location.search).toMatchObject({ embed: 'panel' });
    },
    30_000,
  );
});

describe('what it tells the product', () => {
  it('only the listed website it is in, only that it is ready', async () => {
    const postMessage = inFrameOf(PRODUCT);
    await open('/sites/docs/install?embed=panel');
    expect(postMessage.mock.calls).toEqual([[{ source: 'nibleaf-help', type: 'ready', dir: 'ltr' }, PRODUCT]]);
  }, 30_000);

  it('which way the docs read, so its close button stays off their name', async () => {
    const postMessage = inFrameOf(PRODUCT);
    await open(`/sites/docs/ar/${encodeURIComponent('التثبيت')}?embed=panel`);
    expect(postMessage.mock.calls).toEqual([[{ source: 'nibleaf-help', type: 'ready', dir: 'rtl' }, PRODUCT]]);
  }, 30_000);

  it('only the listed websites, by name, when the browser doesn’t say where it is', async () => {
    const postMessage = inFrameOf(null);
    await open('/sites/docs/install?embed=panel');
    expect(postMessage.mock.calls.map(([, origin]) => origin)).toEqual([window.location.origin, PRODUCT, 'https://other.example.com']);
  }, 30_000);

  it('nothing, and shows no docs, in a website that isn’t listed', async () => {
    const postMessage = inFrameOf('https://evil.example');
    await open('/sites/docs/install?embed=panel', 'a[target="_blank"]');
    expect(container.querySelector('article')).toBeNull();
    expect(postMessage).not.toHaveBeenCalled();
  }, 30_000);

  it('asks to close on Escape, but not while something else is open', async () => {
    const postMessage = inFrameOf(PRODUCT);
    await open('/sites/docs/install?embed=panel');
    postMessage.mockClear();
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.append(dialog);
    const pressEscape = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    pressEscape();
    expect(postMessage).not.toHaveBeenCalled();
    dialog.remove();
    pressEscape();
    expect(postMessage).toHaveBeenCalledWith({ source: 'nibleaf-help', type: 'close' }, PRODUCT);
  }, 30_000);
});

describe('a panel that is already open', () => {
  type Config = NonNullable<SiteShell['project']['config']>;
  /** From now on the site answers with this change, as after an Admin saved it. */
  const change = (config: Partial<Config>, rest: Partial<SiteShell> = {}) =>
    mocks.getSite.mockImplementation(async ({ data }: { data: { language?: string } }) => {
      const site = shell(data.language ?? 'en');
      return { ...site, ...rest, project: { ...site.project, config: { ...site.project.config, ...config } } };
    });
  const expectOnlyLink = () =>
    vi.waitFor(() => {
      expect(container.querySelector('article, header, main')).toBeNull();
      expect(container.querySelectorAll('a[target="_blank"]')).toHaveLength(1);
    });
  const changes: [string, () => void][] = [
    ['the site is private', () => change({ visibility: 'private' })],
    ['the site is private and its reader is signed in', () => change({ visibility: 'private' }, { signedIn: true })],
    ['the add-on is off', () => change({ addons: {} })],
    ['the last website is removed', () => change({ addons: { helpPanel: { allowedOrigins: [] } } } as Partial<Config>)],
    ['this website is removed', () => change({ addons: { helpPanel: { allowedOrigins: ['https://other.example.com'] } } } as Partial<Config>)],
  ];

  it.each(changes)(
    'shows no other page once %s',
    async (_name, apply) => {
      inFrameOf(PRODUCT);
      const router = await open('/sites/docs/install?embed=panel');
      apply();
      await act(async () => router.navigate({ href: '/sites/docs/billing' } as never));
      await expectOnlyLink();
      expect(container.textContent).not.toContain('Billing');
    },
    30_000,
  );

  const refuse = (status: number) => () => {
    mocks.getSite.mockRejectedValue(new ApiResponseError('No.', status, 'no'));
  };
  it.each([...changes, ['the site is gone', refuse(404)] as [string, () => void]])(
    'stops within a minute, with nobody touching it, once %s',
    async (_name, apply) => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      inFrameOf(PRODUCT);
      await open('/sites/docs/install?embed=panel');
      apply();
      await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
      await expectOnlyLink();
    },
    30_000,
  );

  it.each([
    ['nothing changed', () => undefined],
    ['the site doesn’t answer', () => void mocks.getSite.mockRejectedValue(new Error('offline'))],
    ['it asked too often', refuse(429)],
  ])(
    'keeps the page when %s',
    async (_name, apply) => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      inFrameOf(PRODUCT);
      await open('/sites/docs/install?embed=panel');
      const asked = mocks.getSite.mock.calls.length;
      apply();
      await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
      expect(mocks.getSite.mock.calls.length).toBeGreaterThan(asked);
      expect(container.querySelector('article h1')?.textContent).toBe('Install');
    },
    30_000,
  );
});

describe('a private site', () => {
  it('shows only a link to the docs site: no content, no sign-in', async () => {
    const refused = new ApiResponseError('Site not found.', 404, 'not_found', undefined, undefined, undefined, undefined, { reason: 'private' });
    mocks.getSite.mockRejectedValue(refused);
    mocks.getSitePage.mockRejectedValue(refused);
    await open('/sites/docs/install?embed=panel&lang=ar', 'a[target="_blank"]');
    expect(container.querySelector('input, form, button, article')).toBeNull();
    expect(container.querySelectorAll('a')).toHaveLength(1);
    expect(container.querySelector('[dir="rtl"]')).not.toBeNull();
  }, 30_000);
});
