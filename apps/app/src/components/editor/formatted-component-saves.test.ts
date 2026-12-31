// @vitest-environment jsdom
import { readerBlocks } from '@nibleaf/shared/testing/reader-tree';
import { Editor } from '@tiptap/core';
import { afterAll, expect, it } from 'vitest';
import { emitPreservingSource } from './source-splice';
import { buildEditorExtensions, getMarkdown, seedMarkdown } from './tiptap-editor';

const editor = new Editor({ element: document.createElement('div'), extensions: buildEditorExtensions() });
afterAll(() => editor.destroy());
const sibling = '  <Tab title="Sample">\n    Second\n\n        sample\n  </Tab>';
const page = (body: string) => `<Tabs>\n  <Tab title="Intro">\n${body}\n  </Tab>\n${sibling}\n</Tabs>`;
function load(source: string) {
  seedMarkdown(editor, source);
  return { source, serialized: getMarkdown(editor), doc: editor.state.doc };
}
function position(text: string) {
  let at = -1;
  editor.state.doc.descendants((node, pos) => {
    if (node.text?.includes(text)) at = pos + node.text.indexOf(text);
  });
  expect(at).toBeGreaterThan(0);
  return at;
}

type Action = (pos: number) => void;
function check(body: string, action: Action) {
  // Use the regular writer for the edited content. The sample in the
  // other tab would be split by that writer, so keep its original tree.
  const standalone = load(body);
  action(position('Text'));
  const expected = emitPreservingSource(editor, standalone).markdown;
  const loaded = load(page(body));
  action(position('Text'));
  const written = getMarkdown(editor);
  const saved = emitPreservingSource(editor, loaded).markdown;
  expect(saved).toContain(sibling);
  expect(readerBlocks(saved)).toEqual(readerBlocks(page(expected)));
  const reopened = load(saved).serialized;
  expect(reopened).toBe(load(page(load(expected).serialized)).serialized);
  // Markdown consumes the space after Enter, just as it does outside a tab.
  expect(reopened).toBe(written.replace('\n\n next\n', '\n\nnext\n').replace('\n\n-  next\n', '\n\n- next\n'));
}

it('keeps the other tab intact when typing in or deleting from formatted text', () => {
  for (const body of ['**Text**', '_Text_', '`Text`', '[Text](/guide)', 'Text  \nnext', 'Text\nnext', 'Text &amp; more', 'Text \\*literal\\*']) {
    check(body, (pos) => editor.view.dispatch(editor.state.tr.insertText('New ', pos + 1)));
    check(body, (pos) => editor.view.dispatch(editor.state.tr.delete(pos + 1, pos + 2)));
  }
});

it('keeps the original sample when adding or removing a mark', () => {
  for (const [mark, body] of [
    ['bold', '**Text**'],
    ['italic', '*Text*'],
    ['code', '`Text`'],
    ['link', '[Text](/guide)'],
  ] as const) {
    for (const source of ['Text', body]) {
      check(source, (pos) => {
        editor.commands.setTextSelection({ from: pos, to: pos + 4 });
        editor.commands.toggleMark(mark, mark === 'link' ? { href: '/guide' } : {});
      });
    }
  }
});

it('keeps a sibling sample through paragraph and list splits and joins', () => {
  for (const list of [false, true]) {
    for (const value of ['Textnext', 'Text next'])
      check(list ? `- ${value}` : value, (pos) => {
        editor.commands.setTextSelection(pos + 4);
        if (list) expect(editor.commands.splitListItem('listItem')).toBe(true);
        else expect(editor.commands.splitBlock()).toBe(true);
      });
    check(list ? '- First\n- Text' : 'First\n\nText', (pos) => {
      editor.commands.setTextSelection(pos);
      expect(editor.commands.joinBackward()).toBe(true);
    });
  }
});

it('compares inline edits with the same standalone edit and a reopened tab', () => {
  for (const body of ['**Text**', '_Text_', '[Text](/guide)', '`Text`', 'Text  \nnext', 'Text\nnext', 'Text &amp; more', 'Text \\*literal\\*']) {
    for (const offset of [0, 2, 4]) {
      for (const inserted of ['x', '&', '*', '\u0639']) {
        check(body, (pos) => editor.view.dispatch(editor.state.tr.insertText(inserted, pos + offset)));
      }
    }
  }
}, 60_000);
