// @vitest-environment jsdom
/*
 * The form with the real editor. The form loads it lazily, so React first shows the
 * skeleton and then holds the editor back for up to 300 ms after it. By then useEditor has
 * destroyed the editor made for that render, and it makes another. React does not hold
 * anything back inside `act`, so this file does not use it.
 */
import type { Editor } from '@tiptap/core';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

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

// One case: once the form's `lazy` has loaded, React holds nothing back.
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
