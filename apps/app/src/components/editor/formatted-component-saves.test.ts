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

for (const [name, dominant, local] of [
  ['CRLF page with LF children', '\r\n', '\n'],
  ['LF page with CRLF children', '\n', '\r\n'],
] as const) {
  it.each(['paragraph', 'list'])(`${name} keeps unchanged lines in a formatted %s`, (kind) => {
    const prefix = kind === 'list' ? '- ' : '';
    const hardBreak = kind === 'list' ? '' : '\\';
    const body = ['**Text**', 'second', 'third', 'last'].map((line) => prefix + line).join(hardBreak + local);
    const source = page('BODY').replaceAll('\n', dominant).replace('BODY', body);
    const loaded = load(source);
    editor.commands.setTextSelection({ from: position('Text'), to: position('Text') + 4 });
    expect(editor.commands.toggleBold()).toBe(true);
    expect(emitPreservingSource(editor, loaded).markdown).toBe(source.replace('**Text**' + hardBreak + local, 'Text' + hardBreak + dominant));
  });

  it(`${name} uses the page ending when a separate paragraph also changes`, () => {
    const intro = ['Lead **bold**', '', 'One', '', 'Two', '', 'Three', '', 'Four', '', 'Five', '', 'Six', ''].join(dominant);
    const source = intro + dominant + page('- **Text**\n- second\n- third').replaceAll('\n', local);
    const loaded = load(source);
    editor.commands.setTextSelection({ from: position('Text'), to: position('Text') + 4 });
    expect(editor.commands.toggleBold()).toBe(true);
    editor.view.dispatch(editor.state.tr.insertText('New ', position('Lead')));
    expect(emitPreservingSource(editor, loaded).markdown).toBe('New ' + source.replace('**Text**' + local, 'Text' + dominant));
  });

  it(`${name} keeps the page ending for new lines after Enter before a space`, () => {
    const body = ['- Text next', '- second', '- third', '- last'].join(local);
    const source = page('BODY').replaceAll('\n', dominant).replace('BODY', body);
    const loaded = load(source);
    editor.commands.setTextSelection(position('Text') + 4);
    expect(editor.commands.splitListItem('listItem')).toBe(true);
    expect(emitPreservingSource(editor, loaded).markdown).toBe(source.replace('- Text next' + local, '- Text' + dominant + '- next' + dominant));
  });
}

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
