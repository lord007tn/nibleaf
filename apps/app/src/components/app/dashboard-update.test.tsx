// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorPage } from '@/components/error-page';
import { reloadOnceOnChunkLoadFailure } from '@/lib/chunk-reload';
import { reloadDocument } from '@/lib/document-recovery';
import { availableUpdate, DashboardUpdate, useUnknownEntry } from './dashboard-update';

vi.mock('@/lib/document-recovery', async (original) => ({
  ...(await original<typeof import('@/lib/document-recovery')>()),
  reloadDocument: vi.fn(),
}));
vi.mock('@tanstack/react-router', () => ({ useRouter: () => ({ options: { context: {} } }) }));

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

function Sheet() {
  const target = useUnknownEntry(true);
  return <div data-sheet="" ref={target} />;
}

describe('dashboard reload notice', () => {
  let root: ReturnType<typeof createRoot>;
  let revision: string;
  const health = vi.fn(async () => new Response(null, { headers: { 'x-nibleaf-revision': revision } }));
  const mount = (sheet = false) =>
    act(async () =>
      root.render(
        <DashboardUpdate>
          <input />
          {sheet && <Sheet />}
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
    vi.stubGlobal('__NIBLEAF_REVISION__', 'first');
    vi.stubGlobal('fetch', health);
    revision = 'first';
    root = createRoot(document.body.appendChild(document.createElement('div')));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('checks sparingly, keeps unsaved text and focus on a chunk failure, and reloads only on click', async () => {
    await mount();
    expect(notice()).toBeNull();
    const input = document.querySelector('input');
    if (!input) throw new Error('Missing draft input');
    input.value = 'draft';
    input.focus();
    document.dispatchEvent(new Event('visibilitychange'));
    expect(health).toHaveBeenCalledTimes(1);
    revision = 'deploy';
    await failure();
    expect(notice()?.textContent).toContain('Reload to use the updated version of Nibleaf.');
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('draft');
    expect(reloadDocument).not.toHaveBeenCalled();
    const reload = notice()?.querySelector('button');
    expect(reload?.textContent).toBe('Reload');
    await act(async () => reload?.click());
    expect(reloadDocument).toHaveBeenCalledOnce();
  });

  it('moves the same notice into the active sheet and honors dismissal until a different revision', async () => {
    const now = vi.spyOn(Date, 'now');
    await mount();
    revision = 'second';
    await mount(true);
    expect(document.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(notice()?.closest('[data-sheet]')).toBeTruthy();
    await mount();
    await act(async () => notice()?.querySelector<HTMLButtonElement>('[aria-label="Dismiss"]')?.click());
    now.mockReturnValue(Date.now() + 300_000);
    await failure();
    expect(notice()).toBeNull();
    revision = 'third';
    now.mockReturnValue(Date.now() + 300_000);
    await failure();
    expect(notice()).toBeTruthy();
    expect(reloadDocument).not.toHaveBeenCalled();
  });

  it('never infers an update from a failed import or an unavailable server', async () => {
    await mount();
    health.mockRejectedValueOnce(new TypeError('offline'));
    await failure();
    expect(notice()).toBeNull();
    expect(reloadDocument).not.toHaveBeenCalled();
  });

  it('does not contact health in a development build', async () => {
    vi.stubGlobal('__NIBLEAF_REVISION__', 'development');
    await mount();
    await failure();
    expect(health).not.toHaveBeenCalled();
    expect(notice()).toBeNull();
  });

  it('replaces the failed route with one reload notice after confirming the server changed', async () => {
    await mount();
    window.history.replaceState(null, '', '/app/projects/p1');
    reloadOnceOnChunkLoadFailure();
    revision = 'after-deploy';
    const error = new TypeError('Failed to fetch dynamically imported module: /assets/editor-old.js');
    await act(async () => {
      window.dispatchEvent(Object.assign(new Event('vite:preloadError'), { payload: error }));
    });
    await act(async () =>
      root.render(
        <DashboardUpdate>
          <ErrorPage error={error} reset={vi.fn()} />
        </DashboardUpdate>,
      ),
    );
    expect(document.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(document.querySelector('h1, pre')).toBeNull();
    expect(document.querySelector('button')?.textContent).toBe('Reload');
    expect(reloadDocument).not.toHaveBeenCalled();
  });
});
