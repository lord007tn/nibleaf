// @vitest-environment jsdom
import { STARTER_FAQ_CONTENT, STARTER_GETTING_STARTED_CONTENT } from '@nibleaf/auth/starter-content';
import { lostReaderWords, readerBlocks, readerNodes, readerTree } from '@nibleaf/shared/testing/reader-tree';
import { createDocument, Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { DEVELOPER_PAGES } from './__fixtures__/developer-pages';
import { HARD_WRAPPED_AR, HARD_WRAPPED_EN, IMPORTED_INTRODUCTION, IMPORTED_QUICKSTART } from './__fixtures__/hard-wrapped-pages';
import { markdownToEmit } from './editor-change-origin';
import { emitPreservingSource, type LoadedPage, SPLICE_MAX_BYTES } from './source-splice';
import { buildEditorExtensions, getMarkdown, seedMarkdown } from './tiptap-editor';

/*
 * An edit changes only the blocks the writer edited (source-splice.ts). Before it, one
 * letter typed anywhere rewrote every line counted in `rewrittenLines`.
 */

const editor = new Editor({ element: document.createElement('div'), extensions: buildEditorExtensions() });
afterAll(() => editor.destroy());
afterEach(() => {
  vi.restoreAllMocks();
});

const { parser, serializer } = (
  editor.storage as unknown as { markdown: { parser: { parse(source: string): string }; serializer: { serialize(doc: PMNode): string } } }
).markdown;

const load = (source: string): LoadedPage => {
  seedMarkdown(editor, source);
  return { source, serialized: getMarkdown(editor), doc: editor.state.doc };
};
/** What the editor emitted before: the serializer's page. */
const asBefore = (loaded: LoadedPage) => markdownToEmit(loaded, getMarkdown(editor));
/** The page as the editor reads it back. */
const reading = (markdown: string) => serializer.serialize(createDocument(parser.parse(markdown.replaceAll('\r\n', '\n')), editor.schema));
const page = (name: string) => {
  const found = DEVELOPER_PAGES.find((candidate) => candidate.name.includes(name));
  if (!found) throw new Error(`No page named ${name}`);
  return found.source;
};

const LINE = /\r\n|\n/;
/** The lines of `source` that are not in `saved`, blank ones aside. */
const lostLines = (source: string, saved: string): string[] => {
  const left = new Map<string, number>();
  for (const line of saved.split(LINE)) left.set(line, (left.get(line) ?? 0) + 1);
  return source.split(LINE).filter((line) => {
    if (line.trim() === '') return false;
    const count = left.get(line) ?? 0;
    left.set(line, count - 1);
    return count <= 0;
  });
};
const LINK_DEFINITION = /^\[([^\]]+)\]: /;
/** `source` without the link definitions `saved` leaves out, which nothing there may still use. */
const withoutUnused = (source: string, saved: string): string => {
  const left = new Set(saved.split(LINE));
  const used = new Set(
    [...readerNodes(readerTree(saved))].flatMap((node) => ('identifier' in node && node.type !== 'definition' ? [node.identifier] : [])),
  );
  return source
    .split(/(?<=\n)/)
    .filter((line) => {
      const label = LINK_DEFINITION.exec(line)?.[1];
      if (label === undefined || left.has(line.trimEnd())) return true;
      expect(used).not.toContain(label.toLowerCase());
      return false;
    })
    .join('');
};
/** Runs of lines with no blank line in them. */
const paragraphs = (text: string) => text.split(/(?:\r?\n[ \t]*){2,}/).filter((run) => run.trim() !== '');
/** The source from the first line an edit changed to the last. */
const changedSource = (source: string, saved: string): string => {
  const before = source.split(LINE);
  const after = saved.split(LINE);
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = 0;
  while (end < before.length - start && end < after.length - start && before.at(-1 - end) === after.at(-1 - end)) end++;
  return before.slice(start, before.length - end).join('\n');
};

/** Each top-level block that holds text: its index, node, and where its first text starts and last text ends. */
const textBlocks = (doc: PMNode) => {
  const found: Array<{ index: number; node: PMNode; from: number; to: number }> = [];
  doc.forEach((node, offset, index) => {
    let from = -1;
    let to = -1;
    node.descendants((child, position) => {
      if (!child.isText) return;
      if (from < 0) from = offset + 1 + position;
      to = offset + 1 + position + child.nodeSize;
    });
    if (from >= 0) found.push({ index, node, from, to });
  });
  return found;
};

const PAGES = [
  ...DEVELOPER_PAGES,
  ...DEVELOPER_PAGES.filter(({ name }) => /README|reference links/.test(name)).map((entry) => ({
    ...entry,
    name: `${entry.name}, CRLF`,
    source: entry.source.replaceAll('\n', '\r\n'),
  })),
];

describe('the serializer alone rewrites the page around an edit', () => {
  it.each(PAGES)('$name: $rewrittenLines lines', ({ source, rewrittenLines }) => {
    const loaded = load(source);
    expect(lostLines(source, loaded.serialized)).toHaveLength(rewrittenLines);
    const last = textBlocks(editor.state.doc).at(-1);
    editor.view.dispatch(editor.state.tr.insertText('x', last?.to));
    const lost = lostLines(source, asBefore(loaded));
    const own = paragraphs(source).length;
    expect(lost.length).toBeGreaterThanOrEqual(rewrittenLines === 0 ? 0 : Math.min(rewrittenLines, own) - 2);
  });
});

describe('one edit, one block', () => {
  it.each(PAGES)('$name', ({ source }) => {
    const count = textBlocks(load(source).doc).length;
    expect(count).toBeGreaterThan(3);
    for (let block = 0; block < count; block++)
      for (const at of ['from', 'to'] as const) {
        const loaded = load(source);
        const target = textBlocks(editor.state.doc)[block];
        if (!target) throw new Error('The page changed between loads');
        editor.view.dispatch(editor.state.tr.insertText('x', target[at]));
        const { markdown, rewritten } = emitPreservingSource(editor, loaded);
        const changed = changedSource(withoutUnused(source, markdown), markdown);
        const context = `block ${target.index} (${target.node.type.name}), ${at}: ${changed}`;
        expect(changed, context).not.toBe('');
        // Nothing outside the block: at most the runs of lines it was written with.
        expect(paragraphs(changed).length, context).toBeLessThanOrEqual(
          paragraphs(serializer.serialize(target.node.type.schema.node('doc', null, target.node))).length,
        );
        expect(reading(markdown), context).toBe(reading(asBefore(loaded)));
        expect(rewritten, context).toEqual([]);
        editor.commands.undo();
        expect(emitPreservingSource(editor, loaded)).toEqual({ markdown: source, rewritten: [] });
      }
  });
});

/** Types `typed` right after `text`. */
const type = (text: string, typed: string) => {
  let at = -1;
  editor.state.doc.descendants((node, position) => {
    if (node.isText && at < 0 && node.text?.includes(text)) at = position + (node.text.indexOf(text) + text.length);
  });
  if (at < 0) throw new Error(`No ${text}`);
  editor.view.dispatch(editor.state.tr.insertText(typed, at));
};
/** Deletes the top-level block that says `text`. */
const remove = (text: string) => {
  editor.state.doc.forEach((node, offset) => {
    if (node.textContent.includes(text)) editor.view.dispatch(editor.state.tr.delete(offset, offset + node.nodeSize));
  });
};
/** Deletes everything after `text` in its paragraph. */
const removeAfter = (text: string) => {
  let from = -1;
  let to = -1;
  editor.state.doc.descendants((node, position) => {
    if (from >= 0 || !node.isTextblock || !node.textContent.includes(text)) return;
    from = position + 1 + node.textContent.indexOf(text) + text.length;
    to = position + 1 + node.content.size;
  });
  if (from < 0) throw new Error(`No ${text}`);
  editor.view.dispatch(editor.state.tr.delete(from, to));
};

describe('what an edit keeps', () => {
  it('writes the whole page as it was, with only the edited paragraph changed', () => {
    const source = page('Prettier');
    const loaded = load(source);
    type('before you upgrade', ' or roll back');
    expect(emitPreservingSource(editor, loaded).markdown).toBe(source.replace('before you upgrade', 'before you upgrade or roll back'));
  });

  it('link definitions and the reference links of the other paragraphs', () => {
    const source = page('reference links');
    const loaded = load(source);
    type('Tokens expire', ' quickly');
    expect(emitPreservingSource(editor, loaded).markdown).toBe(
      source
        .replace(
          'Tokens expire after an hour. The [OAuth guide][oauth]',
          'Tokens expire quickly after an hour. The [OAuth guide](https://oauth.example.test/guide)',
          // Nothing else used its definition.
        )
        .replace(/^\[oauth\]: .*\n/m, ''),
    );
  });

  it('attributes on emphasis (#575) and a component in a list item (#871) that were not edited', () => {
    const source = page('#871');
    const loaded = load(source);
    type('Read this', ' page');
    expect(emitPreservingSource(editor, loaded)).toEqual({ markdown: source.replace('Read this', 'Read this page'), rewritten: [] });
  });

  it('says so when two source paragraphs cannot be told apart and one of them is edited', () => {
    const image = '![Plan](/plan.png)';
    const source = `Read the [docs][d] first. ${image}\n\nThen the [guide][d]. ${image}\n\n[d]: /docs\n`;
    const loaded = load(source);
    type('Read', ' all of');
    const { markdown, rewritten } = emitPreservingSource(editor, loaded);
    expect(reading(markdown)).toBe(reading(asBefore(loaded)));
    expect(rewritten).toEqual([
      {
        before: `Read the [docs][d] first. ${image}\n\nThen the [guide][d]. ${image}`,
        after: `Read all of the [docs](/docs) first.\n\n${image}\n\nThen the [guide](/docs).\n\n${image}`,
      },
    ]);
  });

  it('extra blank lines around the edited block', () => {
    const source = page('setext');
    const loaded = load(source);
    type('Every release starts', ' fresh');
    expect(emitPreservingSource(editor, loaded).markdown).toBe(source.replace('Every release starts', 'Every release starts fresh'));
  });

  it('CRLF line endings', () => {
    const source = page('an Arabic README').replaceAll('\n', '\r\n');
    const loaded = load(source);
    type('مكتبة الدفاتر', ' الجديدة');
    expect(emitPreservingSource(editor, loaded).markdown).toBe(source.replace('مكتبة الدفاتر', 'مكتبة الدفاتر الجديدة'));
  });

  it('a paragraph being typed that ends in a space', () => {
    const source = page('Prettier');
    const loaded = load(source);
    type('before you upgrade.', ' ');
    const { markdown, rewritten } = emitPreservingSource(editor, loaded);
    expect(rewritten).toEqual([]);
    expect(lostLines(source, markdown).length).toBeLessThanOrEqual(1);
  });
});

describe('structural edits', () => {
  const paragraph = (text: string) => editor.schema.node('paragraph', null, editor.schema.text(text));
  const startOf = (index: number) => {
    let at = 0;
    for (let before = 0; before < index; before++) at += editor.state.doc.child(before).nodeSize;
    return at;
  };
  const last = () => textBlocks(editor.state.doc).at(-1) as ReturnType<typeof textBlocks>[number];
  /** Each edit, and how many loaded blocks it touches. */
  const EDITS: ReadonlyArray<readonly [string, () => void]> = [
    ['delete the second block', () => void editor.view.dispatch(editor.state.tr.delete(startOf(1), startOf(2)))],
    ['delete the last block', () => void editor.view.dispatch(editor.state.tr.delete(startOf(last().index), startOf(last().index + 1)))],
    ['insert a paragraph at the start', () => void editor.view.dispatch(editor.state.tr.insert(0, paragraph('New.')))],
    ['insert a paragraph in the middle', () => void editor.view.dispatch(editor.state.tr.insert(startOf(2), paragraph('New.')))],
    ['insert a paragraph at the end', () => void editor.view.dispatch(editor.state.tr.insert(editor.state.doc.content.size, paragraph('New.')))],
    ['insert an empty paragraph', () => void editor.view.dispatch(editor.state.tr.insert(startOf(2), editor.schema.node('paragraph')))],
    ['split the last paragraph', () => void editor.view.dispatch(editor.state.tr.split(last().from + 4))],
    [
      'move the first block to the end',
      () => {
        const first = editor.state.doc.child(0);
        editor.view.dispatch(editor.state.tr.insert(editor.state.doc.content.size, first).delete(0, first.nodeSize));
      },
    ],
  ];

  it.each(EDITS)('%s', (_name, edit) => {
    for (const { name, source } of PAGES) {
      const loaded = load(source);
      edit();
      const { markdown, rewritten } = emitPreservingSource(editor, loaded);
      expect(reading(markdown), name).toBe(reading(asBefore(loaded)));
      expect(rewritten, name).toEqual([]);
      // At most the lines of the one block it touched.
      const longest = Math.max(...loaded.doc.children.map((node) => node.textContent.split(LINE).length + node.childCount * 2));
      expect(lostLines(withoutUnused(source, markdown), markdown).length, `${name}\n${markdown}`).toBeLessThanOrEqual(longest);
      editor.commands.undo();
      expect(emitPreservingSource(editor, loaded).markdown, name).toBe(source);
    }
  });

  it('joining two paragraphs rewrites those two', () => {
    const source = page('reference links');
    const loaded = load(source);
    editor.view.dispatch(editor.state.tr.join(startOf(2)));
    const { markdown } = emitPreservingSource(editor, loaded);
    expect(lostLines(withoutUnused(source, markdown), markdown)).toHaveLength(3);
  });

  it('a list typed right after a kept `*` list does not join it', () => {
    const source = '# Steps\n\n* One\n* Two\n\nLast _words_.\n';
    const loaded = load(source);
    const { schema } = editor;
    const item = schema.node('listItem', null, paragraph('New'));
    editor.view.dispatch(editor.state.tr.insert(startOf(2), schema.node('bulletList', null, item)));
    const { markdown } = emitPreservingSource(editor, loaded);
    expect(reading(markdown)).toBe(reading(asBefore(loaded)));
    expect(createDocument(parser.parse(markdown), schema).children.map(({ type }) => type.name)).toEqual([
      'heading',
      'bulletList',
      'bulletList',
      'paragraph',
    ]);
  });

  it('an emptied page is empty, link definitions included', () => {
    const loaded = load(page('reference links'));
    editor.commands.clearContent();
    expect(emitPreservingSource(editor, loaded).markdown).toBe('');
  });
});

/*
 * The editor has no footnotes: it reads `[^1]: Some text` as a paragraph, and `[^1]: /spec`
 * as a link definition. The published reader has them (remark-gfm), so these check what its
 * parser makes of the saved page too.
 */
describe('footnotes', () => {
  /** Text readers see right after a footnote's marker that is the address of a link. */
  const strayText = (markdown: string) => {
    const nodes = [...readerNodes(readerTree(markdown))];
    return nodes.filter((node, index) => node.type === 'text' && node.value.startsWith('(') && nodes[index - 1]?.type === 'footnoteReference');
  };
  const SOURCE = '# Limits\n\nUse _short_ names.\n\nKeys expire.[^1]\n\n[^1]: After ninety days.\n';

  it('are kept when another block is edited', () => {
    const loaded = load(SOURCE);
    type('Limits', 'x');
    expect(emitPreservingSource(editor, loaded)).toEqual({ markdown: SOURCE.replace('Limits', 'Limitsx'), rewritten: [] });
  });

  it('are kept with a reference link in their text', () => {
    const source = `${SOURCE.replace('After ninety days.', 'After [ninety days][d], or sooner.')}\n[d]: /days\n`;
    const loaded = load(source);
    type('Limits', 'x');
    expect(emitPreservingSource(editor, loaded)).toEqual({ markdown: source.replace('Limits', 'Limitsx'), rewritten: [] });
  });

  it('an edited one stays a footnote (#1058), and only it changes', () => {
    const loaded = load(SOURCE);
    type('ninety days', ' or so');
    expect(emitPreservingSource(editor, loaded)).toEqual({
      markdown: SOURCE.replace('ninety days', 'ninety days or so'),
      rewritten: [],
    });
  });

  it('are still called from a paragraph that is edited', () => {
    const loaded = load(SOURCE);
    type('Keys expire', ' soon');
    expect(emitPreservingSource(editor, loaded)).toEqual({ markdown: SOURCE.replace('Keys expire', 'Keys expire soon'), rewritten: [] });
  });

  // Nothing calls it any more, and readers are not shown such a footnote.
  it.each([
    ['edited out', () => removeAfter('Keys expire'), 'Keys expire\n\n'],
    ['removed', () => remove('Keys expire'), ''],
  ])('one whose call was %s stays on the published page', (_name, edit, call) => {
    const loaded = load(SOURCE);
    edit();
    const { markdown, rewritten } = emitPreservingSource(editor, loaded);
    expect(markdown).toBe(`# Limits\n\nUse _short_ names.\n\n${call}\\[^1\\]: After ninety days.\n`);
    expect(rewritten).toEqual([{ before: '[^1]: After ninety days.', after: '\\[^1\\]: After ninety days.' }]);
    expect(readerBlocks(markdown).at(-1)).toBe(readerBlocks(asBefore(loaded)).at(-1));
  });

  const written = (text: string) => ({ before: text, after: text.replaceAll(/\[(\^\w+)\]/g, '\\[$1\\]') });
  const EDITS = [
    ['edited', () => type('Keys expire', ' soon')],
    ['edited out', () => removeAfter('Keys expire')],
    ['removed', () => remove('Keys expire')],
  ] as const;

  describe.each(EDITS)('when their only call is %s', (name, edit) => {
    it.each([
      ['two calls that touch', 'Keys expire.[^1][^2]', ['[^1]: After ninety days.', '[^2]: Sooner on request.']],
      ['three calls that touch', 'Keys expire.[^1][^2][^3]', ['[^1]: After ninety days.', '[^2]: Sooner on request.', '[^3]: Never for owners.']],
      ['a call and a link that touch', 'Keys expire.[^1][docs](/x)', ['[^1]: After ninety days.']],
      ['a call and a parenthesis that touch', 'Keys expire.[^1](see below)', ['[^1]: After ninety days.']],
      ['a call after a code span', 'Keys expire `` ` `` often.[^1]', ['[^1]: After ninety days.']],
      ['footnotes that call each other', 'Keys expire.[^1]', ['[^1]: After ninety days.[^2]', '[^2]: Sooner on request.']],
    ])('%s: every footnote stays on the published page', (_case, calls, footnotes) => {
      const loaded = load(`# Limits\n\nUse _short_ names.\n\n${calls}\n\n${footnotes.join('\n\n')}\n`);
      edit();
      const { markdown, rewritten } = emitPreservingSource(editor, loaded);
      expect(lostReaderWords([asBefore(loaded)], markdown)).toEqual([]);
      expect(markdown).toContain('Use _short_ names.');
      if (name !== 'edited') expect(rewritten).toEqual(footnotes.map(written));
      // The editor would read `[^1](see below)` as a link: it stays text, and that is reported.
      else if (calls.includes('(see'))
        expect(rewritten).toEqual([{ before: calls, after: 'Keys expire soon.\\[^1\\](see below)' }, ...footnotes.map(written)]);
      else expect({ markdown, rewritten }).toEqual({ markdown: loaded.source.replace('Keys expire', 'Keys expire soon'), rewritten: [] });
    });

    // What is left names the footnote, and nothing says whether that is a call: saved as before.
    it.each([
      ['a tilde fence', '~~~\nKeys.[^1]\n~~~'],
      ['a four-backtick fence', '````\nKeys.[^1]\n````'],
      ['indented code', '    Keys.[^1]'],
      ['a double-backtick span', 'Write `` Keys.[^1] `` for it.'],
      ['a backtick span', 'Write `Keys.[^1]` for it.'],
      ['a link title', 'Read [this](/x "Keys.[^1]") too.'],
      ['an image description', 'See ![Keys.[^1]](/x.png)'],
      ['the address of a link', 'Read [this](/x[^1]) too.'],
      ['an address after a space', 'Read [this]( /x[^1]) too.'],
      ['an address after a line break', 'Read [this](\n/x[^1]) too.'],
      ['an address in angle brackets', 'Read [this](<../x y[^1]>) too.'],
      ['a bare address', 'Read https://example.com/keys[^1] too.'],
      ['an address that is no link', 'Read this](https://example.com)[^1] too.'],
      ['a label with a space, which is no call,', 'Read [^1 ] and [ ^1] too.'],
      ['the opening line of a fence', '```sh Keys.[^1]\nls\n```'],
      ['a comment', 'See <!-- Keys.[^1] --> this.'],
      ['an attribute', 'See <Tooltip tip="Keys.[^1]">this</Tooltip>.'],
      ['an attribute with a tag end in it', 'See <strong title="a > b [^1]">this</strong>.'],
      ['an HTML block', '<div>\nKeys.[^1]\n</div>'],
      ['a table cell past the last column', '| a |\n| - |\n| b | Keys.[^1] |'],
      ['a footnote that calls itself', '[^2]: Other.[^1]'],
      ['a footnote whose label a quote defined first', '> [^3]: In a quote.\n\nSee more.[^3]\n\n[^3]: Some other text.[^1]'],
      ['the label of a footnote right inside another', 'See more.[^3]\n\n[^3]: [^1]: Nested.'],
    ])('and %s names one, it stays on the published page', (label, block) => {
      const loaded = load(`# Limits\n\nUse _short_ names.\n\nKeys expire.[^1]\n\n${block}\n\n[^1]: After ninety days.[^2]\n`);
      edit();
      const { markdown } = emitPreservingSource(editor, loaded);
      // With its call kept, the page is as it was loaded: readers were never shown the second [^3].
      const isAsLoaded = name === 'edited' && label === 'a footnote whose label a quote defined first';
      if (isAsLoaded) expect(markdown).toBe(loaded.source.replace('Keys expire', 'Keys expire soon'));
      expect(lostReaderWords([asBefore(loaded)], markdown)).toEqual(isAsLoaded ? ['Some', 'other', 'text'] : []);
    });

    it.each([
      ['further into a paragraph', 'Keys expire\n    [^1]: soon.'],
      ['in a quote', '> Keys expire\n>     [^1]: soon.'],
      ['in a quote in a quote', '> > Keys expire\n> >     [^1]: soon.'],
      ['in a list', '- Keys expire\n      [^1]: soon.'],
      ['in a quote in a list', '- > Keys expire\n  >     [^1]: soon.'],
      ['in a list in a quote', '> - Keys expire\n>       [^1]: soon.'],
      ['after a number that opens no list', 'Keys expire\n2. [^1]: soon.'],
      ['after such a number under another footnote', '[^2]: Keys expire\n2. [^1]: soon.'],
    ])('and it looks like a footnote itself, %s, the footnote stays on the published page', (_case, call) => {
      const loaded = load(`# Limits\n\nUse _short_ names.\n\n${call}\n\n[^1]: After ninety days.\n`);
      edit();
      expect(lostReaderWords([asBefore(loaded)], emitPreservingSource(editor, loaded).markdown)).toEqual([]);
    });
  });

  it('one still called in plain text is kept when another call is edited', () => {
    const source =
      'Use _short_ names.\n\nKeys expire.[^1][^2]\n\nRun `keys`, then wait.[^1][^2]\n\n[^1]: After _ninety_ days.\n\n[^2]: Sooner, on request.\n';
    const loaded = load(source);
    type('Keys expire', ' soon');
    expect(emitPreservingSource(editor, loaded)).toEqual({ markdown: source.replace('Keys expire', 'Keys expire soon'), rewritten: [] });
  });

  it.each([
    ['a list', '* Listed.[^1]\n* Two\n\n  [^1]: In a list.'],
    ['a quote', '> Quoted.[^1]\n>\n> [^1]: In a quote.'],
  ])('one in %s goes with it, and the rest is kept', (_case, block) => {
    const source = `Use _short_ names.\n\n${block}\n\nThe _end_.\n`;
    const loaded = load(source);
    type('ted', 'x');
    const { markdown, rewritten } = emitPreservingSource(editor, loaded);
    // Its call is only text now, which is said.
    expect(rewritten).toEqual([{ before: block, after: expect.stringContaining('\\[^1\\]') }]);
    expect(lostLines(source.replace(block, ''), markdown)).toEqual([]);
    expect(lostReaderWords([asBefore(loaded)], markdown)).toEqual([]);
  });

  it('of two in one paragraph, the one no longer called is written as text and the other stays', () => {
    const loaded = load(
      'Use _short_ names.\n\nKeys <kbd>K</kbd> expire.[^1]\n\nLocks too.[^2]\n\n[^1]: After ninety days.\n[^2]: Sooner on request.\n',
    );
    remove('expire');
    const { markdown, rewritten } = emitPreservingSource(editor, loaded);
    expect(markdown).toBe('Use _short_ names.\n\nLocks too.[^2]\n\n\\[^1\\]: After ninety days.\n[^2]: Sooner on request.\n');
    expect(rewritten).toEqual([
      {
        before: '[^1]: After ninety days.\n[^2]: Sooner on request.',
        after: '\\[^1\\]: After ninety days.\n[^2]: Sooner on request.',
      },
    ]);
    expect(lostReaderWords([asBefore(loaded)], markdown)).toEqual([]);
  });

  // A footnote takes in the line after it, so text there is hidden when nothing calls that footnote.
  describe.each([
    ['edited out', () => removeAfter('Keys expire')],
    ['removed', () => remove('Keys expire')],
  ])('of two in one paragraph, when the call to the lower one is %s', (_name, edit) => {
    it.each([
      ['is called by nothing', '[^a]: Old note.\n[^b]: After ninety days.', []],
      [
        'is called only by one nothing calls',
        '[^a]: Old note.\n[^b]: After ninety days.\n\n[^c]: Look at this one.[^a]',
        ['Look', 'at', 'this', 'one'],
      ],
      ['has the label of an earlier one', '> [^a]: In a quote.\n\nMore.[^a]\n\n[^a]: Old note.\n[^b]: After ninety days.', []],
    ])('both stay on the published page although the upper one %s', (_case, footnotes, neverShown) => {
      const loaded = load(`Use _short_ names.\n\nKeys expire.[^b]\n\n${footnotes}\n`);
      edit();
      // A footnote nothing called when the page was loaded, in a paragraph of its own, stays as it was.
      expect(lostReaderWords([asBefore(loaded)], emitPreservingSource(editor, loaded).markdown)).toEqual(neverShown);
    });
  });

  // The page the browser check used (#1012).
  describe('on a page with two, one called twice', () => {
    const LIMITS =
      '# Limits and footnotes\n\nA file holds 10,000 rows[^rows]. A link works for 7 days[^days].\n\nSee the [pricing page][pricing] and the [status page][status].\n\n## Larger files\n\nAsk for a larger limit[^rows].\n\n[^rows]: Counted after filters are applied.\n[^days]: Counted from the moment the email is sent.\n\n[pricing]: https://example.com/pricing "Harbor pricing"\n[status]: https://status.example.com\n';
    const FIRST = 'A file holds 10,000 rows[^rows]. A link works for 7 days[^days].';
    const calls = (markdown: string) =>
      [...readerNodes(readerTree(markdown))].flatMap((node) => (node.type === 'footnoteReference' ? [node.identifier] : []));

    it('one word edited in the paragraph with one call changes only that word', () => {
      const loaded = load(LIMITS);
      type('Ask for', ' now');
      expect(emitPreservingSource(editor, loaded)).toEqual({ markdown: LIMITS.replace('Ask for', 'Ask for now'), rewritten: [] });
    });

    it('one word edited in the paragraph with two calls changes only that word, and every call still works', () => {
      const loaded = load(LIMITS);
      type('A file holds', ' up to');
      const { markdown, rewritten } = emitPreservingSource(editor, loaded);
      expect(markdown).toBe(LIMITS.replace('A file holds', 'A file holds up to'));
      expect(rewritten).toEqual([]);
      expect(calls(markdown)).toEqual(['rows', 'days', 'rows']);
    });

    it('the paragraph with two calls removed leaves the footnote the other one calls', () => {
      const loaded = load(LIMITS);
      remove('A file holds');
      const { markdown } = emitPreservingSource(editor, loaded);
      expect(calls(markdown)).toEqual(['rows']);
      expect(markdown).toContain('\n[^rows]: Counted after filters are applied.\n\\[^days\\]: Counted from the moment the email is sent.\n');
      expect(lostReaderWords([asBefore(loaded)], markdown)).toEqual([]);
    });

    it('a call that cannot be kept is reported with the original of its paragraph', () => {
      const loaded = load(LIMITS);
      type('10,000 rows', ' [^rows]');
      const { markdown, rewritten } = emitPreservingSource(editor, loaded);
      const now = 'A file holds 10,000 rows \\[^rows\\]\\[^rows\\]. A link works for 7 days[^days].';
      expect(markdown).toBe(LIMITS.replace(FIRST, now));
      expect(rewritten).toEqual([{ before: FIRST, after: now }]);
    });

    it('two such paragraphs next to each other are each reported with their own text', () => {
      const loaded = load(LIMITS.replace('See the [pricing page][pricing] and the [status page][status].', 'Paid plans hold more[^rows].'));
      type('10,000 rows', ' [^rows]');
      type('Paid plans', ' [^rows]');
      expect(emitPreservingSource(editor, loaded).rewritten).toEqual([
        { before: FIRST, after: 'A file holds 10,000 rows \\[^rows\\]\\[^rows\\]. A link works for 7 days[^days].' },
        { before: 'Paid plans hold more[^rows].', after: 'Paid plans \\[^rows\\] hold more\\[^rows\\].' },
      ]);
    });

    it('when the whole page is saved as before, the review has the original of every call', () => {
      const loaded = load(LIMITS.replace('footnotes\n', 'footnotes\r\n'));
      type('A file holds', ' up to');
      const { markdown, rewritten } = emitPreservingSource(editor, loaded);
      expect(markdown).toBe(asBefore(loaded));
      expect(rewritten.map(({ before }) => before)).toEqual([
        FIRST,
        'See the [pricing page][pricing] and the [status page][status].',
        'Ask for a larger limit[^rows].',
        '[^rows]: Counted after filters are applied.\n[^days]: Counted from the moment the email is sent.',
        '[pricing]: https://example.com/pricing "Harbor pricing"\n[status]: https://status.example.com',
      ]);
    });

    it('a paragraph that is split or moved keeps its calls', () => {
      let loaded = load(LIMITS);
      let at = -1;
      editor.state.doc.descendants((node, position) => {
        if (node.isText && node.text?.includes('A link works')) at = position + node.text.indexOf('A link works');
      });
      editor.view.dispatch(editor.state.tr.split(at));
      expect(calls(emitPreservingSource(editor, loaded).markdown)).toEqual(['rows', 'days', 'rows']);

      loaded = load(LIMITS);
      const paragraph = editor.state.doc.child(1);
      const from = editor.state.doc.child(0).nodeSize;
      editor.view.dispatch(editor.state.tr.delete(from, from + paragraph.nodeSize).insert(0, paragraph));
      const { markdown, rewritten } = emitPreservingSource(editor, loaded);
      expect(markdown.startsWith(`${FIRST}\n\n# Limits`)).toBe(true);
      expect(calls(markdown)).toEqual(['rows', 'days', 'rows']);
      expect(rewritten).toEqual([]);
    });
  });

  it.each([
    ['is only text there', 'Write \\[^1], not a call.[^1]', 'Write'],
    ['is also in code there', 'Write `[^1]` for one.[^1]', 'Write'],
    ['is next to a price', 'It costs $10.[^1]', 'It costs'],
    ['is in a table', '| Plan | Days |\n| --- | --- |\n| Free | Ninety[^1] |', 'Free'],
    ['is typed again', 'Keys expire.[^1]', 'Keys expire', ' [^1]'],
    ['would open the paragraph as a footnote', 'Keys [^1]: they expire.', 'Keys', null],
  ])('a call in an edited block is one to readers or is reported: %s', (_case, block, at, typed: string | null = 'x') => {
    const loaded = load(`Use _short_ names.\n\n${block}\n\nMore.[^1]\n\n[^1]: After ninety days.\n`);
    if (typed === null) {
      editor.state.doc.descendants((node, position) => {
        if (node.isText && node.text?.startsWith(`${at} `)) editor.view.dispatch(editor.state.tr.delete(position, position + at.length + 1));
      });
    } else type(at, typed);
    const { markdown, rewritten } = emitPreservingSource(editor, loaded);
    const called = [...readerNodes(readerTree(markdown))].filter(({ type: kind }) => kind === 'footnoteReference').length;
    expect(markdown).toContain('[^1]: After ninety days.');
    expect(called === 2 ? [] : rewritten.map(({ before }) => before)).toEqual(called === 2 ? [] : [block]);
    expect(lostReaderWords([asBefore(loaded)], markdown)).toEqual([]);
  });

  it('indented code that is not theirs is kept when what is before it is edited', () => {
    const source = `${SOURCE}\nThen run:\n\n    pnpm install\n`;
    const loaded = load(source);
    type('Then run', ' this');
    expect(emitPreservingSource(editor, loaded)).toEqual({ markdown: source.replace('Then run', 'Then run this'), rewritten: [] });
  });

  it('one called from the second paragraph of another stays when that paragraph leaves its footnote', () => {
    const source = 'Use _short_ names.\n\nKeys expire.[^1]\n\n[^1]: After ninety days.\n\n    Or sooner.[^2]\n\n[^2]: On request.\n';
    for (const edit of [
      () => type('ninety', ' or so'),
      () => remove('Keys expire'),
      () => remove('ninety'),
      () =>
        editor.view.dispatch(
          editor.state.tr.insert(
            editor.state.doc.content.size - editor.state.doc.child(3).nodeSize - editor.state.doc.child(4).nodeSize,
            editor.schema.node('paragraph', null, editor.schema.text('New.')),
          ),
        ),
    ]) {
      const loaded = load(source);
      edit();
      expect(lostReaderWords([asBefore(loaded)], emitPreservingSource(editor, loaded).markdown)).toEqual([]);
    }
  });

  describe.each([
    ['an address', 'https://example.com/spec'],
    ['one word', 'Soon'],
  ])('%s, which is a link definition where there are no footnotes', (_name, text) => {
    const source = `Use _short_ names.\n\nSee the spec.[^1]\n\nAnd again.[^1]\n\n[^1]: ${text}\n`;

    it('is kept when neither it nor its call is edited', () => {
      const loaded = load(source);
      type('short', 'er');
      const { markdown, rewritten } = emitPreservingSource(editor, loaded);
      expect(rewritten).toEqual([]);
      expect(readerBlocks(markdown).slice(1)).toEqual(readerBlocks(source).slice(1));
    });

    it.each([
      ['called twice', source],
      ['called once', source.replace('And again.[^1]\n\n', '')],
      ['called in another case', source.replace('And again.[^1]', 'And [^N].').replace('spec.[^1]', 'spec.[^n]').replace('[^1]:', '[^n]:')],
    ])('is kept, with no stray text on the published page, when a call is edited: %s', (_case, called) => {
      const loaded = load(called);
      type('See the spec', ' now');
      const { markdown, rewritten } = emitPreservingSource(editor, loaded);
      expect(strayText(markdown)).toEqual([]);
      expect({ markdown, rewritten }).toEqual({ markdown: called.replace('See the spec', 'See the spec now'), rewritten: [] });
    });
  });

  it('do not take in the indented code that was not next to them', () => {
    const source = `${SOURCE}\nThen run:\n\n    pnpm install\n`;
    const loaded = load(source);
    remove('Then run');
    const { markdown } = emitPreservingSource(editor, loaded);
    expect(markdown).toBe(asBefore(loaded));
    expect(readerTree(markdown).children.at(-1)?.type).toBe('code');
  });
});

describe('link definitions, which the visual editor never shows', () => {
  const SOURCE = 'See [the plan][p].\n\n[p]: https://internal.example/plan\n';

  it('go with everything that used them: select all, then type', () => {
    const loaded = load(SOURCE);
    editor.chain().selectAll().insertContent('New.').run();
    expect(emitPreservingSource(editor, loaded)).toEqual({ markdown: 'New.\n', rewritten: [] });
  });

  it('go with the only paragraph that used them, one by one', () => {
    const source = 'Use _short_ names.\n\nSee [the plan][P].\n\n![][i]\n\n[o]: /other\n[p]: https://internal.example/plan\n[i]: /i.png\n\nSee [o].\n';
    const loaded = load(source);
    remove('the plan');
    editor.state.doc.forEach((node, offset) => {
      if (node.type.name.toLowerCase().includes('image')) editor.view.dispatch(editor.state.tr.delete(offset, offset + node.nodeSize));
    });
    expect(emitPreservingSource(editor, loaded).markdown).toBe('Use _short_ names.\n\n[o]: /other\n\nSee [o].\n');
  });

  it('stay while another paragraph uses them', () => {
    const source = SOURCE.replace('\n\n', '\n\nAlso [read it][p].\n\n');
    const loaded = load(source);
    remove('See');
    expect(emitPreservingSource(editor, loaded).markdown).toBe('Also [read it][p].\n\n[p]: https://internal.example/plan\n');
  });

  it('stay when nothing used them', () => {
    const source = 'Use _short_ names.\n\n[//]: # (Reviewed in May)\n\nThe end.\n';
    const loaded = load(source);
    type('The end', ' now');
    expect(emitPreservingSource(editor, loaded).markdown).toBe(source.replace('The end', 'The end now'));
  });

  it.each([
    ['a tilde fence', '~~~\n[p]\n~~~'],
    ['indented code', '    [p]'],
    ['a double-backtick span', 'Write `` [p] `` for it.'],
    ['an attribute', 'See <strong title="a > b [p]">this</strong>.'],
    ['a second definition, right under a heading,', '# Plans\n[p]: https://internal.example/old'],
  ])('go although %s names them', (_case, block) => {
    const loaded = load(`Use _short_ names.\n\nSee [the plan][p].\n\n${block}\n\n[p]: https://internal.example/plan\n`);
    remove('the plan');
    expect(emitPreservingSource(editor, loaded).markdown).not.toContain('internal.example');
  });

  it.each([
    ['further into a paragraph', 'Read\n[p]: it is long.'],
    ['and in the address of a link', 'Read [p] and [it](/x[p]).'],
  ])('go when their last use is %s', (_case, use) => {
    const loaded = load(`Use _short_ names.\n\n${use}\n\n[p]: https://internal.example/plan\n`);
    remove('Read');
    expect(emitPreservingSource(editor, loaded).markdown).not.toContain('internal.example');
  });

  it.each([
    ['in both blocks', '  [key: string]: string;', '  [key: string]: number;', 'const keys'],
    ['in one, and used in the edited text', '  [id]: 1,', '  other: 2,', 'Read'],
  ])('are not the lines of code that look like one: %s', (_case, first, second, edited) => {
    const source = `Use _short_ names.\n\nRead \`rows[id]\` first.\n\n\`\`\`ts\nconst keys = {\n${first}\n};\n\`\`\`\n\n\`\`\`ts\nconst locks = {\n${second}\n};\n\`\`\`\n`;
    const loaded = load(source);
    type(edited, 'x');
    expect(emitPreservingSource(editor, loaded)).toEqual({ markdown: source.replace(edited, `${edited}x`), rewritten: [] });
  });

  it('go when their label is code', () => {
    const loaded = load('Use _short_ names.\n\nSee [`keys`].\n\n[`keys`]: https://internal.example/plan\n');
    remove('See');
    expect(emitPreservingSource(editor, loaded).markdown).toBe('Use _short_ names.\n');
  });

  it('go from a quote nobody edited, which is then written as before', () => {
    const source = 'See [the plan][p].\n\n> Some _words_.\n>\n> [p]: https://internal.example/plan\n\nUse _short_ names.\n';
    const loaded = load(source);
    remove('the plan');
    const { markdown, rewritten } = emitPreservingSource(editor, loaded);
    expect(markdown).toBe('> Some *words*.\n\nUse _short_ names.\n');
    expect(rewritten).toHaveLength(1);
  });

  it('one the editor reads as text is kept, and an image is not taken for its definition', () => {
    const source = 'Use _short_ names.\n\n![Plan]\n\n[plan]: /plan.png\n\n![Map][m]\n\n[m]: </our map.png>\n';
    const loaded = load(source);
    type('Use', ' only');
    expect(emitPreservingSource(editor, loaded)).toEqual({ markdown: source.replace('Use _short_', 'Use only *short*'), rewritten: [] });
  });
});

describe('a page that saves as it was written', () => {
  it.each([
    ['hard-wrapped, English', HARD_WRAPPED_EN],
    ['hard-wrapped, Arabic', HARD_WRAPPED_AR],
    ['imported introduction', IMPORTED_INTRODUCTION],
    ['imported quickstart', IMPORTED_QUICKSTART],
    ['starter page', STARTER_GETTING_STARTED_CONTENT],
    ['starter FAQ', STARTER_FAQ_CONTENT],
    ['developer page', page('already round-trips')],
  ])('%s: takes no extra work', (_name, source) => {
    const loaded = load(source);
    const exact = loaded.serialized === source.trimEnd();
    editor.view.dispatch(editor.state.tr.insertText('x', textBlocks(editor.state.doc)[0]?.to));
    const parse = vi.spyOn(parser, 'parse');
    const { markdown, rewritten } = emitPreservingSource(editor, loaded);
    expect(exact).toBe(true);
    expect(parse).not.toHaveBeenCalled();
    expect(markdown).toBe(asBefore(loaded));
    expect(rewritten).toEqual([]);
  });
});

describe('when the source cannot be kept, the page is saved as before', () => {
  const SOURCE = '# Title\n\nSome _words_ here.\n\n* One\n* Two\n\nThe end.\n';
  const edit = (source: string) => {
    const loaded = load(source);
    editor.view.dispatch(editor.state.tr.insertText('x', textBlocks(editor.state.doc)[0]?.to));
    return loaded;
  };
  const REWRITTEN = [
    { before: 'Some _words_ here.', after: 'Some *words* here.' },
    { before: '* One\n* Two', after: '- One\n- Two' },
  ];

  it('over the size limit', () => {
    const loaded = edit(`${SOURCE}\n${'word '.repeat(SPLICE_MAX_BYTES / 5)}end.\n`);
    const parse = vi.spyOn(parser, 'parse');
    expect(emitPreservingSource(editor, loaded)).toEqual({ markdown: asBefore(loaded), rewritten: REWRITTEN });
    expect(parse).not.toHaveBeenCalled();
  });

  it('grown over the size limit since it was loaded', () => {
    const loaded = edit(SOURCE);
    editor.view.dispatch(editor.state.tr.insertText('word '.repeat(SPLICE_MAX_BYTES / 5 + 1), 2));
    const parse = vi.spyOn(parser, 'parse');
    expect(emitPreservingSource(editor, loaded)).toEqual({ markdown: asBefore(loaded), rewritten: REWRITTEN });
    expect(parse).not.toHaveBeenCalled();
  });

  it('mixed line endings', () => {
    const loaded = edit(SOURCE.replace('here.\n', 'here.\r\n'));
    expect(emitPreservingSource(editor, loaded)).toEqual({ markdown: asBefore(loaded), rewritten: REWRITTEN });
  });

  it('the result reads as another page', () => {
    const loaded = edit(SOURCE);
    const parse = parser.parse.bind(parser);
    vi.spyOn(parser, 'parse').mockImplementationOnce((source) => parse(source.replace('The end.', '')));
    expect(emitPreservingSource(editor, loaded)).toEqual({ markdown: asBefore(loaded), rewritten: REWRITTEN });
  });

  it('link definitions it leaves out are reported', () => {
    const loaded = edit(page('reference links'));
    vi.spyOn(parser, 'parse').mockReturnValueOnce('<p>Another page.</p>');
    const { markdown, rewritten } = emitPreservingSource(editor, loaded);
    expect(markdown).not.toContain('[tokens]:');
    expect(rewritten.at(-1)).toEqual({ before: expect.stringContaining('[tokens]: /concepts/tokens'), after: '' });
  });

  it('an error', () => {
    const loaded = edit(SOURCE);
    vi.spyOn(parser, 'parse').mockImplementation(() => {
      throw new Error('broken');
    });
    expect(emitPreservingSource(editor, loaded)).toEqual({ markdown: asBefore(loaded), rewritten: [] });
  });
});
