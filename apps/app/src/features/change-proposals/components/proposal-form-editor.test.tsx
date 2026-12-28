// @vitest-environment jsdom
/*
 * The form with the real editor. The form loads it lazily, so React first shows the
 * skeleton and then holds the editor back for up to 300 ms after it. By then useEditor has
 * destroyed the editor made for that render, and it makes another. React does not hold
 * anything back inside `act`, so this file does not use it.
 */
import type { Editor } from '@tiptap/core';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@nibleaf/i18n/react', () => {
  const t = (key: string) => key;
  return { useT: () => t, useLocale: () => ({ locale: 'en', t }) };
});
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn(), useBlocker: vi.fn() }));
vi.mock('@/components/project-settings/shared', () => ({ useConfirmSettingsDiscard: () => vi.fn() }));
vi.mock('@/hooks/api', () => ({ friendlyErrorMessage: (_t: unknown, _error: unknown, fallback: string) => fallback }));

// Loaded beforehand, as a cached or preloaded chunk is: the form's own `lazy` answers at once.
import '@/components/editor/tiptap-editor';
import { ProposalForm } from './proposal-form';

const initial = { title: 'Refunds', description: null, content: 'Refunds take 5 days.' };
const errors: unknown[] = [];
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  errors.length = 0;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  Element.prototype.scrollIntoView = vi.fn();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host, { onUncaughtError: (error) => errors.push(error) });
});
afterEach(() => {
  root.unmount();
  host.remove();
  vi.unstubAllGlobals();
});

// First: once the form's `lazy` has loaded, React holds nothing back.
it('opens with the page text in the editor, and sends what was typed there', async () => {
  const onSend = vi.fn().mockResolvedValue({ id: 'proposal-1' });
  root.render(
    <ProposalForm
      approvers={[{ value: 'mona', label: 'Mona' }]}
      cancel={<a href="/editor" />}
      direction="LTR"
      initial={initial}
      languageCode="en"
      onSend={onSend}
      projectId="site-1"
      withNote={false}
    />,
  );
  // The skeleton came first, so the editor is held back as it is in the browser.
  await vi.waitFor(() => expect(host.querySelector('[data-slot="skeleton"]')).not.toBeNull());
  await vi.waitFor(
    () => {
      expect(errors).toEqual([]);
      expect(host.querySelector('.ProseMirror')?.textContent).toBe(initial.content);
    },
    { timeout: 3000 },
  );
  const { editor } = host.querySelector('.ProseMirror') as HTMLElement & { editor: Editor };
  expect(editor.isDestroyed).toBe(false);
  editor.view.dispatch(editor.state.tr.insertText('Most ', 1));
  host.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();
  await vi.waitFor(() => expect(onSend).toHaveBeenCalledOnce());
  expect(onSend.mock.calls[0]?.[0]).toMatchObject({ content: 'Most Refunds take 5 days.', reviewerId: 'mona' });
  expect(errors).toEqual([]);
});

describe('an edit that turns a footnote into text', () => {
  const before = '[^a]: Counted from the invoice.';
  const dialog = () => document.querySelector('[data-slot="dialog-content"]');
  const press = (text: string) => {
    const found = [...(dialog() ?? document).querySelectorAll('button')].find((node) => node.textContent === text);
    if (!found) throw new Error(`No ${text}`);
    found.click();
  };
  const status = () => host.querySelector('[role="status"]')?.textContent ?? '';
  /** Open the form, and delete the `]` of the footnote's label. */
  const breakLabel = async () => {
    const onSend = vi.fn().mockResolvedValue({ id: 'proposal-1' });
    root.render(
      <ProposalForm
        approvers={[{ value: 'mona', label: 'Mona' }]}
        cancel={<a href="/editor" />}
        direction="LTR"
        initial={{ ...initial, content: `Refunds take 5 days.\n\n${before}\n` }}
        languageCode="en"
        onSend={onSend}
        projectId="site-1"
        withNote={false}
      />,
    );
    await vi.waitFor(() => expect(host.querySelector('.ProseMirror')?.textContent).toContain('Counted'), { timeout: 3000 });
    const { editor } = host.querySelector('.ProseMirror') as HTMLElement & { editor: Editor };
    const at = editor.state.doc.child(0).nodeSize + 1 + '[^a'.length;
    editor.view.dispatch(editor.state.tr.delete(at, at + 1));
    return { onSend, editor };
  };

  it('is shown for review before it is sent, when only sending saved the edit', async () => {
    const { onSend } = await breakLabel();
    press('proposals.send');
    await vi.waitFor(() => expect(dialog()?.textContent).toContain(before));
    expect(onSend).not.toHaveBeenCalled();
    press('editor.sourceRewrite.keep');
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(onSend).not.toHaveBeenCalled();
    press('proposals.send');
    await vi.waitFor(() => expect(onSend).toHaveBeenCalledOnce());
    expect(onSend.mock.calls[0]?.[0].content).toContain('\\[^a: Counted from the invoice.');
  });

  it('says so under the text, and once closed there it can be sent', async () => {
    const { onSend, editor } = await breakLabel();
    editor.view.dom.dispatchEvent(new FocusEvent('focus'));
    editor.view.dom.dispatchEvent(new FocusEvent('blur'));
    await vi.waitFor(() => expect(status()).toContain('editor.sourceRewrite.banner'));
    // The form keeps no history to open.
    press('editor.conflict.review');
    await vi.waitFor(() => expect(dialog()?.textContent).toContain(before));
    expect(dialog()?.textContent).not.toContain('editor.history.title');
    press('editor.sourceRewrite.keep');
    await vi.waitFor(() => expect(status()).toBe(''));
    press('proposals.send');
    await vi.waitFor(() => expect(onSend).toHaveBeenCalledOnce());
  });

  it('can be corrected in Markdown from the review, and then sent', async () => {
    const { onSend } = await breakLabel();
    press('proposals.send');
    await vi.waitFor(() => expect(dialog()?.textContent).toContain(before));
    press('editor.editSource');
    await vi.waitFor(() => expect(host.querySelector('textarea[placeholder="editor.markdownPlaceholder"]')).not.toBeNull());
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(host.querySelector('.ProseMirror')).toBeNull();
    press('proposals.send');
    await vi.waitFor(() => expect(onSend).toHaveBeenCalledOnce());
  });
});
