// @vitest-environment jsdom
import { beginRevisionCheck } from '@nibleaf/design-system/lib/app-revision';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, lazyRouteComponent, Outlet, RouterProvider } from '@tanstack/react-router';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorPage } from '@/components/error-page';
import { reloadOnceOnChunkLoadFailure } from '@/lib/chunk-reload';
import { reloadDocument } from '@/lib/document-recovery';
import { api } from '@/services/api';
import { availableUpdate, DashboardUpdate } from './dashboard-update';

vi.mock('@/services/api-origin', () => ({ apiOrigin: () => 'https://app.example' }));

vi.mock('@/lib/document-recovery', async (original) => ({
  ...(await original<typeof import('@/lib/document-recovery')>()),
  reloadDocument: vi.fn(),
}));

describe('a confirmed dashboard update', () => {
  const dismissed = new Set(['second']);
  it('compares the build with the server and remembers each dismissed revision', () => {
    expect(availableUpdate('first', 'first', dismissed)).toBeNull();
    expect(availableUpdate('first', ' second ', dismissed)).toBeNull();
    expect(availableUpdate('first', 'third', dismissed)).toBe('third');
  });

  it.each(['', '  ', 'development', 'DEV', 'unknown', 'null', 'undefined', 'latest', '0000000'])('ignores %j on either side', (value) => {
    expect(availableUpdate(value, 'second', new Set())).toBeNull();
    expect(availableUpdate('first', value, dismissed)).toBeNull();
  });

  it('requires both revisions', () => {
    expect(availableUpdate(undefined, 'third', dismissed)).toBeNull();
    expect(availableUpdate('first', null, dismissed)).toBeNull();
  });
});

describe('dashboard reload notice', () => {
  let root: ReturnType<typeof createRoot>;
  let revision: string;
  const transport = vi.fn(async () => new Response(null, { headers: { 'x-nibleaf-revision': revision } }));
  const projects = (id: string) => new Response('[]', { headers: { 'x-nibleaf-app-revision': id } });
  const receive = (response: Response) =>
    act(async () => {
      transport.mockResolvedValueOnce(response);
      await api.app.projects.$get();
    });
  const mount = () =>
    act(async () =>
      root.render(
        <DashboardUpdate>
          <main>
            <input />
          </main>
        </DashboardUpdate>,
      ),
    );
  const failure = () =>
    act(async () => {
      window.dispatchEvent(new Event('vite:preloadError'));
    });
  const notice = () => document.querySelector('[role="status"]');

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    document.documentElement.dataset.revision = 'first';
    vi.stubGlobal('fetch', transport);
    vi.stubGlobal('scrollTo', vi.fn());
    revision = 'first';
    root = createRoot(document.body.appendChild(document.createElement('div')));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    beginRevisionCheck()('first');
    document.body.replaceChildren();
    window.history.replaceState(null, '', '/');
    delete document.documentElement.dataset.revision;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('checks sparingly, keeps unsaved text and focus on a chunk failure, and reloads only on click', async () => {
    await mount();
    const live = notice();
    expect(live?.textContent).toBe('');
    expect(transport).not.toHaveBeenCalled();
    const input = document.querySelector('input');
    if (!input) throw new Error('Missing draft input');
    input.value = 'draft';
    input.focus();
    document.dispatchEvent(new Event('visibilitychange'));
    expect(transport).not.toHaveBeenCalled();
    revision = 'deploy';
    await failure();
    await failure();
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport).toHaveBeenCalledWith('/health', expect.objectContaining({ cache: 'no-store', credentials: 'omit' }));
    expect(notice()?.textContent).toContain('Reload to use the updated version of Nibleaf.');
    expect(notice()).toBe(live);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('draft');
    expect(reloadDocument).not.toHaveBeenCalled();
    const reload = notice()?.querySelector('button');
    expect(reload?.textContent).toBe('Reload');
    await act(async () => reload?.click());
    expect(reloadDocument).toHaveBeenCalledOnce();
  });

  it('retries a failed lookup after a short gap, even within five minutes', async () => {
    const now = vi.spyOn(Date, 'now');
    await mount();
    transport.mockRejectedValueOnce(new TypeError('offline'));
    await failure();
    await failure();
    expect(transport).toHaveBeenCalledTimes(1);
    expect(notice()?.textContent).toBe('');
    now.mockReturnValue(Date.now() + 10_000);
    revision = 'recovered';
    await failure();
    expect(transport).toHaveBeenCalledTimes(2);
    expect(notice()?.textContent).toContain('Reload');
  });

  it.each([502, 503])('ignores a %i revision and retries on another failure', async (status) => {
    const now = vi.spyOn(Date, 'now');
    transport.mockResolvedValueOnce(new Response(null, { status, headers: { 'x-nibleaf-revision': 'unready' } }));
    await mount();
    await failure();
    expect(notice()?.textContent).toBe('');
    now.mockReturnValue(Date.now() + 10_000);
    revision = 'ready';
    await failure();
    expect(notice()?.textContent).toContain('Reload');
  });

  it('never polls on mount, screen return or idle time, and uses only a successful frontend header', async () => {
    vi.useFakeTimers();
    await mount();
    await act(async () => vi.advanceTimersByTimeAsync(3_600_000));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(transport).not.toHaveBeenCalled();
    await receive(new Response(null, { headers: { 'x-nibleaf-revision': 'backend' } }));
    await receive(new Response(null, { status: 503, headers: { 'x-nibleaf-app-revision': 'unready' } }));
    await receive(projects('development'));
    expect(notice()?.textContent).toBe('');
    await receive(projects('new'));
    expect(notice()?.textContent).toContain('Reload');
    await receive(new Response(null));
    expect(notice()?.textContent).toContain('Reload');
    await receive(projects('first'));
    expect(notice()?.textContent).toBe('');
    expect(transport).toHaveBeenCalledTimes(6);
    expect(transport).toHaveBeenCalledWith('https://app.example/api/app/projects', expect.anything());
  });

  it('keeps a pre-mount update when an older request finishes late', async () => {
    let finish!: (value: Response) => void;
    transport.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
    );
    const old = api.app.projects.$get();
    await receive(projects('new'));
    await mount();
    expect(notice()?.textContent).toContain('Reload');
    await act(async () => {
      finish(projects('first'));
      await old;
    });
    expect(notice()?.textContent).toContain('Reload');
  });

  it('honors dismissal until a different revision and restores keyboard focus', async () => {
    await mount();
    await receive(projects('second'));
    const close = notice()?.querySelector<HTMLButtonElement>('[aria-label="Close"]');
    close?.focus();
    await act(async () => close?.click());
    expect(document.activeElement).toBe(document.querySelector('main'));
    await receive(projects('second'));
    expect(notice()?.textContent).toBe('');
    await receive(projects('third'));
    expect(notice()?.textContent).toContain('Reload');
    expect(reloadDocument).not.toHaveBeenCalled();
  });

  async function navigateToBrokenRoute(fromSignIn = false) {
    reloadOnceOnChunkLoadFailure();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const rootRoute = createRootRoute({ component: Outlet });
    const signIn = createRoute({ getParentRoute: () => rootRoute, path: 'sign-in', component: () => <p>Sign in</p> });
    const broken = lazyRouteComponent(async () => {
      const error = new TypeError('Failed to fetch dynamically imported module: /assets/editor-old.js');
      window.dispatchEvent(Object.assign(new Event('vite:preloadError', { cancelable: true }), { payload: error }));
      throw error;
    });
    const app = createRoute({
      getParentRoute: () => rootRoute,
      path: 'app',
      component: fromSignIn
        ? broken
        : () => (
            <DashboardUpdate>
              <Outlet />
            </DashboardUpdate>
          ),
    });
    const editor = createRoute({ getParentRoute: () => app, path: 'editor', component: broken });
    const router = createRouter({
      routeTree: rootRoute.addChildren([signIn, app.addChildren([editor])]),
      context: {},
      defaultErrorComponent: ErrorPage,
      history: createMemoryHistory({ initialEntries: [fromSignIn ? '/sign-in' : '/app'] }),
    });
    await router.load();
    await act(async () => root.render(<RouterProvider router={router} />));
    const to = fromSignIn ? '/app' : '/app/editor';
    window.history.replaceState(null, '', to);
    await act(async () => {
      await router.navigate({ href: to });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it('recovers automatically when the dashboard script fails on entry from sign-in', async () => {
    await navigateToBrokenRoute(true);
    expect(transport).not.toHaveBeenCalled();
    expect(reloadDocument).toHaveBeenCalledOnce();
  });

  it('lets a person reload a failed screen even without a revision', async () => {
    delete document.documentElement.dataset.revision;
    await navigateToBrokenRoute();
    expect(transport).not.toHaveBeenCalled();
    expect(reloadDocument).not.toHaveBeenCalled();
    const button = document.querySelector('button');
    expect(button?.textContent).toBe('Reload');
    await act(async () => button?.click());
    expect(reloadDocument).toHaveBeenCalledOnce();
  });

  it('keeps a working reload button after dismissal on a failed screen', async () => {
    revision = 'after-deploy';
    await navigateToBrokenRoute();
    expect(document.querySelector('h1,pre')).toBeNull();
    const close = document.querySelector<HTMLButtonElement>('[aria-label="Close"]');
    close?.focus();
    await act(async () => close?.click());
    expect(document.querySelector('h1')).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
    expect(reloadDocument).not.toHaveBeenCalled();
    const button = document.querySelector('button');
    expect(button?.textContent).toBe('Reload');
    await act(async () => button?.click());
    expect(reloadDocument).toHaveBeenCalledOnce();
  });
});
