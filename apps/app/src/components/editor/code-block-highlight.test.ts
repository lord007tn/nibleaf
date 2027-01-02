// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import { common, createLowlight } from 'lowlight';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { MarkdownRenderer } from '@/components/markdown';
import { buildEditorExtensions, getMarkdown, seedMarkdown } from './tiptap-editor';

const lowlight = createLowlight(common);
const detect = vi.spyOn(lowlight, 'highlightAuto');
let editor: Editor;
function open(text: string, language: string | null) {
  editor = new Editor({
    element: document.createElement('div'),
    extensions: buildEditorExtensions().map((extension) => (extension.name === 'codeBlock' ? extension.configure({ lowlight }) : extension)),
    content: { type: 'doc', content: [{ type: 'codeBlock', attrs: { language }, content: [{ type: 'text', text }] }] },
  });
}
afterEach(() => {
  editor.destroy();
  detect.mockReset();
});

const colored = () => !!editor.view.dom.querySelector('pre code [class*="hljs-"]');
// The emoji counts as two UTF-16 code units, so counting code points would miss the transition.
const sample = 'const answer = 42; // 🙂'.padEnd(1023, 'x');

it.each([null, 'unknown-language'])('handles edits across the UTF-16 limit with language %s', (language) => {
  open(sample, language);
  expect(detect).toHaveBeenCalledWith(sample);
  expect(colored()).toBe(true);
  editor.commands.setTextSelection(1 + sample.length);
  const pre = editor.view.dom.querySelector('pre');
  const type = (key: string, suffix: string, highlighted: boolean) => {
    detect.mockClear();
    const { tr, selection } = editor.state;
    const expected = sample + suffix;
    editor.view.dispatch(key === 'Backspace' ? tr.delete(selection.from - 1, selection.from) : tr.insertText(key));
    expect(detect).toHaveBeenCalledTimes(highlighted ? 1 : 0);
    expect(colored()).toBe(highlighted);
    expect(editor.view.dom.querySelector('pre')).toBe(pre);
    expect(editor.state.doc.firstChild?.textContent).toBe(expected);
    expect(editor.state.selection.empty).toBe(true);
    expect(editor.state.selection.from).toBe(1 + expected.length);
  };
  type('a', 'a', true);
  type('b', 'ab', false);
  type('Backspace', 'a', true);
  type('Backspace', '', true);
});

it.each([null, 'unknown-language'])('loads a large block as plain text until a language is selected (%s)', (language) => {
  const text = `${sample}ab`;
  open(text, language);
  expect(detect).not.toHaveBeenCalled();
  expect(colored()).toBe(false);
  editor.view.dispatch(editor.state.tr.setNodeAttribute(0, 'language', 'js'));
  expect(colored()).toBe(true);
  editor.view.dispatch(editor.state.tr.setNodeAttribute(0, 'language', language));
  expect(colored()).toBe(false);
  expect(detect).not.toHaveBeenCalled();
});

it.each([
  ['65,540 characters', 'word '.repeat(13_108)],
  ['10,000 lines', Array.from({ length: 10_000 }, () => 'word').join('\n')],
])(
  'inserts %s without running automatic detection (#1259)',
  (_size, input) => {
    open('sample', null);
    expect(detect).toHaveBeenCalledWith('sample');
    detect.mockClear();
    // Fail immediately on regression instead of running all grammars on the large input.
    detect.mockImplementation(() => {
      throw new Error('Unexpected language detection during insertion');
    });
    editor.view.dispatch(editor.state.tr.insertText(input, 1));
    expect(detect).not.toHaveBeenCalled();
    expect(editor.state.doc.firstChild?.textContent).toBe(`${input}sample`);
    expect(colored()).toBe(false);
  },
  20_000,
);

it('preserves the Markdown and plain reader output of unlabeled blocks', () => {
  open('start', null);
  for (const text of ['const answer = 42;', `${sample}ab`]) {
    const source = ['```', text, '```'].join('\n');
    seedMarkdown(editor, source);
    const saved = getMarkdown(editor);
    expect(saved).toBe(source);
    expect(colored()).toBe(text.length <= 1024);
    const html = renderToStaticMarkup(createElement(MarkdownRenderer, { content: saved }));
    expect(html).toContain(`<code dir="ltr">${text}\n</code>`);
  }
});
