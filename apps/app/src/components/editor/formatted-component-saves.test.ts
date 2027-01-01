// @vitest-environment jsdom
import { readerTree } from '@nibleaf/shared/testing/reader-tree';
import { Editor } from '@tiptap/core';
import { afterAll, expect, it, vi } from 'vitest';
import { emitPreservingSource } from './source-splice';
import { buildEditorExtensions, getMarkdown, seedMarkdown } from './tiptap-editor';

const editor = new Editor({ element: document.createElement('div'), extensions: buildEditorExtensions() });
afterAll(() => editor.destroy());
const sibling = '  <Tab title="Sample">\n    Second\n\n        sample\n  </Tab>';
const page = (body: string, ending = '\n') =>
  ['<Tabs>', '  <Tab title="Intro">', body, '  </Tab>', sibling.replaceAll('\n', ending), '</Tabs>'].join(ending);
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

function samples(source: string) {
  return readerTree(source)
    .children.filter((node) => node.type === 'code')
    .map((node) => node.value);
}

type Action = (pos: number) => void;
function check(body: string, expected: string, action: Action) {
  const loaded = load(page(body));
  action(position('Text'));
  const written = getMarkdown(editor);
  const saved = emitPreservingSource(editor, loaded).markdown;
  expect(saved).toBe(page(expected));
  expect(samples(saved)).toEqual(samples(loaded.source));
  const reopened = load(saved).serialized;
  // Markdown consumes the space after Enter, just as it does outside a tab.
  expect(reopened).toBe(written.replace('\n\n next\n', '\n\nnext\n').replace('\n-  next\n', '\n- next\n'));
}

// Source and the Markdown spelling of the edited paragraph.
const paragraphs = [
  ['**Text**', '**Text**'],
  ['_Text_', '*Text*'],
  ['`Text`', '``Text``'],
  ['[Text](/guide)', '[Text](/guide)'],
  ['Text  \nnext', 'Text\\\nnext'],
  ['Text\nnext', 'Text next'],
  ['Text &amp; more', 'Text & more'],
  ['Text \\*literal\\*', 'Text \\*literal\\*'],
] as const;

it('keeps the other tab intact when typing in or deleting from formatted text', () => {
  for (const [body, expected] of paragraphs) {
    check(body, expected.replace('Text', 'TNew ext'), (pos) => editor.view.dispatch(editor.state.tr.insertText('New ', pos + 1)));
    check(body, expected.replace('Text', 'Txt'), (pos) => editor.view.dispatch(editor.state.tr.delete(pos + 1, pos + 2)));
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
      check(source, source === 'Text' ? body : 'Text', (pos) => {
        editor.commands.setTextSelection({ from: pos, to: pos + 4 });
        editor.commands.toggleMark(mark, mark === 'link' ? { href: '/guide' } : {});
      });
    }
  }
});

function removeBold() {
  const from = position('Text');
  editor.commands.setTextSelection({ from, to: from + 4 });
  expect(editor.commands.toggleBold()).toBe(true);
}

for (const [name, dominant, local] of [
  ['CRLF page with LF children', '\r\n', '\n'],
  ['LF page with CRLF children', '\n', '\r\n'],
] as const) {
  it.each(['paragraph', 'list'])(`${name} keeps unchanged lines in a formatted %s`, (kind) => {
    const prefix = kind === 'list' ? '- ' : '';
    const hardBreak = kind === 'list' ? '' : '\\';
    const body = ['**Text**', 'second', 'third', 'last'].map((line) => prefix + line).join(hardBreak + local);
    const source = page(body, dominant);
    const loaded = load(source);
    removeBold();
    expect(emitPreservingSource(editor, loaded).markdown).toBe(source.replace(`**Text**${hardBreak}${local}`, `Text${hardBreak}${dominant}`));
  });

  it(`${name} uses the page ending when a separate paragraph also changes`, () => {
    const intro = ['Lead **bold**', '', 'One', '', 'Two', '', 'Three', '', 'Four', '', 'Five', '', 'Six', ''].join(dominant);
    const source = intro + dominant + page(['- **Text**', '- second', '- third'].join(local), local);
    const loaded = load(source);
    removeBold();
    editor.view.dispatch(editor.state.tr.insertText('New ', position('Lead')));
    expect(emitPreservingSource(editor, loaded).markdown).toBe(`New ${source.replace(`**Text**${local}`, `Text${dominant}`)}`);
  });

  it(`${name} keeps the page ending for new lines after Enter before a space`, () => {
    const body = ['- Text next', '- second', '- third', '- last'].join(local);
    const source = page(body, dominant);
    const loaded = load(source);
    editor.commands.setTextSelection(position('Text') + 4);
    expect(editor.commands.splitListItem('listItem')).toBe(true);
    expect(emitPreservingSource(editor, loaded).markdown).toBe(source.replace(`- Text next${local}`, `- Text${dominant}- next${dominant}`));
  });
}

it('keeps a sibling sample through paragraph and list splits and joins', () => {
  for (const list of [false, true]) {
    for (const value of ['Textnext', 'Text next'])
      check(list ? `- ${value}` : value, list ? '- Text\n- next' : 'Text\n\nnext', (pos) => {
        editor.commands.setTextSelection(pos + 4);
        if (list) expect(editor.commands.splitListItem('listItem')).toBe(true);
        else expect(editor.commands.splitBlock()).toBe(true);
      });
    check(list ? '- First\n- Text' : 'First\n\nText', list ? '- First\n\n  Text' : 'FirstText', (pos) => {
      editor.commands.setTextSelection(pos);
      expect(editor.commands.joinBackward()).toBe(true);
    });
  }
});

it('saves inline edits as Markdown and reopens the edited tab', () => {
  for (const [body, expected] of paragraphs) {
    for (const offset of [0, 2, 4]) {
      for (const inserted of ['x', '&', '*', '\u0639']) {
        const literal = inserted === '*' && body !== '`Text`' ? '\\*' : inserted;
        const text = 'Text'.slice(0, offset) + literal + 'Text'.slice(offset);
        check(body, expected.replace('Text', text), (pos) => editor.view.dispatch(editor.state.tr.insertText(inserted, pos + offset)));
      }
    }
  }
}, 60_000);

function boldBeta() {
  const from = position('beta');
  editor.commands.setTextSelection({ from, to: from + 4 });
  expect(editor.commands.toggleBold()).toBe(true);
}

function enterBefore(text: string, count = 1) {
  editor.commands.setTextSelection(position(text));
  for (let index = 0; index < count; index++) expect(editor.commands.splitBlock()).toBe(true);
}

it('keeps an indented sample when typing and formatting in separate notes', () => {
  const source = '<Note>\n    Deep\n\n        code\n</Note>\n\n<Note title="N">\nAlpha beta gamma\n\nlast\n</Note>';
  const loaded = load(source);
  editor.view.dispatch(editor.state.tr.insertText('New ', position('Deep')));
  boldBeta();
  expect(emitPreservingSource(editor, loaded).markdown).toBe(source.replace('Deep', 'New Deep').replace('beta', '**beta**'));
});

it('keeps the first of two identical note openers when formatting a mixed-ending list', () => {
  const source = '<Note>\r\n    Deep\r\n\r\n        code\r\n</Note>\r\n\r\n<Note>\n- one\n- Alpha beta gamma\n- two\n</Note>';
  const loaded = load(source);
  boldBeta();
  expect(emitPreservingSource(editor, loaded).markdown).toBe(source.replace('beta gamma\n', '**beta** gamma\r\n'));
});

it('keeps the nested Tip source when typing in both a Tip and a tab', () => {
  const source = '<Tip>\nAlpha **beta** gamma\n</Tip>\n\n<Tabs>\n<Tab title="Intro">\n    Deep\n    <Tip>\n    Inner\n    </Tip>\n</Tab>\n</Tabs>';
  const loaded = load(source);
  editor.view.dispatch(editor.state.tr.insertText('New ', position('Alpha')));
  editor.view.dispatch(editor.state.tr.insertText('New ', position('Deep')));
  expect(emitPreservingSource(editor, loaded).markdown).toBe(source.replace('Alpha', 'New Alpha').replace('Deep', 'New Deep'));
});

it('does not multiply blank lines after Enter twice inside a note', () => {
  const source = '<Note>\n\nAlpha beta gamma\n\n</Note>\n\nAfter _x_';
  const loaded = load(source);
  enterBefore('gamma', 2);
  expect(emitPreservingSource(editor, loaded).markdown).toBe(source.replace('gamma', '\n\ngamma'));
});

it('keeps one blank line after Enter at the start of a tip', () => {
  const source = '<Tip>\nAlpha beta gamma.\n</Tip>\n\nSetext\n------';
  const loaded = load(source);
  enterBefore('Alpha');
  expect(emitPreservingSource(editor, loaded).markdown).toBe(source.replace('Alpha', '\nAlpha'));
});

it('keeps existing blank lines when pressing Enter before a later paragraph', () => {
  const source = '<Note>\r\nFirst\r\n\n\r\nAlpha beta gamma\r\n</Note>';
  const loaded = load(source);
  editor.commands.setTextSelection(position('Alpha'));
  expect(editor.commands.keyboardShortcut('Enter')).toBe(true);
  expect(emitPreservingSource(editor, loaded).markdown).toBe(source);
});

it('does not indent the blank line between split paragraphs', () => {
  const source = '<Note>\n  Alpha beta gamma\n</Note>';
  const loaded = load(source);
  enterBefore('gamma');
  expect(emitPreservingSource(editor, loaded).markdown).toBe(source.replace('gamma', '\n\n  gamma'));
});

it('does not extend the first item indentation to the rest of an uneven list', () => {
  const source = '<Note>\n  - one\n- two\n- Alpha beta gamma\n- four\n- five\n</Note>\n\nAfter _x_';
  const loaded = load(source);
  boldBeta();
  expect(emitPreservingSource(editor, loaded).markdown).toBe(source.replace('  - one', '- one').replace('beta', '**beta**'));
});

it('keeps the ending after the final changed line of a block', () => {
  const source = '<Note>\r\nAlpha beta gamma\n</Note>\r\n\r\nAfter _x_\r\n';
  const loaded = load(source);
  boldBeta();
  expect(emitPreservingSource(editor, loaded).markdown).toBe(source.replace('beta', '**beta**'));
});

it.each([
  ['CRLF', '\r\n', '\n'],
  ['LF', '\n', '\r\n'],
] as const)('keeps the original %s after Enter at the end of a line and typing below it', (_name, original, usual) => {
  const source = ['<Note>', '    Deep', '', '        code', '</Note>', '', '<Note>', 'x', '', `Alpha beta gamma${original}`, 'last', '</Note>'].join(
    usual,
  );
  const loaded = load(source);
  editor.commands.setTextSelection(position('gamma') + 'gamma'.length);
  expect(editor.commands.splitBlock()).toBe(true);
  editor.view.dispatch(editor.state.tr.insertText('typed'));
  const expected = source.replace(`gamma${original}`, `gamma${original}${usual}typed${usual}`);
  expect(emitPreservingSource(editor, loaded).markdown).toBe(expected);
});

it.each(['Tip', 'Note'])('retries the literal save when Enter at the start of a %s fails to reopen', (tag) => {
  const source = `<${tag}>\n  Alpha beta gamma\n</${tag}>\n\n<Note>\n    Deep\n\n        code\n</Note>`;
  const loaded = load(source);
  if (tag === 'Note') editor.view.dispatch(editor.state.tr.insertText('New ', position('Deep')));
  enterBefore('Alpha');
  const expected = source.replace('  Alpha', '\nAlpha');
  expect(emitPreservingSource(editor, loaded).markdown).toBe(tag === 'Note' ? expected.replace('Deep', 'New Deep') : expected);
});

it.each([
  ['heading', '## Text'],
  ['list', '- Text\n- another'],
  ['quote', '> Text'],
  ['callout', '<Note>\nText\n</Note>'],
  ['table', '| Column |\n| --- |\n| Text |'],
  ['one-line note', '<Note>Text</Note>'],
  ['code', '\n```js\nText\n  nested\n```\n'],
])('preserves the sample after editing a %s', (_name, body) => {
  for (const offset of [0, 2, 4]) {
    for (const value of ['x', '&', '\u0639']) {
      const source = page(body);
      const loaded = load(source);
      editor.view.dispatch(editor.state.tr.insertText(value, position('Text') + offset));
      const written = getMarkdown(editor);
      const saved = emitPreservingSource(editor, loaded).markdown;
      const next = 'Text'.slice(0, offset) + value + 'Text'.slice(offset);
      expect(saved).toBe(source.replace('Text', next));
      expect(samples(saved).at(-1)).toEqual(samples(source).at(-1));
      expect(load(saved).serialized).toBe(written);
    }
  }
});

it.each([
  ['heading', '  ## Text{break}\n  After'],
  ['table', '  | Column |\n  | --- |{break}  | Text |\n  | After |'],
  ['fenced code', '\n```js{break}Text\n\n  nested\n```\n'],
])('keeps untouched lines when editing a %s on a mixed-ending page', (_name, body) => {
  for (const [usual, local] of [
    ['\n', '\r\n'],
    ['\r\n', '\n'],
    ['\n', '\r'],
  ] as const) {
    const source = page(body.replaceAll('\n', usual).replace('{break}', local), usual);
    const loaded = load(source);
    editor.view.dispatch(editor.state.tr.insertText('New ', position('Text')));
    expect(emitPreservingSource(editor, loaded).markdown).toBe(source.replace('Text', 'New Text'));
  }
});

it.each([
  ['heading', '## Text', '## Text\n\ntyped'],
  ['code', '\n```js\nText\n\n  nested\n```\n', '\n```js\nText\ntyped\n\n  nested\n```\n'],
])('keeps the original line ending after Enter at the end of a %s', (_name, body, expected) => {
  const source = page(body).replace('Text\n', 'Text\r\n');
  const loaded = load(source);
  editor.commands.setTextSelection(position('Text') + 4);
  expect(editor.commands.keyboardShortcut('Enter')).toBe(true);
  editor.view.dispatch(editor.state.tr.insertText('typed'));
  expect(emitPreservingSource(editor, loaded).markdown).toBe(page(expected).replace('Text\n', 'Text\r\n'));
});

// A bare > can be an empty quote or a paragraph separator. Both use the
// page writer, including its normalization of the unedited sample.
it.each([
  ['\n', '\r\n'],
  ['\r\n', '\n'],
  ['\n', '\r'],
])('uses the page writer for a quote with a bare marker (%j and %j)', (usual, local) => {
  const source = page(`  > Before${local}${['  >', '  > Text', '  >', '  > After'].join(usual)}`, usual);
  const loaded = load(source);
  editor.view.dispatch(editor.state.tr.insertText('New ', position('Text')));
  expect(saveWithAttempts(loaded, 'Second', 0)).toBe(
    '<Tabs>\n<Tab title="Intro">\n> Before\n>\n> New Text\n>\n> After\n</Tab>\n\n<Tab title="Sample">\n    Second\n\n        sample\n</Tab>\n</Tabs>'.replaceAll(
      '\n',
      usual,
    ),
  );
});

it('uses the page writer after Enter inserts a bare quote marker', () => {
  const loaded = load(page('> Text\r'));
  editor.commands.setTextSelection(position('Text') + 4);
  expect(editor.commands.keyboardShortcut('Enter')).toBe(true);
  editor.view.dispatch(editor.state.tr.insertText('typed'));
  expect(saveWithAttempts(loaded, 'Second', 0)).toBe(
    '<Tabs>\n<Tab title="Intro">\n> Text\n>\n> typed\n</Tab>\n\n<Tab title="Sample">\n    Second\n\n        sample\n</Tab>\n</Tabs>',
  );
});

it('leaves uneven quote indentation and blank lines beside an edited heading intact', () => {
  const source = page('  ## Text\n\n  > First\n > Second\n\n\n  After');
  const loaded = load(source);
  editor.view.dispatch(editor.state.tr.insertText('New ', position('Text')));
  expect(emitPreservingSource(editor, loaded).markdown).toBe(source.replace('Text', 'New Text'));
});

it.each([
  ['heading', '## Text', '## \n\n## Text'],
  ['fenced code', '\n```js\nText\n\n  nested\n```\n', '\n```js\n\nText\n\n  nested\n```\n'],
])('keeps the sample after Enter at the start of a %s', (_name, body, expected) => {
  const loaded = load(page(body));
  editor.commands.setTextSelection(position('Text'));
  expect(editor.commands.keyboardShortcut('Enter')).toBe(true);
  expect(emitPreservingSource(editor, loaded).markdown).toBe(page(expected));
});

function saveWithAttempts(loaded: ReturnType<typeof load>, untouched: string, attempts = 1) {
  const { markdown } = editor.storage as unknown as { markdown: { parser: { parse(text: string): string } } };
  const parse = vi.spyOn(markdown.parser, 'parse');
  try {
    const saved = emitPreservingSource(editor, loaded).markdown;
    // Only whole-page attempts include this untouched part of the page.
    expect(parse.mock.calls.filter(([text]) => text.includes(untouched))).toHaveLength(attempts);
    return saved;
  } finally {
    parse.mockRestore();
  }
}

it.each([
  ['splitting a heading directly above text', '## beta\nafter', '## beta\n\ntyped\n\nafter'],
  ['emptying a quote', '> beta', '\n> \n'],
  ['emptying a nested quote before a list', '> > beta\n>\n> - a\n> - b', '\n> > \n>\n> - a\n> - b'],
  ['emptying a quote after a blank line', '\n> beta', '\n> \n'],
])('checks the saved page only when needed after %s', (_name, body, expected) => {
  const source = `<Tip>\n${body}\n</Tip>\n\n<Note>\n    Deep\n\n        code\n</Note>`;
  const loaded = load(source);
  const from = position('beta');
  if (body.trimStart().startsWith('>')) editor.view.dispatch(editor.state.tr.delete(from, from + 4));
  else {
    editor.commands.setTextSelection(from + 4);
    expect(editor.commands.keyboardShortcut('Enter')).toBe(true);
    editor.view.dispatch(editor.state.tr.insertText('typed'));
  }
  expect(saveWithAttempts(loaded, 'Deep', body.trimStart().startsWith('>') ? 0 : 1)).toBe(source.replace(body, expected));
});

it('checks whether splitting a heading above a list would pull in code from the next tab', () => {
  const source = page('## beta\n- item');
  const split = (text: string) => {
    const loaded = load(text);
    editor.commands.setTextSelection(position('beta') + 2);
    expect(editor.commands.keyboardShortcut('Enter')).toBe(true);
    return saveWithAttempts(loaded, 'Second');
  };
  const saved = split(source);
  expect(saved).toContain('## be\n\n## ta');
  expect(saved).toContain('\n        sample\n');
  const plain = source.replace('\n\n        sample', '');
  expect(split(plain)).toBe('<Tabs>\n<Tab title="Intro">\n## be\n\n## ta\n\n- item\n</Tab>\n\n<Tab title="Sample">\n    Second\n</Tab>\n</Tabs>');
});

it.each([
  ['  ## beta', '  - first\n\n    more', '## beta\n\ntyped', '- first\n\n    more'],
  ['  ## beta\n  after', '  - first\n\n    more', '## be\n\n## ta\n\nafter', '- first\n\n    more'],
  ['  ## beta\n  - x', '    Second\n\n        sample', '## be\n\n## ta\n\n- x', '    Second\n\n        sample'],
  [
    '  ## beta\n  | h |\n  | --- |\n  | x |',
    '    Second\n\n        sample',
    '## be\n\n## ta\n\n| h |\n| --- |\n| x |',
    '    Second\n\n        sample',
  ],
])('splits %s in one attempt when the next tab has a continuation', (body, other, expected, savedOther) => {
  const tail = '\n\n<Note>\n    Deep\n\n        code\n</Note>';
  const loaded = load(`<Tabs>\n  <Tab title="T">\n${body}\n  </Tab>\n  <Tab title="O">\n${other}\n  </Tab>\n</Tabs>${tail}`);
  const end = !body.includes('\n');
  editor.commands.setTextSelection(position('beta') + (end ? 4 : 2));
  expect(editor.commands.keyboardShortcut('Enter')).toBe(true);
  if (end) editor.view.dispatch(editor.state.tr.insertText('typed'));
  expect(saveWithAttempts(loaded, 'Deep')).toBe(
    `<Tabs>\n<Tab title="T">\n${expected}\n</Tab>\n\n<Tab title="O">\n${savedOther}\n</Tab>\n</Tabs>${tail}`,
  );
});

it.each([
  ['emptying a bullet', 'delete', '<Tip>\nIntro\n> - beta\n</Tip>', '<Tip>\nIntro\n\n> - \n</Tip>'],
  ['splitting a numbered item', 'start', '<Tip>\n\nIntro\n> 1. beta\n</Tip>', '<Tip>\n\nIntro\n\n> 1. \n> 2. beta\n</Tip>'],
  [
    'typing above a component',
    'end',
    '<Note>\n\n> ## beta\n<Tip>\nin\n</Tip>\n\n</Note>',
    '<Note>\n\n> ## beta\n>\n> typed\n\n<Tip>\nin\n</Tip>\n\n</Note>',
  ],
  [
    'typing above a comment',
    'end',
    '<Note>\n\n> ## beta\n{/* comment */}\n\n</Note>',
    '<Note>\n\n> ## beta\n>\n> typed\n\n{/* comment */}\n\n</Note>',
  ],
])('keeps quote boundaries in one attempt after %s', (_name, action, source, expected) => {
  const loaded = load(source);
  const from = position('beta');
  if (action === 'delete') editor.view.dispatch(editor.state.tr.delete(from, from + 4));
  else {
    editor.commands.setTextSelection(from + (action === 'end' ? 4 : 0));
    expect(editor.commands.keyboardShortcut('Enter')).toBe(true);
    if (action === 'end') editor.view.dispatch(editor.state.tr.insertText('typed'));
  }
  expect(saveWithAttempts(loaded, source.slice(source.lastIndexOf('</')))).toBe(expected);
});

it('keeps the other tab after Enter beside a lone CR in code', () => {
  const source = page('\n```js\nbeta\rx\n```\n');
  const loaded = load(source);
  editor.commands.setTextSelection(position('beta') + 4);
  expect(editor.commands.keyboardShortcut('Enter')).toBe(true);
  editor.view.dispatch(editor.state.tr.insertText('typed'));
  expect(emitPreservingSource(editor, loaded).markdown).toBe(source.replace('beta\r', 'beta\rtyped\n'));
});

it('deletes a mixed-ending row without changing the other rows', () => {
  const source = page('| a |\n| --- |\r\n| beta |\n| x |');
  const loaded = load(source);
  editor.commands.setTextSelection(position('beta'));
  expect(editor.commands.deleteRow()).toBe(true);
  expect(emitPreservingSource(editor, loaded).markdown).toBe(source.replace('| beta |\n', ''));
});

// Expected Markdown and whole-page reloads from the existing save path.
it.each([
  [
    'empty nested quote in a tab',
    'empty',
    1,
    '<Tabs>\n  <Tab title="A">\n\n  > - > beta\n  </Tab>\n  <Tab title="B">\n- l\n\n      sample\n  </Tab>\n</Tabs>\n\n    ic',
    '<Tabs>\n<Tab title="A">\n\n> - > \n</Tab>\n\n<Tab title="B">\n- l\n\n  ```\n  sample\n  ```\n</Tab>\n</Tabs>\n\n    ic',
  ],
  [
    'empty numbered item with CRLF',
    'empty',
    1,
    '# T\r\n\r\n<Tabs>\r\n  <Tab title="A">\r\n\r\n   > 1. beta\r\n  </Tab>\r\n  <Tab title="B">\r\n- l\r\n\r\n      sample\r\n  </Tab>\r\n</Tabs>\r\n',
    '# T\r\n\r\n<Tabs>\r\n<Tab title="A">\r\n\r\n> 1. \r\n</Tab>\r\n\r\n<Tab title="B">\r\n- l\r\n\r\n  ```\r\n  sample\r\n  ```\r\n</Tab>\r\n</Tabs>\r\n',
  ],
  [
    'empty triple quote',
    'empty',
    2,
    '<Tip>\n  ===\n\n  > > > beta\n</Tip>\n<Note>\n- l\n\n      sample\n</Note>',
    '<Tip>\n===\n\n> > > \n\n</Tip>\n<Note>\n- l\n\n  ```\n  sample\n  ```\n</Note>',
  ],
  [
    'empty nested quote after code',
    'empty',
    0,
    '# T\r\n\r\n<Tip>\r\n       ic\r\n\r\n\r\n   > - > beta\r\n</Tip>\r\n<Note>\n  - l\r\n\r\n        sample\r\n</Note>\r\n',
    '# T\r\n\r\n<Tip>\r\n   ```\r\n   ic\r\n   ```\r\n\r\n   > - > \r\n</Tip>\r\n<Note>\n- l\r\n\r\n  ```\r\n  sample\r\n  ```\r\n</Note>\r\n',
  ],
  [
    'heading above math',
    'start',
    2,
    '<Tip>\n  ## beta\n  $$\n  x\n  $$\n</Tip>\n<Note>\n  - l\n\n        sample\n</Note>',
    '<Tip>\n## \n\n## beta\n\n$$\n  x\n  $$\n</Tip>\n<Note>\n- l\n\n        sample\n</Note>',
  ],
  [
    'heading above tab-indented code',
    'mid',
    1,
    '<Tabs>\n  <Tab title="A">\n# *x* beta\n\ttab\n  </Tab>\n\n  <Tab title="B">\nSecond\n\n    sample\n  </Tab>\n</Tabs>\n',
    '<Tabs>\n<Tab title="A">\n# *x* be\n\n# ta\n\n```\ntab\n```\n</Tab>\n\n<Tab title="B">\nSecond\n\n    sample\n</Tab>\n</Tabs>\n',
  ],
  [
    'nested heading above tab-indented code',
    'mid',
    1,
    '<Note>\n<Tip>\n### a beta c\n\ttab\n\n</Tip>\n\ntail\n</Note>\n\n<Warning>\n    Second\n</Warning>',
    '<Note>\n<Tip>\n### a be\n\n### ta c\n\n```\ntab\n```\n\n</Tip>\n\ntail\n</Note>\n\n<Warning>\n    Second\n</Warning>',
  ],
  [
    'underline after a heading',
    '=',
    1,
    '<Tip>\n### a beta c\n</Tip>\n<Note>\n  ```\n  sample\n  ```\n</Note>',
    '<Tip>\n### a beta c\n\n=\n</Tip>\n\n<Note>\n  ```\n  sample\n  ```\n</Note>',
  ],
  [
    'fence after a heading',
    '~~~',
    0,
    '<Tip>\r\n**b** t\r\n## beta\r\n</Tip>\n<Note>\r\n  - l\r\n\r\n        sample\r\n</Note>\r\n',
    '<Tip>\r\n**b** t\r\n\r\n## beta\r\n\r\n\\~\\~\\~\r\n</Tip>\n<Note>\r\n- l\r\n\r\n        sample\r\n</Note>\r\n',
  ],
  [
    'deletion into the next quote',
    'cross',
    1,
    '- item\n\n  <Note>\n  > - 1. nest\n  > - two words\n  > - beta\n  </Note>\n\n<Tip>\n> q\n\n    sample\n</Tip>\n\n    ic\n',
    '- item\n\n  <Note>\n  > - 1. nest\n  > - two words\n  > - be\n  </Note>\n\n<Tip>\n```\nsample\n```\n</Tip>\n\n    ic\n',
  ],
  [
    'Delete into the next component',
    'Delete',
    1,
    '- item\n\n  <Note>\n  $$\n  x\n  $$\n  > > 1. beta\n\n  </Note>\n\n<Tip>\n    Second\n\n        sample\n</Tip>\n',
    '- item\n\n  <Note>\n  $$\n  x\n  $$\n\n  > > 1. betaSecond\n\n  </Note>\n\n<Tip>\n    ```\n    sample\n    ```\n</Tip>\n',
  ],
  [
    'empty item in a step',
    'empty',
    1,
    '<Steps>\n  <Step title="A">\n- item\n\n> lead\n>\n> - a beta c\n  </Step>\n  <Step title="B">\n  - l\n\n        sample\n  </Step>\n</Steps>',
    '<Steps>\n<Step title="A">\n- item\n\n> lead\n>\n> - \n</Step>\n\n<Step title="B">\n- l\n\n  ```\n  sample\n  ```\n</Step>\n</Steps>',
  ],
  ['empty item after indented code', 'empty', 1, '<Tip>\n\ttab\n\n> - beta\n\n</Tip>', '<Tip>\n```\ntab\n```\n\n> - \n\n</Tip>'],
  [
    'removed quoted list',
    'list',
    1,
    '- item\r\n\r\n  <Note>\n\n  > lead\n  >\n  > - a beta c\n  > - one\n  >   wrapped\r\n  </Note>\r\n\r\n<Tip>\r\n        sample\r\n</Tip>',
    '- item\r\n\r\n  <Note>\n\n  > lead\n  </Note>\r\n\r\n<Tip>\r\n        sample\r\n</Tip>',
  ],
  [
    'removed quote paragraph',
    'paragraph',
    1,
    '<Tip>\n> lead\n>\n> beta\r\n</Tip>\r\n\r\n<Tip title="B">\r\n        sample\r\n</Tip>',
    '<Tip>\n> lead\n</Tip>\r\n\r\n<Tip title="B">\r\n        sample\r\n</Tip>',
  ],
  [
    'removed table row',
    'row',
    1,
    '<Tip>\n| h |\n| --- |\n| one |\n| beta |\r\n</Tip>\r\n\r\n<Note>\r\n        sample\r\n</Note>',
    '<Tip>\n| h |\n| --- |\n| one |\n</Tip>\r\n\r\n<Note>\r\n        sample\r\n</Note>',
  ],
] as const)('keeps the existing save for %s', (_name, action, attempts, source, expected) => {
  const loaded = load(source);
  const pos = position('beta');
  const $pos = editor.state.doc.resolve(pos);
  if (action === 'empty') editor.view.dispatch(editor.state.tr.delete($pos.start(), $pos.end()));
  else if (action === 'cross') editor.view.dispatch(editor.state.tr.delete(pos + 2, position('q') + 1));
  else if (action === 'list' || action === 'paragraph') {
    const depth = action === 'paragraph' ? $pos.depth : $pos.depth - 2;
    editor.view.dispatch(editor.state.tr.delete($pos.before(depth), $pos.after(depth)));
  } else {
    editor.commands.setTextSelection(action === 'start' ? pos : action === 'mid' ? pos + 2 : $pos.end());
    if (action === 'row') expect(editor.commands.deleteRow()).toBe(true);
    else if (action === 'Delete') expect(editor.commands.keyboardShortcut('Delete')).toBe(true);
    else {
      expect(editor.commands.keyboardShortcut('Enter')).toBe(true);
      if (action === '=' || action === '~~~') editor.view.dispatch(editor.state.tr.insertText(action));
    }
  }
  const closingTag = source.slice(source.lastIndexOf('</'), source.lastIndexOf('>') + 1);
  expect(saveWithAttempts(loaded, closingTag, attempts)).toBe(expected);
});
