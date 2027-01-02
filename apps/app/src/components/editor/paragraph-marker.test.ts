// @vitest-environment jsdom
import { readerNodes, readerTree } from '@nibleaf/shared/testing/reader-tree';
import { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { afterAll, describe, expect, it } from 'vitest';
import { buildEditorExtensions, getMarkdown, seedMarkdown } from './tiptap-editor';

/* A paragraph that says only what opens a block in Markdown is still a paragraph once saved (#1187). */

const editor = new Editor({ element: document.createElement('div'), extensions: buildEditorExtensions() });
afterAll(() => editor.destroy());
const { schema } = editor;
const paragraph = (...content: PMNode[]) => schema.node('paragraph', null, content);
const saveAfterIntro = (block: PMNode) => {
  editor.view.dispatch(editor.state.tr.replaceWith(0, editor.state.doc.content.size, [paragraph(schema.text('Intro')), block]));
  return getMarkdown(editor);
};
/** The blocks readers are shown after the first one, outermost first, and the text in them. */
const shown = (markdown: string) => {
  const [, ...rest] = readerTree(markdown).children;
  const nodes = rest.flatMap((block) => [...readerNodes(block)]);
  return {
    types: nodes.map(({ type }) => type),
    text: nodes.map((node) => ('value' in node ? node.value : '')).join(''),
  };
};

const MARKERS = [
  '+',
  '-',
  '*',
  '1.',
  '1)',
  '12.',
  '123456789)',
  '#',
  '######',
  '>',
  '[^a]:',
  '+ ',
  '+\t',
  '1)\t',
  '1) a',
  '1. a',
  '+ a',
  '---',
  '```',
];

describe('literal text after a hard break (#1327)', () => {
  const hardBreak = schema.node('hardBreak');
  const roundTrip = (block: PMNode) => {
    const markdown = saveAfterIntro(block);
    const before = editor.state.doc;
    seedMarkdown(editor, markdown);
    expect(editor.state.doc.eq(before), markdown).toBe(true);
    expect(getMarkdown(editor)).toBe(markdown);
    return markdown;
  };

  it.each([
    ['a', '# b'],
    ['a', '#'],
    ['a', '- b'],
    ['a', '+ b'],
    ['a', '* b'],
    ['a', '1. b'],
    ['a', '1) b'],
    ['a', '> b'],
    ['a', '```js'],
    ['a', '~~~js'],
    ['a', '- - -'],
    ['a', '==='],
    ['a', '---'],
    ['a', '| a | b |'],
    ['a', '| --- |'],
    ['a', '---:'],
    ['a', ':---'],
    ['a | b', '| --- | --- |'],
    ['a | b', ':--- | ---:'],
  ])('keeps %j and %j in one paragraph in the editor and reader', (first, text) => {
    const markdown = roundTrip(paragraph(schema.text(first), hardBreak, schema.text(text)));
    expect(readerTree(markdown).children.slice(1)).toMatchObject([
      { type: 'paragraph', children: [{ type: 'text', value: first }, { type: 'break' }, { type: 'text', value: text }] },
    ]);
  });

  it.each(['#tag', '-word', '+', '1.', '1)', '2. b', '===x', '--- | ---'])('preserves %j when it cannot interrupt a paragraph', (text) => {
    expect(roundTrip(paragraph(schema.text('a'), hardBreak, schema.text(text)))).toBe(`Intro\n\na\\\n${text}`);
  });

  it('keeps a space and a hard break inside continuing bold text', () => {
    const bold = [schema.mark('bold')];
    const markdown = roundTrip(paragraph(schema.text('a ', bold), hardBreak.mark(bold), schema.text('# b', bold)));
    expect(shown(markdown)).toEqual({ types: ['paragraph', 'strong', 'text', 'break', 'text'], text: 'a # b' });
  });

  it('closes bold before the space when it resumes only after unmarked text', () => {
    const bold = [schema.mark('bold')];
    const markdown = saveAfterIntro(paragraph(schema.text('a ', bold), hardBreak, schema.text('b '), schema.text('c', bold)));
    expect(markdown).toBe('Intro\n\n**a** \\\nb **c**');
    seedMarkdown(editor, markdown);
    expect(getMarkdown(editor)).toBe(markdown);
    expect(shown(markdown)).toEqual({ types: ['paragraph', 'strong', 'text', 'text', 'break', 'text', 'strong', 'text'], text: 'a b c' });
  });

  it('escapes each new marker without treating a following hard break as the end of a setext line', () => {
    const markdown = roundTrip(
      paragraph(schema.text('a'), hardBreak, schema.text('# b'), hardBreak, schema.text('==='), hardBreak, schema.text('- c')),
    );
    expect(markdown).toBe('Intro\n\na\\\n\\# b\\\n===\\\n\\- c');
  });

  it('escapes after a quote prefix when only the list marker is unmarked', () => {
    const block = paragraph(schema.text('a'), hardBreak, schema.text('1) '), schema.text('b', [schema.mark('bold')]));
    const markdown = roundTrip(schema.node('blockquote', null, block));
    expect(shown(markdown)).toEqual({ types: ['blockquote', 'paragraph', 'text', 'break', 'text', 'strong', 'text'], text: 'a1) b' });
  });

  it('leaves a marker next to a code delimiter alone', () => {
    const block = paragraph(schema.text('a'), hardBreak, schema.text('#'), schema.text(' b', [schema.mark('code')]));
    expect(roundTrip(block)).toBe('Intro\n\na\\\n#` b`');
  });

  it('keeps a list bullet out of a table header', () => {
    const block = paragraph(schema.text('| a | b'), hardBreak, schema.text('| --- | --- | --- |'));
    const markdown = roundTrip(schema.node('bulletList', null, schema.node('listItem', null, block)));
    expect(shown(markdown)).toEqual({ types: ['list', 'listItem', 'paragraph', 'text', 'break', 'text'], text: '| a | b| --- | --- | --- |' });
  });
});

describe.each(MARKERS)('a paragraph that says %j', (text) => {
  it.each<[string, (block: PMNode) => PMNode, string[]]>([
    ['on the page', (block) => block, []],
    ['in a list item', (block) => schema.node('bulletList', null, [schema.node('listItem', null, [block])]), ['list', 'listItem']],
    ['in a quote', (block) => schema.node('blockquote', null, [block]), ['blockquote']],
  ])('stays one %s', (_where, wrap, around) => {
    const markdown = saveAfterIntro(wrap(paragraph(schema.text(text))));
    expect(shown(markdown)).toEqual({ types: [...around, 'paragraph', 'text'], text: text.trim() });
    // And the page saves the same when it is opened again.
    seedMarkdown(editor, markdown);
    expect(getMarkdown(editor)).toBe(markdown.trimEnd());
  });
});

it.each(['+', '1.', '1)', '- item', '# title'])('leaves %s alone inside and after a bold run', (text) => {
  const bold = schema.mark('bold');
  expect(saveAfterIntro(paragraph(schema.text(text, [bold])))).toBe(`Intro\n\n**${text}**`);
  expect(saveAfterIntro(paragraph(schema.text('word', [bold]), schema.text(text)))).toBe(`Intro\n\n**word**${text}`);
});

it('a marker with formatted text after it stays text', () => {
  const bold = schema.marks.bold?.create();
  const markdown = saveAfterIntro(paragraph(schema.text('1.'), schema.text(' a', bold ? [bold] : [])));
  expect(shown(markdown).types).toEqual(['paragraph', 'text', 'strong', 'text']);
});

it.each(['1.2', '+1', '1.a', '1)a', '1234567890.', '(1)', '10.'])('%s is not escaped where it opens nothing', (text) => {
  const isMarker = text === '10.';
  if (!isMarker) expect(saveAfterIntro(paragraph(schema.text(text)))).toBe(`Intro\n\n${text}`);
  const bold = schema.marks.bold?.create();
  expect(saveAfterIntro(paragraph(schema.text(text), schema.text('b', bold ? [bold] : [])))).toBe(`Intro\n\n${text}**b**`);
  for (const source of [`# ${text}\n`, `| ${text} |\n| --- |\n| ${text} |\n`]) {
    seedMarkdown(editor, source);
    expect(getMarkdown(editor).trimEnd()).toBe(source.trimEnd());
  }
});
