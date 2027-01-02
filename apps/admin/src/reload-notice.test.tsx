// @vitest-environment jsdom
import { createMemoryHistory, createRoute, lazyRouteComponent, RouterProvider } from '@tanstack/react-router';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getRouter } from './router';

vi.mock('@/styles.css?url', () => ({ default: '/assets/admin.css' }));
vi.mock('@nibleaf/i18n', () => ({ isRtl: () => false, translateFn: (key: string) => key }));
vi.mock('@nibleaf/i18n/react', () => {
  const t = (key: string) => key;
  return { useT: () => t, useLocale: () => ({ locale: 'en', t }) };
});
vi.mock('@nibleaf/design-system/components/ui/sonner', () => ({ Toaster: () => null }));
vi.mock('./routeTree.gen', async () => {
  const { Route } = await import('./routes/__root');
  const form = createRoute({
    getParentRoute: () => Route,
    path: '/',
    component: () => (
      <main>
        <input />
      </main>
    ),
  });
  const broken = createRoute({
    getParentRoute: () => Route,
    path: 'sites',
    component: lazyRouteComponent(async () => {
      const error = new TypeError('Failed to fetch dynamically imported module: /assets/sites-old.js');
      window.dispatchEvent(Object.assign(new Event('vite:preloadError', { cancelable: true }), { payload: error }));
      throw error;
    }),
  });
  return { routeTree: Route.addChildren([form, broken]) };
});

let root: Root;
let revision: string;
const health = vi.fn(async () => new Response(null, { headers: { 'x-nibleaf-revision': revision } }));
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal('fetch', health);
  revision = 'original';
  document.documentElement.dataset.revision = revision;
  root = createRoot(document);
});
afterEach(async () => {
  await act(async () => root.unmount());
  sessionStorage.clear();
  delete document.documentElement.dataset.revision;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

async function open(path: string) {
  const router = getRouter();
  router.update({ ...router.options, history: createMemoryHistory({ initialEntries: [path] }) });
  await router.load();
  await act(async () => root.render(<RouterProvider router={router} />));
  return router;
}

it('checks the admin origin without credentials and preserves operator input through a deploy', async () => {
  await open('/');
  expect(health).not.toHaveBeenCalled();
  const input = document.querySelector('input');
  if (!input) throw new Error('Missing form');
  input.value = 'draft';
  input.focus();
  revision = 'deployed';
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(health).toHaveBeenCalledWith('/health', expect.objectContaining({ credentials: 'omit', cache: 'no-store' }));
  expect(document.querySelector('[data-reload-notice]')?.textContent).toContain('dashboard.update');
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe('draft');
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="deploy.close"]')?.click());
  expect(document.querySelector('[data-reload-notice]')).toBeNull();
  expect(document.activeElement).toBe(document.querySelector('main'));
});

it.each(['entry', 'navigation'])('offers one manual reload for a missing route on %s', async (when) => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  if (when === 'entry') {
    delete document.documentElement.dataset.revision;
    await open('/sites');
  } else {
    const router = await open('/');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(health).toHaveBeenCalledTimes(1);
    revision = 'new-build';
    await act(async () => {
      await router.navigate({ href: '/sites' });
    });
  }
  expect(Object.keys(sessionStorage).some((key) => key.startsWith('tanstack_router_reload:'))).toBe(false);
  expect([...document.querySelectorAll('button')].filter((button) => button.textContent === 'dashboard.reload')).toHaveLength(1);
  if (when === 'navigation') {
    expect(document.querySelector('[data-reload-notice]')).not.toBeNull();
    expect(document.body.textContent).not.toContain('error.unexpected');
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="deploy.close"]')?.click());
    expect(document.querySelector('button')?.textContent).toBe('dashboard.reload');
  }
  expect(document.querySelector('[data-main-content]')?.textContent).toContain('error.unexpected');
});
