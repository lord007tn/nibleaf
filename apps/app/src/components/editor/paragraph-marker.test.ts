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
  const bold = [schema.mark('bold')];
  const link = schema.mark('link', { href: 'u' });
  const roundTrip = (block: PMNode, reopened = block, normalized?: string) => {
    const markdown = saveAfterIntro(block);
    const before = editor.state.doc;
    const expected = before.copy(before.content.replaceChild(1, reopened));
    seedMarkdown(editor, markdown);
    expect(editor.state.doc.eq(expected), markdown).toBe(true);
    expect(getMarkdown(editor)).toBe(normalized ?? markdown);
    if (normalized) {
      seedMarkdown(editor, normalized);
      expect(editor.state.doc.eq(expected)).toBe(true);
      expect(getMarkdown(editor)).toBe(normalized);
    }
    return markdown;
  };

  describe('literal continuations (#1330)', () => {
    it.each([
      ['<Tooltip tip="x">', '</Tooltip>', 'mdxTooltip'],
      ['<Badge>', '</Badge>', 'mdxBadge'],
      ['<Button href="/go">', '</Button>', 'mdxButton'],
    ])('keeps a heading marker inside %s', (open, close, name) => {
      seedMarkdown(editor, `${open}a${close}`);
      const component = editor.state.doc.firstChild?.firstChild;
      if (component?.type.name !== name) throw new Error(`Missing ${name}`);
      const block = paragraph(schema.node(component.type, component.attrs, [schema.text('a'), hardBreak, schema.text('# b')]));
      const markdown = roundTrip(block);
      expect(shown(markdown)).toEqual({ types: ['paragraph', 'html', 'text', 'break', 'text', 'html'], text: `${open}a# b${close}` });
    });

    it('still allows a math fence after a break', () => {
      const block = paragraph(schema.text('a'), hardBreak, schema.text('$$'));
      expect(saveAfterIntro(block)).toBe('Intro\n\na\\\n$$');
    });

    it.each(['list', 'quote'])('keeps a literal tab and bullet in a %s', (kind) => {
      const block = paragraph(schema.text('a'), hardBreak, schema.text('\t- b'));
      const list = kind === 'list';
      const markdown = roundTrip(
        list ? schema.node('bulletList', null, schema.node('listItem', null, block)) : schema.node('blockquote', null, block),
      );
      expect(shown(markdown)).toEqual({
        types: [...(list ? ['list', 'listItem'] : ['blockquote']), 'paragraph', 'text', 'break', 'text'],
        text: 'a\t- b',
      });
    });

    it.each([
      ['a\\|b', '| --- |'],
      ['a\\|b', '| --- | --- |'],
      ['a\\|b | c', '| --- | --- |'],
      ['a', ' \t1. b'],
      [':::tip Hello', ':::'],
    ])('keeps %j and %j as text on separate lines', (first, second) => {
      const markdown = roundTrip(paragraph(schema.text(first), hardBreak, schema.text(second)));
      expect(readerTree(markdown).children.slice(1)).toMatchObject([
        { type: 'paragraph', children: [{ type: 'text', value: first }, { type: 'break' }, { type: 'text', value: second }] },
      ]);
    });
  });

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
    const markdown = roundTrip(paragraph(schema.text('a'), hardBreak, schema.text(text)));
    expect(markdown).toBe(`Intro\n\na\\\n${text}`);
    expect(shown(markdown)).toEqual({ types: ['paragraph', 'text', 'break', 'text'], text: `a${text}` });
  });

  it('keeps a space and a hard break inside continuing bold text', () => {
    const markdown = roundTrip(paragraph(schema.text('a ', bold), hardBreak.mark(bold), schema.text('# b', bold)));
    expect(shown(markdown)).toEqual({ types: ['paragraph', 'strong', 'text', 'break', 'text'], text: 'a # b' });
  });

  it('closes bold before the space when it resumes only after unmarked text', () => {
    const markdown = roundTrip(
      paragraph(schema.text('a ', bold), hardBreak, schema.text('b '), schema.text('c', bold)),
      paragraph(schema.text('a', bold), schema.text(' '), hardBreak, schema.text('b '), schema.text('c', bold)),
    );
    expect(markdown).toBe('Intro\n\n**a** \\\nb **c**');
    expect(shown(markdown)).toEqual({ types: ['paragraph', 'strong', 'text', 'text', 'break', 'text', 'strong', 'text'], text: 'a b c' });
  });

  it('escapes each new marker without treating a following hard break as the end of a setext line', () => {
    const markdown = roundTrip(
      paragraph(schema.text('a'), hardBreak, schema.text('# b'), hardBreak, schema.text('==='), hardBreak, schema.text('- c')),
    );
    expect(markdown).toBe('Intro\n\na\\\n\\# b\\\n===\\\n\\- c');
    expect(shown(markdown)).toEqual({ types: ['paragraph', 'text', 'break', 'text', 'break', 'text', 'break', 'text'], text: 'a# b===- c' });
  });

  it('escapes after a quote prefix when only the list marker is unmarked', () => {
    const block = paragraph(schema.text('a'), hardBreak, schema.text('1) '), schema.text('b', [schema.mark('bold')]));
    const markdown = roundTrip(schema.node('blockquote', null, block));
    expect(shown(markdown)).toEqual({ types: ['blockquote', 'paragraph', 'text', 'break', 'text', 'strong', 'text'], text: 'a1) b' });
  });

  it('leaves a marker next to a code delimiter alone', () => {
    const block = paragraph(schema.text('a'), hardBreak, schema.text('#'), schema.text(' b', [schema.mark('code')]));
    const markdown = roundTrip(block);
    expect(markdown).toBe('Intro\n\na\\\n#` b`');
    expect(shown(markdown)).toEqual({ types: ['paragraph', 'text', 'break', 'text', 'inlineCode'], text: 'a# b' });
  });

  it.each([
    ['bold', '**', 'strong'],
    ['italic', '*', 'emphasis'],
    ['strike', '~~', 'delete'],
  ])('closes %s inside a link before a space in the final block', (name, marker, type) => {
    const mark = schema.mark(name);
    const linked = [link, mark];
    const tail = [hardBreak.mark([mark]), schema.text('b', [mark])];
    const markdown = roundTrip(paragraph(schema.text('a ', linked), ...tail), paragraph(schema.text('a', linked), schema.text(' '), ...tail));
    expect(markdown).toBe(`Intro\n\n[${marker}a${marker}](u) ${marker}\\\nb${marker}`);
    expect(shown(markdown)).toEqual({ types: ['paragraph', 'link', type, 'text', 'text', type, 'break', 'text'], text: 'a b' });
  });

  it.each([
    ['bold', 'link', 'strong', 'link'],
    ['italic', 'link', 'emphasis', 'link'],
    ['italic', 'bold', 'emphasis', 'strong'],
    ['strike', 'bold', 'delete', 'strong'],
    ['strike', 'link', 'delete', 'link'],
    ['strike', 'italic', 'delete', 'emphasis'],
  ])('keeps %s when %s opens at a break after a space', (name, outer, type, wrapper) => {
    const mark = schema.mark(name);
    const both = [outer === 'link' ? link : schema.mark(outer), mark];
    const tail = [hardBreak.mark(both), schema.text('b', both)];
    const block = paragraph(schema.text('a ', [mark]), ...tail);
    const reopens = name === 'strike' && outer !== 'bold';
    const markdown = roundTrip(block, reopens ? paragraph(schema.text('a', [mark]), schema.text(' '), ...tail) : block);
    expect(shown(markdown)).toEqual({
      types: ['paragraph', type, 'text', ...(reopens ? ['text', wrapper, type] : [wrapper]), 'break', 'text'],
      text: 'a b',
    });
  });

  it.each(['===', '---', '#', '| --- |'])('guards %j when a final break writes nothing', (text) => {
    const line = [schema.text('a'), hardBreak, schema.text(text)];
    const markdown = roundTrip(paragraph(...line, hardBreak), paragraph(...line));
    expect(shown(markdown)).toEqual({ types: ['paragraph', 'text', 'break', 'text'], text: `a${text}` });
  });

  it.each(['#', '-', '+', '1.'])('guards %j when italic starts inside continuing bold', (text) => {
    const start = [schema.text('a', bold), hardBreak.mark(bold)];
    const both = [...bold, schema.mark('italic')];
    const markdown = roundTrip(
      paragraph(...start, schema.text(text, bold), schema.text(' b', both)),
      paragraph(...start, schema.text(`${text} `, bold), schema.text('b', both)),
    );
    expect(shown(markdown)).toEqual({ types: ['paragraph', 'strong', 'text', 'break', 'text', 'emphasis', 'text'], text: `a${text} b` });
  });

  it('keeps a marked space before a heading marker until the editor normalizes it', () => {
    const start = [schema.text('a'), hardBreak];
    const text = schema.text('# b');
    const markdown = roundTrip(paragraph(...start, schema.text(' ', bold), text), paragraph(...start, text), 'Intro\n\na\\\n\\# b');
    expect(markdown).toBe('Intro\n\na\\\n \\# b');
    expect(shown(markdown)).toEqual({ types: ['paragraph', 'text', 'break', 'text'], text: 'a# b' });
  });

  it('keeps a marked space after a setext marker until the editor normalizes it', () => {
    const line = [schema.text('a'), hardBreak, schema.text('===')];
    const markdown = roundTrip(paragraph(...line, schema.text(' ', bold)), paragraph(...line), 'Intro\n\na\\\n\\===');
    expect(markdown).toBe('Intro\n\na\\\n\\=== ');
    expect(shown(markdown)).toEqual({ types: ['paragraph', 'text', 'break', 'text'], text: 'a===' });
  });

  it('leaves the marker alone when bold moves past the break', () => {
    const first = schema.text('a');
    const last = schema.text('# b', bold);
    const markdown = roundTrip(paragraph(first, hardBreak.mark(bold), last), paragraph(first, hardBreak, last));
    expect(markdown).toBe('Intro\n\na\\\n**# b**');
    expect(shown(markdown)).toEqual({ types: ['paragraph', 'text', 'break', 'strong', 'text'], text: 'a# b' });
  });

  it('ignores bold on only the break', () => {
    const first = schema.text('a');
    const last = schema.text('# b');
    const markdown = roundTrip(paragraph(first, hardBreak.mark(bold), last), paragraph(first, hardBreak, last));
    expect(shown(markdown)).toEqual({ types: ['paragraph', 'text', 'break', 'text'], text: 'a# b' });
  });

  it('keeps a heading marker inside a link spanning a break', () => {
    const markdown = roundTrip(paragraph(schema.text('a', [link]), hardBreak.mark([link]), schema.text('# b', [link])));
    expect(shown(markdown)).toEqual({ types: ['paragraph', 'link', 'text', 'break', 'text'], text: 'a# b' });
  });

  it('protects text after two consecutive breaks', () => {
    const markdown = roundTrip(paragraph(schema.text('a'), hardBreak, hardBreak, schema.text('# b')));
    expect(shown(markdown)).toEqual({ types: ['paragraph', 'text', 'break', 'break', 'text'], text: 'a# b' });
  });

  it.each([
    ['taskList', 'taskItem'],
    ['bulletList', 'listItem'],
  ])('keeps a marker inside a %s', (list, item) => {
    const block = paragraph(schema.text('a'), hardBreak, schema.text('# b'));
    const markdown = roundTrip(schema.node(list, null, schema.node(item, null, block)));
    expect(shown(markdown)).toEqual({ types: ['list', 'listItem', 'paragraph', 'text', 'break', 'text'], text: 'a# b' });
  });

  it('keeps the marker inside a callout', () => {
    const block = paragraph(schema.text('a'), hardBreak, schema.text('# b'));
    const markdown = roundTrip(schema.node('callout', null, block));
    expect(shown(markdown)).toEqual({ types: ['blockquote', 'paragraph', 'text', 'break', 'text'], text: '[!NOTE]\na# b' });
  });

  it('keeps a table cell break as inline HTML', () => {
    const row = (name: string, block: PMNode) => schema.node('tableRow', null, schema.node(name, null, block));
    const cell = (br: PMNode) =>
      schema.node('table', null, [
        row('tableHeader', paragraph(schema.text('head'))),
        row('tableCell', paragraph(schema.text('a'), br, schema.text('# b'))),
      ]);
    const markdown = roundTrip(cell(hardBreak), cell(schema.node('mdxOpaqueInline', { source: '<br>', name: 'br' })));
    expect(shown(markdown)).toEqual({
      types: ['table', 'tableRow', 'tableCell', 'text', 'tableRow', 'tableCell', 'text', 'html', 'text'],
      text: 'heada<br># b',
    });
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
