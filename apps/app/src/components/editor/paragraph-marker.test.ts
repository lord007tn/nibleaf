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
