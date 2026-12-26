/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SourceRewriteNotice } from './source-rewrite-notice';
import type { RewrittenPart } from './source-splice';

vi.mock('@nibleaf/i18n/react', () => ({ useT: () => (key: string) => key }));

const PARTS: RewrittenPart[] = [
  { before: '* One\n* Two', after: '- One\n- Two' },
  { before: '[docs]: /docs', after: '' },
];

describe('source rewrite notice', () => {
  let root: ReturnType<typeof createRoot>;
  let host: HTMLDivElement;
  const onOpenHistory = vi.fn();
  const onEditSource = vi.fn();
  const writeText = vi.fn(async () => undefined);
  // Loaded on demand in the app; loading it here is not what is timed.
  beforeAll(() => import('./source-rewrite-dialog'));
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
      },
    );
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.clearAllMocks();
  });

  const render = (parts: readonly RewrittenPart[]) =>
    act(async () => root.render(<SourceRewriteNotice onEditSource={onEditSource} onOpenHistory={onOpenHistory} parts={parts} />));
  const dialog = () => document.querySelector('[data-slot="dialog-content"]');
  const click = async (text: string) => {
    const button = [...document.querySelectorAll('button')].find((node) => node.textContent === text);
    if (!button) throw new Error(`No ${text}`);
    await act(async () => button.click());
  };
  const review = async () => {
    await click('editor.conflict.review');
    await act(async () => {
      await vi.waitFor(() => expect(dialog()).not.toBeNull());
    });
  };

  it('says nothing until a save changes something, then says it in a region that was already there, outside the page flow', async () => {
    await render([]);
    const region = host.querySelector('[role="status"]');
    expect(region?.textContent).toBe('');
    expect(region?.classList.contains('absolute')).toBe(true);
    // Placed from the end of the text, so above whatever is under it, and not from the end of the screen.
    expect(region?.parentElement?.classList.contains('relative')).toBe(true);
    expect(region?.parentElement?.parentElement).toBe(host);
    await render(PARTS);
    expect(host.querySelector('[role="status"]')).toBe(region);
    expect(region?.textContent).toContain('editor.sourceRewrite.banner');
    await render([]);
    expect(region?.textContent).toBe('');
  });

  it('shows the original and saved Markdown of each part, left to right, and copies the original', async () => {
    await render(PARTS);
    await review();
    const diffs = [...(dialog()?.querySelectorAll('[dir="ltr"]') ?? [])];
    expect(diffs.map((diff) => [...diff.children].map((line) => [line.getAttribute('aria-label'), line.querySelector('bdi')?.textContent]))).toEqual([
      [
        ['editor.history.removed', '* One'],
        ['editor.history.removed', '* Two'],
        ['editor.history.added', '- One'],
        ['editor.history.added', '- Two'],
      ],
      [['editor.history.removed', '[docs]: /docs']],
    ]);
    await click('editor.sourceRewrite.copy');
    expect(writeText).toHaveBeenCalledWith('* One\n* Two');
  });

  it('says when the original could not be copied, to everyone', async () => {
    writeText.mockRejectedValueOnce(new Error('denied'));
    await render(PARTS);
    await review();
    await click('editor.sourceRewrite.copy');
    const button = dialog()?.querySelector('[data-slot="copy-button"]');
    expect(button?.getAttribute('data-state')).toBe('failed');
    expect(button?.nextElementSibling?.textContent).toBe('settings.apiKeys.copyFailed');
    expect(button?.querySelector('.lucide-x')).not.toBeNull();
  });

  it('shows the Markdown in monospace in every language', async () => {
    await render(PARTS);
    await review();
    // An Arabic page gives every element the Arabic font, so it must be on the text itself.
    for (const text of dialog()?.querySelectorAll('[dir="ltr"] [role="group"] > *') ?? []) expect(text.classList.contains('font-mono')).toBe(true);
  });

  it('keeps showing what it was opened with when a save changes the parts', async () => {
    await render(PARTS);
    await review();
    await render([]);
    expect(dialog()?.textContent).toContain('* One');
  });

  it('lists five parts, then the rest on request', async () => {
    await render(Array.from({ length: 7 }, (_, index) => ({ before: `_${index}_`, after: `*${index}*` })));
    await review();
    expect(dialog()?.querySelectorAll('[dir="ltr"]')).toHaveLength(5);
    await click('editor.sourceRewrite.more');
    expect(dialog()?.querySelectorAll('[dir="ltr"]')).toHaveLength(7);
    expect(dialog()?.textContent).not.toContain('editor.sourceRewrite.more');
  });

  it('offers only the original of a part too large to compare', async () => {
    const before = Array.from({ length: 3000 }, (_, line) => `* ${line}`).join('\n');
    await render([{ before, after: before.replaceAll('*', '-') }]);
    await review();
    expect(dialog()?.querySelector('[dir="ltr"]')).toBeNull();
    expect(dialog()?.textContent).not.toContain('editor.history.tooLarge');
    await click('editor.sourceRewrite.copy');
    expect(writeText).toHaveBeenCalledWith(before);
  });

  it('closes without a review, for later saves too', async () => {
    await render(PARTS);
    const close = host.querySelector<HTMLButtonElement>('button[aria-label="editor.fix.dismiss"]');
    await act(async () => close?.click());
    expect(host.querySelector('[role="status"]')?.textContent).toBe('');
    await render([{ before: '_a_', after: '*a*' }]);
    expect(host.querySelector('[role="status"]')?.textContent).toBe('');
    expect(dialog()).toBeNull();
  });

  it('"Keep changes" closes the review and hides the notice, for later saves too', async () => {
    await render(PARTS);
    await review();
    await click('editor.sourceRewrite.keep');
    await render([{ before: '_a_', after: '*a*' }]);
    expect(host.querySelector('[role="status"]')?.textContent).toBe('');
  });

  it.each([
    ['editor.history.title', onOpenHistory],
    ['editor.editSource', onEditSource],
  ])('%s closes the review before it opens, so dialogs never stack', async (label, action) => {
    await render(PARTS);
    await review();
    await click(label);
    expect(action).toHaveBeenCalledOnce();
    await act(async () => {
      await vi.waitFor(() => expect(dialog()).toBeNull());
    });
  });
});
