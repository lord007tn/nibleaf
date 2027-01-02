/** @vitest-environment jsdom */
/**
 * Page-switch safety for the Markdown-controlled TipTap editor: an empty `value`
 * must always clear the document, and re-seeding must never bounce the previous
 * document back through `onChange` (that is how a new page inherited the
 * previous page's body in production).
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Editor } from '@tiptap/core';
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@nibleaf/i18n/react', () => ({ useT: () => (key: string) => key }));

import { TiptapEditor } from './tiptap-editor';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const roots: Array<{ root: ReturnType<typeof createRoot>; container: HTMLElement }> = [];

/** Floating menus (bubble menu, drag handle) rely on browser APIs jsdom lacks. */
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(async () => {
  for (const { root, container } of roots.splice(0)) {
    await act(async () => root.unmount());
    container.remove();
  }
});

/** Seeding is deferred to a microtask — let it settle inside `act`. */
const settle = () =>
  act(async () => {
    await Promise.resolve();
  });

const mount = async (element: React.ReactElement) => {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push({ root, container });
  await act(async () => root.render(element));
  // Seeding is deferred to a microtask — let it settle.
  await settle();
  return { root, container, prose: () => container.querySelector('.ProseMirror') };
};

describe('TiptapEditor', () => {
  // content-blocks.css styles these blocks for the editor and the published
  // page alike (AUTH-26); src/content-blocks.test.tsx pins the reader's half.
  it('renders tables, code blocks and task lists with the markup the shared content stylesheet styles', async () => {
    const fence = '```';
    const value = [
      '| Step | Owner |',
      '| --- | --- |',
      '| Create a key | Admin |',
      '',
      `${fence}bash`,
      'npx tidewater verify',
      fence,
      '',
      '- [x] Booked',
      '- [ ] Rotated',
    ].join('\n');
    // Read-only: the floating menus need layout APIs jsdom lacks.
    const { prose } = await mount(<TiptapEditor editable={false} value={value} onChange={vi.fn()} />);
    await act(async () => {
      await vi.waitFor(() => expect(prose()?.querySelector('table'), prose()?.innerHTML).not.toBeNull());
    });
    const root = prose();
    expect(root?.classList.contains('nibleaf-content')).toBe(true);
    expect(root?.querySelector('.tableWrapper > table th')?.textContent).toBe('Step');
    expect(root?.querySelector('pre[data-language="bash"] > code')?.textContent).toBe('npx tidewater verify');
    expect(root?.querySelectorAll('ul[data-type="taskList"] > li > label > input[type="checkbox"]')).toHaveLength(2);
  });

  it.each(['ltr', 'rtl'] as const)('hides the count pill while a table bubble is open at 390px in %s, then restores it', async (dir) => {
    const style = document.createElement('style');
    style.textContent = readFileSync(resolve('src/components/editor/tiptap.css'), 'utf8');
    document.head.append(style);
    const previousWidth = window.innerWidth;
    vi.stubGlobal('innerWidth', 390);
    const rect = new DOMRect(0, 0, 100, 20);
    Range.prototype.getBoundingClientRect = () => rect;
    Range.prototype.getClientRects = () => Object.assign([rect], { item: () => rect });
    try {
      const { container, prose } = await mount(<TiptapEditor dir={dir} value={'Before\n\n| Name |\n| --- |\n| Ada |'} onChange={vi.fn()} />);
      await act(async () => {
        await vi.waitFor(() => expect(prose()?.querySelector('table'), prose()?.innerHTML).not.toBeNull());
      });
      const count = container.querySelector('.pl-editor-word-count');
      const element = prose() as HTMLElement & { editor: Editor };
      const editor = element.editor;
      expect(count).not.toBeNull();
      if (!count) throw new Error('Expected the editor word count');
      await act(async () => {
        editor.commands.setTextSelection(1);
      });
      await act(async () => {
        await vi.waitFor(() => expect(container.querySelector('[data-editor-bubble-menu]')).toBeNull());
      });
      expect(getComputedStyle(count).visibility).toBe('visible');
      await act(async () => {
        editor.commands.setTextSelection(12);
      });
      expect(editor.isActive('table')).toBe(true);
      await act(async () => {
        await vi.waitFor(() => expect(container.querySelector('[data-editor-bubble-menu]')).not.toBeNull());
      });
      expect(container.querySelector('[aria-label="editor.table.alignCenter"]')).not.toBeNull();
      expect(container.querySelector('.pl-editor:has([data-editor-bubble-menu]) .pl-editor-word-count')).toBe(count);
      expect(getComputedStyle(count).visibility).toBe('hidden');
      await act(async () => {
        editor.commands.setTextSelection(1);
      });
      await act(async () => {
        await vi.waitFor(() => expect(container.querySelector('[data-editor-bubble-menu]')).toBeNull());
      });
      expect(getComputedStyle(count).visibility).toBe('visible');
    } finally {
      style.remove();
      vi.stubGlobal('innerWidth', previousWidth);
    }
  });
  it('renders rich text as a document workspace with an accessible shadcn toolbar', async () => {
    const onChange = vi.fn();
    const { container, prose } = await mount(
      <TiptapEditor
        dir="rtl"
        lang="ar"
        onChange={onChange}
        titleSlot={<input aria-label="Document title" defaultValue="عنوان المستند" />}
        value="English text داخل مستند عربي"
        variant="wysiwyg"
      />,
    );

    const editor = container.querySelector('[data-editor-variant="wysiwyg"]');
    const page = container.querySelector('.pl-document-page');
    expect(editor?.getAttribute('lang')).toBe('ar');
    expect(container.querySelector('[role="toolbar"]')).not.toBeNull();
    expect(page?.querySelector('[aria-label="Document title"]')).not.toBeNull();
    expect(page?.contains(prose())).toBe(true);
    expect(prose()?.getAttribute('dir')).toBe('rtl');
    // The first English letter makes this mixed paragraph LTR inside the RTL page.
    expect(prose()?.querySelector('p')?.getAttribute('dir')).toBe('ltr');
  });

  it('renders a read-only page for Viewers: not editable, and no editing toolbar or menus', async () => {
    const onChange = vi.fn();
    const { container, prose } = await mount(<TiptapEditor editable={false} onChange={onChange} value="Read me" variant="wysiwyg" />);
    expect(prose()?.textContent).toContain('Read me');
    expect(prose()?.getAttribute('contenteditable')).toBe('false');
    expect(container.querySelector('[role="toolbar"]')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('mounts with the given markdown', async () => {
    const onChange = vi.fn();
    const { prose } = await mount(<TiptapEditor value="Hello from page A" onChange={onChange} />);
    expect(prose()?.textContent).toContain('Hello from page A');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('clears the document when the value becomes empty and never echoes the old body', async () => {
    const onChange = vi.fn();
    const { root, prose } = await mount(<TiptapEditor value="Hello from page A" onChange={onChange} />);
    expect(prose()?.textContent).toContain('Hello from page A');

    await act(async () => root.render(<TiptapEditor value="" onChange={onChange} />));
    await settle();

    expect(prose()?.textContent).toBe('');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('does not emit an edit on opening saved hard breaks or authored blocks (#1330)', async () => {
    const onChange = vi.fn();
    const value = [
      '<Tooltip tip="x">a\\\n\\# b</Tooltip>',
      '> a\\\n&#9;- b',
      'a\\\n:::',
      '| A |\n| --- |\n| b |',
      ':::tip Hello\nBody\n:::',
      '$$\nx\n$$',
    ].join('\n\n');
    const { prose } = await mount(<TiptapEditor value={value} onChange={onChange} />);
    await settle();
    expect(prose()?.textContent).toContain('\t- b');
    expect(prose()?.querySelector('table')).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('re-seeds to a different page body without emitting onChange', async () => {
    const onChange = vi.fn();
    const { root, prose } = await mount(<TiptapEditor value="Page A" onChange={onChange} />);

    await act(async () => root.render(<TiptapEditor value="صفحة ب" onChange={onChange} />));
    await settle();

    expect(prose()?.textContent).toBe('صفحة ب');
    expect(prose()?.textContent).not.toContain('Page A');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('a fresh instance (keyed remount) never sees the previous document', async () => {
    const onChange = vi.fn();
    const { root, prose } = await mount(<TiptapEditor key="page-a" value="Page A body" onChange={onChange} />);
    expect(prose()?.textContent).toContain('Page A body');

    await act(async () => root.render(<TiptapEditor key="page-b" value="" onChange={onChange} />));
    await settle();

    expect(prose()?.textContent).toBe('');
    expect(onChange).not.toHaveBeenCalled();
  });
});

// source-splice.test.ts has the pages; these are the editor's own part in it.
describe('Markdown the writer did not edit', () => {
  const SOURCE = 'Title\n=====\n\nFirst _words_.\n\n* One\n* Two\n\nThe end.\n';
  const EDITED = SOURCE.replace('The end.', 'The end.!');
  const editorOf = (container: HTMLElement) => (container.querySelector('.ProseMirror') as HTMLElement & { editor: Editor }).editor;
  // At the end of the last paragraph that holds text.
  const type = (editor: Editor) => {
    let at = 0;
    editor.state.doc.descendants((node, position) => {
      if (node.isText) at = position + node.nodeSize;
    });
    act(() => {
      editor.commands.setTextSelection(at);
      editor.view.dispatch(editor.state.tr.insertText('!'));
    });
  };
  const seeded = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

  it('is emitted as it was written, once, and its return does not re-seed the editor', async () => {
    const onChange = vi.fn();
    const onSourceRewrite = vi.fn();
    const props = { onChange, onSourceRewrite };
    const { root, container } = await mount(<TiptapEditor {...props} value={SOURCE} />);
    await seeded();
    const editor = editorOf(container);
    type(editor);
    expect(onChange.mock.calls).toEqual([[EDITED]]);
    const { doc, selection } = editor.state;
    await act(async () => root.render(<TiptapEditor {...props} value={EDITED} />));
    await settle();
    expect(editor.state.doc).toBe(doc);
    expect(editor.state.selection.eq(selection)).toBe(true);
    expect(onSourceRewrite).not.toHaveBeenCalled();
  });

  // StrictMode (every dev server) makes a second editor that is seeded after the one on screen.
  it('is kept and reported in StrictMode too', async () => {
    const onChange = vi.fn();
    const onSourceRewrite = vi.fn();
    const editor = async (value: string) => {
      const { container } = await mount(
        <StrictMode>
          <TiptapEditor onChange={onChange} onSourceRewrite={onSourceRewrite} value={value} />
        </StrictMode>,
      );
      await seeded();
      return editorOf(container);
    };
    type(await editor(SOURCE));
    expect(onChange.mock.calls).toEqual([[EDITED]]);
    expect(onSourceRewrite).not.toHaveBeenCalled();
    // Mixed line endings: what could not be kept is reported.
    type(await editor(SOURCE.replace('=\n', '=\r\n')));
    expect(onSourceRewrite).toHaveBeenCalledOnce();
    expect(onSourceRewrite.mock.calls[0]?.[0]).toHaveLength(3);
  });

  it('costs a keystroke nothing: the page is written and read back once typing pauses', async () => {
    const onChange = vi.fn();
    const { container } = await mount(<TiptapEditor onChange={onChange} onEdit={vi.fn()} value={SOURCE} />);
    await seeded();
    const editor = editorOf(container);
    const { markdown } = editor.storage as unknown as {
      markdown: { parser: { parse: () => string }; serializeBlocks: () => unknown; getMarkdown: () => string };
    };
    const work = [vi.spyOn(markdown.parser, 'parse'), vi.spyOn(markdown, 'serializeBlocks'), vi.spyOn(markdown, 'getMarkdown')];
    for (let key = 0; key < 5; key++) type(editor);
    for (const spy of work) expect(spy).not.toHaveBeenCalled();
    await act(async () => {
      await vi.waitFor(() => expect(onChange).toHaveBeenCalledOnce());
    });
    expect(work[0]).toHaveBeenCalledOnce();
    expect(onChange).toHaveBeenCalledWith(SOURCE.replace('The end.', 'The end.!!!!!'));
  });

  it('is reported when it could not be kept, once per change, and taken back when the page is loaded again', async () => {
    const onSourceRewrite = vi.fn();
    const props = { onChange: vi.fn(), onSourceRewrite };
    // Mixed line endings: the page is saved as the serializer writes it.
    const { root, container } = await mount(<TiptapEditor {...props} value={SOURCE.replace('=\n', '=\r\n')} />);
    await seeded();
    type(editorOf(container));
    type(editorOf(container));
    expect(onSourceRewrite.mock.calls).toEqual([
      [
        [
          { before: 'Title\n=====', after: '# Title' },
          { before: 'First _words_.', after: 'First *words*.' },
          { before: '* One\n* Two', after: '- One\n- Two' },
        ],
      ],
    ]);
    await act(async () => root.render(<TiptapEditor {...props} value="Another copy." />));
    await settle();
    expect(onSourceRewrite).toHaveBeenLastCalledWith([]);
  });
});
