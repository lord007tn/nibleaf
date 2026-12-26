/** @vitest-environment jsdom */
import type { PageTranslationStatus, TranslationChanges } from '@nibleaf/shared/translation-freshness';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiResponseError } from '@/hooks/api/client-helpers';
import TranslationReviewPanel from './translation-review-panel';
import { TranslationStatusBar } from './translation-status-bar';

const mocks = vi.hoisted(() => ({ changes: vi.fn(), review: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock('@nibleaf/i18n/react', () => ({ useLocale: () => ({ locale: 'en', t: (key: string) => key }), useT: () => (key: string) => key }));
vi.mock('sonner', () => ({ toast: { success: mocks.success, error: mocks.error } }));
// The sheet's own behaviour is tested with the design system.
vi.mock('@nibleaf/design-system/components/ui/sheet', () => ({
  Sheet: ({ children }: { children: ReactNode }) => children,
  SheetContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SheetHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SheetTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
}));
// The real hooks, so the refusal's refetch is the app's own; only the requests are fake.
vi.mock('@/services/api', () => ({
  api: {
    app: {
      projects: {
        ':projectId': {
          pages: { ':id': { translation: { changes: { $get: mocks.changes }, review: { $post: mocks.review } } } },
        },
      },
    },
  },
}));
vi.mock('@/hooks/api/client-helpers', async (original) => ({
  ...(await original<typeof import('@/hooks/api/client-helpers')>()),
  getData: async (value: unknown) => value,
  mutateData: async (value: unknown) => value,
}));

const none = { removed: [], added: [], more: 0 };
const changed: TranslationChanges = {
  sourcePageId: 'english',
  sourceHash: 'a'.repeat(32),
  title: null,
  description: null,
  diff: {
    status: 'changed',
    hunks: [
      {
        heading: 'Backups',
        lines: [
          { kind: 'removed', text: 'Kept for 7 days.' },
          { kind: 'added', text: 'Kept for 14 days.' },
        ],
      },
    ],
  },
  highlights: { numbers: { removed: ['7'], added: ['14'], more: 0 }, labels: none, code: none, links: { ...none, added: ['/new'], more: 2 } },
};
const outdated = {
  state: 'outdated',
  source: { id: 'english', label: 'English', direction: 'LTR' },
  review: { decision: 'reviewed', reviewedAt: '2026-12-01T10:00:00.000Z', reviewedBy: 'Fictional editor' },
} as const satisfies PageTranslationStatus;

let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
let client: QueryClient;
const onClose = vi.fn();
const onOpenSource = vi.fn();

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  mocks.changes.mockResolvedValue(changed);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  host.remove();
});
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
const render = async (translation: Parameters<typeof TranslationReviewPanel>[0]['translation'] = outdated, canReview = true) => {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <TranslationReviewPanel
          canReview={canReview}
          onClose={onClose}
          onOpenSource={onOpenSource}
          pageId="arabic"
          projectId="site"
          translation={translation}
        />
      </QueryClientProvider>,
    ),
  );
  await settle();
};
const button = (name: string) => {
  const found = [...host.querySelectorAll('button')].find((node) => node.textContent?.includes(name));
  if (!found) throw new Error(`Missing ${name}`);
  return found;
};
const isDisabled = (node: HTMLButtonElement) => node.disabled || node.getAttribute('aria-disabled') === 'true';
const click = async (name: string) => {
  await act(async () => button(name).click());
  await settle();
};
const text = () => host.textContent ?? '';

describe('TranslationReviewPanel', () => {
  it('shows what to check and the changed passages, in the source language’s direction', async () => {
    await render({ ...outdated, source: { ...outdated.source, direction: 'RTL' } });
    expect(text()).toContain('editor.translation.reviewedBy');
    expect([...host.querySelectorAll('dt')].map((node) => node.textContent)).toEqual(['editor.translation.numbers', 'editor.translation.links']);
    const values = [...host.querySelectorAll('dd bdi')];
    expect(values.map((node) => [node.textContent, node.getAttribute('dir')])).toEqual([
      ['7', 'rtl'],
      ['14', 'rtl'],
      // An address reads left to right in every language.
      ['/new', 'ltr'],
    ]);
    expect(text()).toContain('editor.translation.more');
    expect(text()).toContain('Backups');
    const lines = [...host.querySelectorAll('[role="group"][aria-label]')];
    expect(lines.map((node) => [node.getAttribute('aria-label'), node.textContent])).toEqual([
      ['editor.history.removed', '− Kept for 7 days.'],
      ['editor.history.added', '+ Kept for 14 days.'],
    ]);
    expect(lines[0]?.parentElement?.getAttribute('dir')).toBe('rtl');
    await click('editor.translation.openSource');
    expect(onOpenSource).toHaveBeenCalledWith('english');
  });

  it.each([
    ['editor.translation.markReviewed', 'reviewed'],
    ['editor.translation.markIntentional', 'intentional'],
  ])('%s sends the version it displayed, then closes', async (name, decision) => {
    mocks.review.mockResolvedValue({ ...outdated, state: 'current' });
    await render();
    await click(name);
    expect(mocks.review).toHaveBeenCalledExactlyOnceWith({
      param: { projectId: 'site', id: 'arabic' },
      json: { decision, sourcePageId: 'english', expectedSourceHash: 'a'.repeat(32) },
    });
    expect(onClose).toHaveBeenCalledOnce();
    expect(mocks.success).toHaveBeenCalledOnce();
  });

  it('puts the button with a hint first, so its hint never opens over the other when they stack', async () => {
    await render();
    const [first, second] = [button('editor.translation.markIntentional'), button('editor.translation.markReviewed')];
    expect(first.compareDocumentPosition(second)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    // In the order they are read, whatever the width.
    expect(first.parentElement).toBe(second.parentElement);
    expect(first.parentElement?.className).not.toContain('reverse');
  });

  it('server-confirmed: when the source changed meanwhile, shows the new changes and does not send again', async () => {
    mocks.review.mockRejectedValueOnce(
      new ApiResponseError('changed', 409, 'database:conflict', undefined, undefined, undefined, undefined, { reason: 'source_changed' }),
    );
    await render();
    mocks.changes.mockResolvedValue({ ...changed, sourceHash: 'b'.repeat(32) });
    await click('editor.translation.markReviewed');
    expect(mocks.review).toHaveBeenCalledOnce();
    expect(mocks.changes).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('editor.translation.sourceChanged');
    expect(onClose).not.toHaveBeenCalled();
    expect(mocks.error).not.toHaveBeenCalled();

    mocks.review.mockResolvedValue({ ...outdated, state: 'current' });
    await click('editor.translation.markReviewed');
    expect(mocks.review.mock.calls[1]?.[0].json.expectedSourceHash).toBe('b'.repeat(32));
  });

  it('shows a Viewer the changes, and says why they cannot mark', async () => {
    await render(outdated, false);
    expect(text()).toContain('Kept for 14 days.');
    for (const name of ['editor.translation.markReviewed', 'editor.translation.markIntentional']) {
      expect(isDisabled(button(name))).toBe(true);
      await click(name);
    }
    expect(text()).toContain('editor.translation.viewOnly');
    expect(mocks.review).not.toHaveBeenCalled();
  });

  it.each([
    ['no-baseline', 'editor.translation.noBaseline'],
    ['equal', 'editor.translation.unchanged'],
    ['too-large', 'editor.history.tooLarge'],
  ] as const)('explains %s, and still lets a person decide', async (status, message) => {
    mocks.changes.mockResolvedValue({ ...changed, diff: { status }, highlights: null });
    await render();
    expect(text()).toContain(message);
    expect(isDisabled(button('editor.translation.markReviewed'))).toBe(false);
  });

  it('says tracking started without claiming a review', async () => {
    await render({ ...outdated, state: 'current', review: { decision: 'baseline', reviewedAt: '2026-12-01T10:00:00.000Z', reviewedBy: null } });
    expect(text()).toContain('editor.translation.trackedSince');
    expect(text()).not.toContain('editor.translation.reviewedOn');
    expect(text()).not.toContain('editor.translation.reviewedBy');
  });

  it('offers a retry when the changes fail to load, and marks nothing meanwhile', async () => {
    mocks.changes.mockRejectedValueOnce(new Error('offline'));
    await render();
    expect(isDisabled(button('editor.translation.markReviewed'))).toBe(true);
    await click('error.tryAgain');
    expect(text()).toContain('Kept for 14 days.');
  });
});

describe('TranslationStatusBar', () => {
  const bar = async (translation: PageTranslationStatus | undefined, canReview = true) => {
    await act(async () => root.render(<TranslationStatusBar canReview={canReview} onReview={onClose} translation={translation} />));
    return host.querySelector('[data-testid="translation-status-bar"]');
  };

  it('announces an out-of-date page to everyone, and opens its changes', async () => {
    const shown = await bar(outdated, false);
    expect(shown?.getAttribute('role')).toBe('status');
    await click('editor.translation.seeChanges');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('mentions a page nobody reviewed quietly, and only to people who can review it', async () => {
    const unreviewed: PageTranslationStatus = { ...outdated, state: 'unreviewed', review: null };
    const shown = await bar(unreviewed);
    expect(shown?.getAttribute('role')).toBeNull();
    expect(shown?.textContent).toContain('editor.translation.unreviewedBar');
    expect(await bar(unreviewed, false)).toBeNull();
  });

  it.each([
    ['up to date', { ...outdated, state: 'current' }],
    ['source', { state: 'source', source: null, review: null }],
    ['not linked', { state: 'unlinked', source: null, review: null }],
    ['loading or failed', undefined],
  ] as const)('shows nothing when the page is %s', async (_name, translation) => {
    expect(await bar(translation)).toBeNull();
  });
});
