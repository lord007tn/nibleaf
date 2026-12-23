// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiResponseError } from '@/hooks/api/client-helpers';
import type { SitePage, SiteShell } from '@/hooks/api/types';

const mocks = vi.hoisted(() => ({ getSite: vi.fn(), getSitePage: vi.fn(), consent: vi.fn(() => null) }));
vi.mock('@/functions/site', () => ({ getSiteFn: mocks.getSite, getSitePageFn: mocks.getSitePage, listSiteChangelogFn: vi.fn() }));
vi.mock('@/lib/site-redirects', () => ({ redirectIfConfigured: async () => undefined }));
vi.mock('@/lib/site-origin', () => ({ customDomainOrigin: () => null }));
vi.mock('@/providers/site-analytics-provider', () => ({
  SiteAnalyticsProvider: ({ children }: { children: unknown }) => children,
  useSiteAnalytics: () => ({ track: vi.fn() }),
}));
vi.mock('@/components/site/site-analytics-consent', () => ({ SiteAnalyticsConsent: mocks.consent, PrivacyChoicesLink: () => null }));

import { Route as SplatRoute } from './$';
import { Route as SiteRoute } from './route';

const PRODUCT = 'https://app.example.com';
const heading = (id: string, depth = 2) => ({ id, text: id, depth });
/** One page in two languages, each with its own address and section ids. */
const PAGES: Record<string, { path: string; title: string; headings: ReturnType<typeof heading>[] }> = {
  en: { path: 'install', title: 'Install', headings: [heading('requirements'), heading('first-run')] },
  ar: { path: 'التثبيت', title: 'التثبيت', headings: [heading('المتطلبات'), heading('التشغيل-الأول')] },
};
const OTHER = { path: 'billing', title: 'Billing', headings: [] };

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

const rootRoute = createRootRoute({ component: Outlet });
const siteRoute = SiteRoute.update({ id: '/sites/$projectId', path: '/sites/$projectId', getParentRoute: () => rootRoute } as never);
const splatRoute = SplatRoute.update({ id: '/$', path: '/$', getParentRoute: () => siteRoute } as never);
const routeTree = rootRoute.addChildren([siteRoute.addChildren([splatRoute])]);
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
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function open(url: string, ready = 'article h1') {
  window.history.replaceState(null, '', url);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [url] }),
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
    expect(postMessage.mock.calls).toEqual([[{ source: 'nibleaf-help', type: 'ready' }, PRODUCT]]);
  }, 30_000);

  it.each(['https://evil.example', null])(
    'nothing to a website that isn’t listed: %s',
    async (embedder) => {
      const postMessage = inFrameOf(embedder);
      await open('/sites/docs/install?embed=panel');
      const receivers = postMessage.mock.calls.map(([, origin]) => origin);
      expect(receivers).toEqual([window.location.origin, PRODUCT, 'https://other.example.com']);
      expect(receivers).not.toContain('*');
    },
    30_000,
  );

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
