/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { computeAccessibleName, getRole, isInaccessible } from 'dom-accessibility-api';
import { act, type ReactNode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiResponseError } from '@/hooks/api/client-helpers';
import { pageHistoryKey } from '@/hooks/api/page-cache';
import type { Page } from '@/hooks/api/types';
import PageHistoryPanel from './page-history-panel';

const mocks = vi.hoisted(() => ({ restore: vi.fn(), compare: vi.fn(), history: vi.fn(), toast: vi.fn(), locale: 'en' }));
vi.mock('@nibleaf/i18n/react', () => ({ useLocale: () => ({ locale: mocks.locale, t: (key: string) => key }) }));
vi.mock('sonner', () => ({ toast: { success: mocks.toast } }));
// Primitive interaction contracts have their own tests; these tests exercise
// the panel's data, selection, precondition and restore/editor handoff.
vi.mock('@nibleaf/design-system/components/ui/sheet', () => ({
  Sheet: ({ children }: { children: ReactNode }) => children,
  SheetContent: ({ children, dir }: { children: ReactNode; dir: string }) => <div dir={dir}>{children}</div>,
  SheetHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SheetTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  SheetDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
}));
vi.mock('@nibleaf/design-system/components/ui/action-dialog', () => ({
  ActionDialog: ({
    open,
    onConfirm,
    errorMessage,
  }: {
    open: boolean;
    onConfirm: () => Promise<void>;
    errorMessage: (error: unknown) => string | undefined;
  }) => {
    const [error, setError] = useState<string>();
    return open ? (
      <>
        <button type="button" onClick={() => void onConfirm().catch((cause) => setError(errorMessage(cause)))}>
          confirm
        </button>
        {error ? <p role="alert">{error}</p> : null}
      </>
    ) : null;
  },
}));
vi.mock('@/hooks/api/page-history', () => ({
  pageHistoryQueryOptions: (...args: Parameters<typeof pageHistoryKey>) => ({
    queryKey: pageHistoryKey(...args),
    initialPageParam: undefined,
    queryFn: mocks.history,
    getNextPageParam: () => undefined,
  }),
  pageHistoryComparisonQueryOptions: (_project: string, _page: string, entry: unknown) => ({
    queryKey: ['compare', entry],
    enabled: Boolean(entry),
    queryFn: mocks.compare,
  }),
  restorePageHistory: mocks.restore,
}));

describe('page history panel', () => {
  let root: ReturnType<typeof createRoot>;
  let host: HTMLDivElement;
  let qc: QueryClient;
  const page = { id: 'page', title: 'Current', content: 'Current body', updatedAt: '2026-11-11T08:00:00.000Z' } as Page;
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.resetAllMocks();
    mocks.locale = 'en';
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    mocks.history.mockResolvedValue({
      entries: [
        {
          id: 'revision',
          source: 'revision',
          title: 'Saved',
          createdAt: '2026-11-10T08:00:00.000Z',
          contentBytes: 12,
          reason: 'autosave',
          author: 'Fictional editor',
          version: null,
        },
      ],
      next: null,
    });
    mocks.compare.mockResolvedValue({
      expectedUpdatedAt: '2026-11-11T09:00:00.000Z',
      title: { before: 'Saved', after: 'Current' },
      diff: {
        status: 'changed',
        lines: [
          { kind: 'removed', text: 'Old body' },
          { kind: 'added', text: 'Current body' },
        ],
      },
    });
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    qc.clear();
    host.remove();
  });
  const wait = async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
  };
  const click = async (text: string) => {
    const button = [...host.querySelectorAll('button')].find((node) => node.textContent === text);
    if (!button) throw new Error(`Missing ${text}`);
    await act(async () => button.click());
    await wait();
  };
  const render = async (canRestore = true, onRestored = vi.fn(), target = page) => {
    await act(async () =>
      root.render(
        <QueryClientProvider client={qc}>
          <PageHistoryPanel projectId="project" page={target} canRestore={canRestore} onClose={vi.fn()} onRestored={onRestored} />
        </QueryClientProvider>,
      ),
    );
    await wait();
  };
  it('says, in the accessibility tree, when a Trash restore could not bring back all history', async () => {
    mocks.history.mockResolvedValue({ entries: [], next: null, trimmedFromTrash: { kept: 2, total: 5, at: '2026-11-11T08:00:00.000Z' } });
    await render();
    const notice = host.querySelector('[data-testid="history-trimmed-from-trash"]');
    expect(notice).not.toBeNull();
    expect(getRole(notice as Element)).toBe('status');
    expect(isInaccessible(notice as Element)).toBe(false);
    expect(notice?.textContent).toContain('editor.history.trimmedFromTrash');
    // Shown above the list, even when no revision came back.
    expect(host.textContent).toContain('editor.history.empty');
    await click('editor.history.published');
    expect(host.querySelector('[data-testid="history-trimmed-from-trash"]')).toBeNull();
  });

  it('shows no notice when the history came back whole', async () => {
    await render();
    expect(host.textContent).toContain('Fictional editor');
    expect(host.textContent).toContain('editor.history.autosave');
    expect(host.querySelector('[data-testid="history-trimmed-from-trash"]')).toBeNull();
  });

  it('announces loading while the first list is pending without showing an empty history', async () => {
    let finish!: () => void;
    mocks.history.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve({ entries: [], next: null });
      }),
    );
    await render();
    expect(host.querySelector('[role="status"]')?.textContent).toBe('common.loading');
    expect(host.textContent).not.toContain('editor.history.empty');
    finish();
    await wait();
    expect(host.textContent).toContain('editor.history.empty');
    expect(host.textContent).not.toContain('common.loading');
  });

  it('shows author, size and a server diff, then restores with the compared revision and hands the response to the editor', async () => {
    const onRestored = vi.fn();
    mocks.restore.mockResolvedValue({ ...page, title: 'Saved', content: 'Old body', updatedAt: '2026-11-11T09:01:00.000Z' });
    await render(true, onRestored);
    expect(host.textContent).toContain('Fictional editor');
    await click('editor.history.compare');
    expect(host.textContent).toContain('Old body');
    const getByRole = (role: string, name: string) =>
      [...host.querySelectorAll('[role]')].find((element) => getRole(element) === role && computeAccessibleName(element) === name);
    expect(getByRole('group', 'editor.history.removed')?.textContent).toContain('Old body');
    expect(getByRole('group', 'editor.history.added')?.textContent).toContain('Current body');
    await click('editor.history.restore');
    await click('confirm');
    expect(mocks.restore).toHaveBeenCalledExactlyOnceWith('project', 'page', { source: 'revision', entryId: 'revision' }, '2026-11-11T09:00:00.000Z');
    expect(onRestored).toHaveBeenCalledWith(expect.objectContaining({ content: 'Old body', title: 'Saved' }));
  });
  it.each([
    ['ar', 'rtl', 'Guide', 'الدليل'],
    ['ur', 'rtl', 'رہنما', 'Guide'],
    ['en', 'ltr', 'الدليل', 'Guide'],
  ])('keeps markers in the interface direction and isolates mixed text in %s', async (locale, dir, before, after) => {
    mocks.locale = locale;
    mocks.compare.mockResolvedValueOnce({
      expectedUpdatedAt: page.updatedAt,
      title: { before, after },
      diff: {
        status: 'changed',
        lines: [
          { kind: 'same', text: '  same' },
          { kind: 'removed', text: before },
          { kind: 'added', text: after },
        ],
      },
    });
    await render();
    await click('editor.history.compare');
    const texts = [...host.querySelectorAll('section bdi')];
    expect(texts.map((node) => node.textContent)).toEqual([before, after, '  same', before, after]);
    expect(texts.map((node) => node.previousElementSibling?.textContent?.trim())).toEqual(['−', '+', '', '−', '+']);
    for (const node of texts) {
      expect(node.getAttribute('dir')).toBe('auto');
      expect(node.previousElementSibling?.closest('[dir]')?.getAttribute('dir')).toBe(dir);
    }
  });

  it.each(['revision', 'published'] as const)('shows the undo entry on immediate reopen after restoring a %s', async (source) => {
    mocks.restore.mockResolvedValueOnce(page);
    await render();
    if (source === 'published') {
      mocks.history.mockResolvedValueOnce({
        entries: [{ id: 'live', source, title: 'Published', createdAt: page.updatedAt, version: 1 }],
        next: null,
      });
      await click('editor.history.published');
    }
    await click('editor.history.compare');
    await click('editor.history.restore');
    await click('confirm');
    await act(async () => root.render(null));
    expect(mocks.restore).toHaveBeenCalledWith('project', page.id, expect.objectContaining({ source }), expect.any(String));
    expect(qc.getQueryState(pageHistoryKey('project', page.id, 'revision'))?.isInvalidated).toBe(true);
    if (source === 'published') expect(qc.getQueryState(pageHistoryKey('project', page.id, source))?.isInvalidated).toBe(false);
    mocks.history.mockResolvedValueOnce({
      entries: [{ id: 'undo', source: 'revision', title: 'Before restore', createdAt: page.updatedAt, reason: 'before-restore' }],
      next: null,
    });
    await render();
    expect(host.textContent).toContain('Before restore');
  });

  const conflict = async () => {
    mocks.restore.mockRejectedValueOnce(new ApiResponseError('Changed', 409, 'page:revision_conflict'));
    await click('editor.history.restore');
    await click('confirm');
  };
  const restoreDisabled = () => {
    const button = [...host.querySelectorAll('button')].find((node) => node.textContent?.includes('editor.history.restore'));
    return button?.getAttribute('aria-disabled') === 'true' || button?.disabled;
  };
  const newer = { expectedUpdatedAt: '2026-11-11T10:00:00.000Z', title: { before: 'Saved', after: 'Renamed' }, diff: { status: 'equal', lines: [] } };

  it.each(['PAGE', 'GROUP'] as const)('requires a new confirmation against the latest %s after a restore conflict', async (kind) => {
    const onRestored = vi.fn();
    const target = { ...page, kind };
    await render(true, onRestored, target);
    await click('editor.history.compare');
    let finishRefresh!: (result: typeof newer) => void;
    mocks.compare.mockReturnValueOnce(
      new Promise<typeof newer>((resolve) => {
        finishRefresh = resolve;
      }),
    );
    await conflict();
    expect(host.textContent).not.toContain('editor.conflict.body');
    expect(host.textContent).not.toContain('confirm');
    const alert = host.querySelector('section [role="alert"]');
    expect(alert?.textContent).toBe('editor.history.restoreConflict');
    expect(isInaccessible(alert as Element)).toBe(false);
    expect(restoreDisabled()).toBe(true);
    expect(mocks.compare).toHaveBeenCalledTimes(2);
    expect(mocks.history).toHaveBeenCalledTimes(1);
    expect(qc.getQueryState(pageHistoryKey('project', page.id, 'revision'))?.isInvalidated).toBe(false);
    finishRefresh(newer);
    await wait();
    expect(host.textContent).toContain('Renamed');
    expect(mocks.restore).toHaveBeenCalledTimes(1);
    expect(onRestored).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
    mocks.restore.mockResolvedValueOnce(target);
    await click('editor.history.restore');
    expect(mocks.restore).toHaveBeenCalledTimes(1);
    await click('confirm');
    expect(mocks.restore).toHaveBeenLastCalledWith('project', page.id, { source: 'revision', entryId: 'revision' }, newer.expectedUpdatedAt);
    expect(onRestored).toHaveBeenCalledExactlyOnceWith(target);
  });

  it('blocks the stale comparison after a failed refresh until Retry loads the new draft', async () => {
    await render();
    await click('editor.history.compare');
    mocks.compare.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(newer);
    await conflict();
    expect(restoreDisabled()).toBe(true);
    expect(host.textContent).toContain('editor.history.error');
    await click('common.retry');
    expect(host.textContent).toContain('Renamed');
    expect(restoreDisabled()).toBe(false);
    expect(mocks.restore).toHaveBeenCalledTimes(1);
  });

  it('keeps Restore disabled if the refreshed draft already matches the selected entry', async () => {
    await render();
    await click('editor.history.compare');
    mocks.compare.mockResolvedValueOnce({ ...newer, title: { before: 'Saved', after: 'Saved' } });
    await conflict();
    expect(host.textContent).toContain('editor.history.noChanges');
    expect(restoreDisabled()).toBe(true);
    expect(mocks.restore).toHaveBeenCalledTimes(1);
  });

  it('keeps other conflicts in the confirmation without refreshing the comparison', async () => {
    mocks.restore.mockRejectedValueOnce(new ApiResponseError('Address taken', 409, 'page:address_conflict'));
    await render();
    await click('editor.history.compare');
    await click('editor.history.restore');
    await click('confirm');
    expect(host.textContent).toContain('confirm');
    expect(host.textContent).not.toContain('editor.history.restoreConflict');
    expect(mocks.compare).toHaveBeenCalledTimes(1);
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('explains why a former page body cannot be restored to a group', async () => {
    const onRestored = vi.fn();
    mocks.restore.mockRejectedValueOnce(new ApiResponseError('Rejected', 422, 'page:group_restore_content'));
    await render(true, onRestored, { ...page, kind: 'GROUP', content: '' });
    await click('editor.history.compare');
    expect(host.textContent).toContain('Old body');
    await click('editor.history.restore');
    await click('confirm');
    expect(host.querySelector('[role=alert]')?.textContent).toBe('editor.history.groupRestoreContent');
    expect(onRestored).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('keeps the before-restore and published labels on groups', async () => {
    const entry = { title: 'Saved', createdAt: page.updatedAt, contentBytes: 12 };
    mocks.history
      .mockResolvedValueOnce({ entries: [{ ...entry, id: 'undo', source: 'revision', reason: 'before-restore' }], next: null })
      .mockResolvedValueOnce({ entries: [{ ...entry, id: 'live', source: 'published', version: 1 }], next: null });
    await render(true, vi.fn(), { ...page, kind: 'GROUP' });
    expect(host.textContent).toContain('editor.history.beforeRestore');
    await click('editor.history.published');
    expect(host.textContent).toContain('editor.history.version');
  });

  it('restores a group by its own id and confirms the restored title', async () => {
    const group = { ...page, id: 'group', kind: 'GROUP' as const };
    const restored = { ...group, title: 'Saved' };
    const onRestored = vi.fn();
    mocks.restore.mockResolvedValue(restored);
    await render(true, onRestored, group);
    expect(host.textContent).not.toContain('editor.history.autosave');
    await click('editor.history.compare');
    await click('editor.history.restore');
    await click('confirm');
    expect(mocks.restore).toHaveBeenCalledExactlyOnceWith(
      'project',
      'group',
      { source: 'revision', entryId: 'revision' },
      '2026-11-11T09:00:00.000Z',
    );
    expect(onRestored).toHaveBeenCalledWith(restored);
    expect(mocks.toast).toHaveBeenCalledWith('editor.trash.restored');
  });

  it.each([
    ['PAGE', 'editor.history.tooLarge', 'editor.history.viewOnly'],
    ['GROUP', 'publishes.tooLarge', 'access.viewOnly.title'],
  ] as const)('shows the comparison limit and prevents a viewer from restoring a %s', async (kind, limit, notice) => {
    mocks.compare.mockResolvedValue({
      expectedUpdatedAt: page.updatedAt,
      title: { before: 'Saved', after: 'Current' },
      diff: { status: 'too-large', limit: 'bytes' },
    });
    await render(false, vi.fn(), { ...page, kind });
    await click('editor.history.compare');
    expect(host.textContent).toContain(limit);
    expect(restoreDisabled()).toBe(true);
    expect(host.textContent).toContain(notice);
    expect(mocks.restore).not.toHaveBeenCalled();
  });
  it('shows an empty state when history has no entries', async () => {
    mocks.history.mockResolvedValue({ entries: [], next: null });
    await render();
    expect(host.querySelector('[data-slot="empty-state"]')?.textContent).toContain('editor.history.empty');
  });
});
