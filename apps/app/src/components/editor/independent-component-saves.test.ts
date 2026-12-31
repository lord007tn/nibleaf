// @vitest-environment jsdom
import { readerBlocks } from '@nibleaf/shared/testing/reader-tree';
import { Editor } from '@tiptap/core';
import { afterAll, expect, it } from 'vitest';
import { emitPreservingSource } from './source-splice';
import { buildEditorExtensions, getMarkdown, seedMarkdown } from './tiptap-editor';

const editor = new Editor({ element: document.createElement('div'), extensions: buildEditorExtensions() });
afterAll(() => editor.destroy());

function load(source: string) {
  seedMarkdown(editor, source);
  return { source, serialized: getMarkdown(editor), doc: editor.state.doc };
}

function position(target: string) {
  let from = -1;
  editor.state.doc.descendants((node, pos) => {
    if (from === -1 && node.text?.includes(target)) from = pos + node.text.indexOf(target);
  });
  expect(from).toBeGreaterThan(0);
  return from;
}
function type(target: string, text: string) {
  editor.view.dispatch(editor.state.tr.insertText(text, position(target)));
}

const unknown = '<Note>\n    Text\n\n    <Unknown>\n      foo\n    </Unknown>\n</Note>';
const nested = '<Tabs>\n  <Tab>\n    <Note>\n    Text\n    </Note>\n  </Tab>\n</Tabs>';
const tabs = '<Tabs>\n  <Tab title="A">\n    Text\n  </Tab>\n  <Tab title="B">\n    Second\n\n        sample\n  </Tab>\n</Tabs>';
const list = '- item\n\n  <Note>\n    Text\n  </Note>';

it('keeps an untouched note byte for byte after typing beside bold text on a mixed-ending page', () => {
  const source = `Lead **bold**\n\n${unknown.replaceAll('\n', '\r\n')}`;
  const original = load(source);
  type('Lead', 'New ');
  expect(emitPreservingSource(editor, original).markdown).toBe(source.replace('Lead', 'New Lead'));
});

for (const [name, page, block] of [
  ['CRLF page with LF', '\r\n', '\n'],
  ['LF page with CRLF', '\n', '\r\n'],
] as const) {
  it.each([
    ['table', ['| one | b |', '| --- | --- |', '| c | d |', '| e | f |'], '| one | b |', '| New one | b |'],
    ['list', ['- one **bold**', '- two', '- three', '- four'], '- one **bold**', '- New one **bold**'],
    // Repeated text makes the editor write the block instead of replacing a unique literal.
    ['code block', ['```text', 'one', 'two', 'one', '```'], 'one', 'New one'],
  ] as const)(`${name} lines keeps untouched endings in an edited %s`, (kind, lines, before, after) => {
    const note = kind === 'table' ? 'Text' : '    Text';
    const source = ['<Note>', note, '</Note>', '', 'Plain', '', lines.join(block), ''].join(page);
    const original = load(source);
    type('one', 'New ');
    const expected = source.replace(before + block, after + page);
    expect(emitPreservingSource(editor, original).markdown).toBe(expected);
  });
}

it('saves a tab edit independently of a paragraph with a link', () => {
  const source = `${tabs}\n\nRead [more](/guide)\n\n${unknown}`;
  const original = load(source);
  type('Text', 'New ');
  type('Read', 'Please ');
  expect(emitPreservingSource(editor, original).markdown).toBe(source.replace('Read', 'Please Read').replace('Text', 'New Text'));
});

// Both edits have independent expected bytes from the original page.
it('saves separate edits in either order and keeps the existing fallback for a nested note before a paragraph', () => {
  for (const paragraph of ['Lead **bold**', 'Lead *italic*', 'Lead [link](/guide)', 'Lead `code`']) {
    for (const block of [unknown, nested, tabs, list]) {
      for (const position of [0, 1]) {
        for (const ending of ['\n', '\r\n']) {
          const written = paragraph.replace('Lead', 'New Lead');
          const component = block.replaceAll('\n', ending);
          const page = (left: string, right: string) => (position ? [left, right] : [right, left]).join('\n\n');
          const source = page(paragraph, component);
          const loaded = load(source);
          type('Lead', 'New ');
          type('Text', 'Edited ');
          const saved = emitPreservingSource(editor, loaded).markdown;
          // When the nested Note comes first, the loader on main already
          // puts the following paragraph in a second tab. Keep its exact
          // fallback here until the nested wrapper is fixed separately.
          const expected =
            block === nested && position === 0
              ? [
                  '<Tabs>',
                  '<Tab>',
                  '<Note>',
                  '```',
                  'Edited Text',
                  '</div>',
                  '```',
                  '</Note>',
                  '</Tab>',
                  '',
                  '<Tab>',
                  '',
                  written,
                  '',
                  '</Tab>',
                  '',
                  '</Tabs>',
                ].join(ending)
              : source.replace('Lead', 'New Lead').replace('Text', 'Edited Text');
          expect(saved).toBe(expected);
          expect(readerBlocks(saved)).toEqual(readerBlocks(expected));
        }
      }
    }
  }
}, 30_000);
it('keeps the following paragraph inside a note when an indented example contains tags', () => {
  const loaded = load('<Note>\n\n    <Tip>\n    Example\n    </Tip>\n\nStill inside\n\n</Note>');
  expect(loaded.doc.firstChild?.lastChild?.textContent).toBe('Still inside');
});
// Enter and mark changes still use the page writer. These bytes were
// captured with the editor on main at 1e7fa7bbf, including its literal
// wrapper in the code sample. The final paragraph must remain inside.
const tipWrapper =
  '<div data-callout="" data-variant="tip" data-mdx-source-open="%3CTip%3E%0A" data-mdx-source-close="%0A%3C%2FTip%3E" data-mdx-source-original="%7B%7D">';
it.each([
  ['<Note>', '</Note>'],
  ['<Tabs>\n  <Tab>', '  </Tab>\n</Tabs>'],
])('keeps the last paragraph inside %s after Enter, formatting or typing nearby', (open, close) => {
  const source = `${open}\n    Intro **b**\n    <Tip>\n    Inner\n    </Tip>\n\nLast one\n${close}\n\nAfter **bold**`;
  for (const split of [true, false]) {
    const loaded = load(source);
    const start = position('Last one');
    if (split) {
      editor.commands.setTextSelection(start + 5);
      expect(editor.commands.splitBlock()).toBe(true);
    } else {
      editor.commands.setTextSelection({ from: start, to: start + 4 });
      expect(editor.commands.toggleBold()).toBe(true);
    }
    const last = split ? 'Last \n\none' : '**Last** one';
    const expected = [
      open.replace('\n  ', '\n'),
      '```',
      'Intro **b**',
      tipWrapper,
      '',
      'Inner',
      '</div>',
      '```',
      '',
      last,
      close.trimStart(),
      '',
      'After **bold**',
    ].join('\n');
    expect.soft(emitPreservingSource(editor, loaded).markdown).toBe(expected);
  }
  const indented = source.replace('Last', '    Last');
  const loaded = load(indented);
  type('Inner', 'New ');
  type('After', 'New ');
  expect(emitPreservingSource(editor, loaded).markdown).toBe(indented.replace('Inner', 'New Inner').replace('After', 'New After'));
});

it('keeps bold text and a link after a nested tip when typing before them', () => {
  const source = '<Note>\n    <Tip>\n    Inner\n    </Tip>\n    Last **bold** and [link](/guide)\n</Note>';
  const loaded = load(source);
  type('Last', 'New ');
  expect(emitPreservingSource(editor, loaded).markdown).toBe(source.replace('Last', 'New Last'));
});

it.each(['5 < 10', '<https://example.test>', '`<Note>`'])('uses the ordinary writer for %s without components', (literal) => {
  const loaded = load(`Lead **bold**\n\n${literal}\r\n\r\n_other_`);
  type('Lead', 'New ');
  expect(emitPreservingSource(editor, loaded).markdown).toBe(`New Lead **bold**\r\n\n${literal.replace(' < ', ' &lt; ')}\r\n\r\n*other*`);
});
