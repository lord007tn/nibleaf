// @vitest-environment jsdom
import { normalizeMdxBlocks } from '@nibleaf/shared/reader-markdown';
import { lostReaderWords, readerNodes, readerTree } from '@nibleaf/shared/testing/reader-tree';
import { createDocument, Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { FootnoteDefinition, Nodes } from 'mdast';
import { afterAll, expect, it, vi } from 'vitest';
import { applyCorpusEdits, type DifferentialEditor, serializerCorpus } from './__fixtures__/serializer-corpus';
import { markdownToEmit } from './editor-change-origin';
import { emitPreservingSource } from './source-splice';
import { buildEditorExtensions, getMarkdown, seedMarkdown } from './tiptap-editor';

/*
 * The seeded corpus (#612) with link definitions, footnotes and setext headings, edited
 * as a writer would, saved with the source of the untouched blocks (source-splice.ts): it
 * must read as the page the serializer writes, or be that page. Its fences and containers
 * are broken on purpose, so some pages cannot be kept. The numbers that fall back are exact:
 * a change to one is looked at, and pinned again when it is meant.
 *
 * The published reader reads footnotes and the editor does not, so its parser is asked too:
 * no word of the serializer's page is hidden from readers in silence, no text turns up after a footnote,
 * and no definition outlives what used it.
 */

const editor = new Editor({ element: document.createElement('div'), extensions: buildEditorExtensions() });
afterAll(() => editor.destroy());
const { parser, serializer } = (
  editor.storage as unknown as { markdown: { parser: { parse(source: string): string }; serializer: { serialize(doc: PMNode): string } } }
).markdown;
const FALLBACKS = 47;
/** Pages where a definition may have lost its last use, or a footnote its second paragraph. */
const UNSURE_FALLBACKS = 39;
/** Of all those, the pages with no footnote and no link definition. */
const ORDINARY_FALLBACKS = 8;
/**
 * Kept pages that do not read back as the serializer's page does, which itself does not read
 * back as the editor's. The edited block is written the same in both: `snake\**_case\**_name`
 * (289), `x\~~_y_z~~` (447) and `**Aw**ords` (763), whose marks are then text. Another block differs, and the kept source
 * is the one that reads as the editor has it.
 */
const READ_OTHERWISE = [289, 447, 763];
/** Footnote calls retained in edited blocks, counted at their positions in the reader's normalized Markdown. */
const CALLS_KEPT = 88;

/** Pages where the edit deleted a footnote's label, and its text is in the one above, which nothing calls. All reported. */
const HIDDEN_WORDS = 18;

/** The labels readers follow and define, footnotes' starting with `^`, and the text right after a footnote's marker. */
const readerLabels = (markdown: string) => {
  const used = new Set<string>();
  const defined = new Set<string>();
  const afterFootnotes: string[] = [];
  let previous = '';
  for (const node of readerNodes(readerTree(markdown))) {
    if (node.type === 'linkReference' || node.type === 'imageReference') used.add(node.identifier);
    else if (node.type === 'footnoteReference') used.add(`^${node.identifier}`);
    else if (node.type === 'definition') defined.add(node.identifier);
    else if (node.type === 'footnoteDefinition') defined.add(`^${node.identifier}`);
    else if (node.type === 'text' && previous === 'footnoteReference') afterFootnotes.push(node.value);
    previous = node.type;
  }
  return { used, defined, afterFootnotes };
};

/** How often readers follow a call to each footnote. */
const readerCalls = (markdown: string) => {
  const calls = new Map<string, number>();
  for (const node of readerNodes(readerTree(markdown)))
    if (node.type === 'footnoteReference') calls.set(node.identifier, (calls.get(node.identifier) ?? 0) + 1);
  return calls;
};

const words = (text: string): string[] => text.match(/[\p{L}\p{N}]{2,}/gu) ?? [];
const textOf = (node: Nodes): string => [...readerNodes(node)].map((child) => ('value' in child ? child.value : '')).join(' ');

/** By footnote, its text: also of one nothing calls. */
const definitionsOf = (markdown: string) => {
  const found = new Map<string, FootnoteDefinition>();
  for (const node of readerNodes(readerTree(markdown)))
    if (node.type === 'footnoteDefinition' && !found.has(node.identifier)) found.set(node.identifier, node);
  return found;
};

/** How often each word is on the page outside every footnote. */
const wordsOutside = (markdown: string) => {
  const counts = new Map<string, number>();
  const visit = (node: Nodes) => {
    if (node.type === 'footnoteDefinition') return;
    if ('value' in node) for (const word of words(node.value)) counts.set(word, (counts.get(word) ?? 0) + 1);
    if ('children' in node) for (const child of node.children) visit(child);
  };
  visit(readerTree(markdown));
  return counts;
};

const squashed = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, '');
const timesIn = (text: string, part: string) => (part === '' ? 0 : text.split(part).length - 1);
/** The page's text outside every footnote, with nothing between its words: one joined to another is still in it. */
const textOutside = (markdown: string) => {
  const visit = (node: Nodes): string => {
    if (node.type === 'footnoteDefinition') return '';
    return 'value' in node ? node.value : 'children' in node ? node.children.map(visit).join('') : '';
  };
  return squashed(visit(readerTree(markdown)));
};

/** The first paragraph of each footnote of `source` that is on the page of `saved` as text and was not before, also of one letter or joined to other text. */
const footnotesShown = (source: string, saved: string): Array<{ label: string; text: string }> => {
  const after = definitionsOf(saved);
  const gone = [...definitionsOf(source)].filter(([label]) => !after.has(label));
  if (gone.length === 0) return [];
  const before = textOutside(source);
  const now = textOutside(saved);
  return gone.flatMap(([label, { children }]) => {
    const text = squashed(children.slice(0, 1).map(textOf).join(' '));
    return timesIn(now, text) > timesIn(before, text) ? [{ label, text }] : [];
  });
};

/** The footnotes of `source`, and later paragraphs of them, whose words are ordinary text in `saved`, whatever became of their labels. */
const footnotesAsText = (source: string, saved: string) => {
  const after = definitionsOf(saved);
  const before = wordsOutside(source);
  const now = wordsOutside(saved);
  const isShown = (text: string) => words(text).some((word) => (now.get(word) ?? 0) > (before.get(word) ?? 0));
  return [...definitionsOf(source)].flatMap(([label, { children }]) => {
    const left = after.get(label);
    if (!left) return isShown(children.map(textOf).join(' ')) ? [label] : [];
    const isLess = left.children.length < children.length;
    return isLess && isShown(children.slice(1).map(textOf).join(' ')) ? [`${label}, a later paragraph`] : [];
  });
};

/** The footnote calls in the blocks of `markdown` that are not in `source` as they are. */
const callsInEdited = (markdown: string, source: string) => {
  // readerTree positions index the normalized page. Tag spacing and child
  // indentation can move every later footnote relative to the authored page.
  const normalized = normalizeMdxBlocks(markdown);
  return readerTree(markdown)
    .children.filter(
      ({ type, position }) => type !== 'footnoteDefinition' && !source.includes(normalized.slice(position?.start.offset, position?.end.offset)),
    )
    .reduce((sum, block) => sum + [...readerNodes(block)].filter(({ type }) => type === 'footnoteReference').length, 0);
};

// The seeded insert on page 902 used to land after this reference. Parsing
// the earlier list changes the text positions, so exercise that edit
// by its text as well as running the original seeded edits below.
it('keeps the call when typing a bracket after the reference on page 902', () => {
  const page = serializerCorpus(undefined, undefined, { references: true }).find(({ index }) => index === 902);
  if (!page) throw new Error('Missing corpus page 902');
  const { source } = page;
  seedMarkdown(editor, source);
  const loaded = { source, serialized: getMarkdown(editor), doc: editor.state.doc };
  const line = 'Keys.[^a2]';
  let at = -1;
  loaded.doc.descendants((node, pos) => {
    if (node.text === line) at = pos + line.length;
  });
  expect(at).toBeGreaterThan(0);
  editor.commands.insertContentAt(at, '[');
  const { markdown } = emitPreservingSource(editor, loaded);
  expect(markdown).toBe(source.replace(line, `${line}\\[`));
  expect(readerCalls(markdown).get('a2')).toBe(1);
  expect(readerCalls(markdown)).toEqual(readerCalls(source));
  expect(callsInEdited(markdown, source)).toBe(1);
});

it('every page reads as the one saved before, and few fall back to it', () => {
  const read = (markdown: string) => createDocument(parser.parse(markdown), editor.schema);
  /** Every character the page shows, in order: what a save must never lose. */
  const text = (doc: PMNode) => doc.textContent.replace(/\s+/g, '');
  /** Pages that do not read as the serializer's page, and blocks no page has at that place. */
  const otherwise: number[] = [];
  const strangers: string[] = [];
  let kept = 0;
  let fellBack = 0;
  let unsure = 0;
  let ordinary = 0;
  let callsKept = 0;
  let hiddenWords = 0;
  for (const { index, source, edits } of serializerCorpus(undefined, undefined, { references: true })) {
    seedMarkdown(editor, source);
    const loaded = { source, serialized: getMarkdown(editor), doc: editor.state.doc };
    applyCorpusEdits(editor as unknown as DifferentialEditor, edits);
    const saved = getMarkdown(editor);
    const before = markdownToEmit(loaded, saved);
    const parse = vi.spyOn(parser, 'parse');
    const { markdown, rewritten } = emitPreservingSource(editor, loaded);
    const tried = parse.mock.calls[0]?.[0];
    parse.mockRestore();
    // A footnote that is only text now is never so in silence (#1058), called or not, whatever its label is now.
    if (rewritten.length === 0) expect(footnotesAsText(source, markdown), `page ${index}`).toEqual([]);
    // And what is shown now is in the notice for that footnote.
    expect(
      footnotesShown(source, markdown).filter(
        ({ label, text }) => !rewritten.some((part) => part.before.toLowerCase().includes(`[^${label}]:`) && textOutside(part.after).includes(text)),
      ),
      `page ${index}`,
    ).toEqual([]);
    if (markdown === before) {
      const isRejected = tried !== undefined && tried !== before;
      const isSkipped = tried === undefined && before !== source && source.trimEnd() !== loaded.serialized.trimEnd();
      if (isRejected) fellBack += 1;
      else if (isSkipped) unsure += 1;
      if ((isRejected || isSkipped) && readerLabels(source).defined.size === 0) ordinary += 1;
      continue;
    }
    kept += 1;
    const loadedLabels = readerLabels(source);
    const labels = readerLabels(markdown);
    // Words are hidden only in a footnote nothing calls that took them in, which is said.
    const hidden = lostReaderWords([before, source], markdown);
    if (hidden.length > 0) {
      hiddenWords += 1;
      const reported = rewritten.map((part) => `${part.before}\n${part.after}`).join('\n');
      expect(
        hidden.filter((word) => !words(reported).includes(word)),
        `page ${index}`,
      ).toEqual([]);
    }
    // A call is kept, and never made.
    const loadedCalls = readerCalls(source);
    expect(
      [...readerCalls(markdown)].filter(([label, count]) => count > (loadedCalls.get(label) ?? 0)),
      `page ${index}`,
    ).toEqual([]);
    callsKept += callsInEdited(markdown, source);
    expect(
      labels.afterFootnotes.filter((after) => after.startsWith('(')),
      `page ${index}`,
    ).toEqual([]);
    expect(
      [...labels.defined].filter((label) => loadedLabels.used.has(label) && !labels.used.has(label)),
      `page ${index}`,
    ).toEqual([]);
    const now = read(markdown);
    // All the text in the editor. The serializer's own page loses some when it is read back
    // on a few of these pages; then losing the same is no worse.
    if (text(now) === text(editor.state.doc)) continue;
    const then = read(before);
    if (serializer.serialize(now) !== serializer.serialize(then)) otherwise.push(index);
    // Block for block too, each at its place: what the editor holds, or what that page reads as.
    if (now.childCount !== then.childCount) strangers.push(`page ${index}: ${now.childCount} blocks, not ${then.childCount}`);
    const held = editor.state.doc.children.map(text).filter((block) => block !== '');
    const shown = now.children.map(text).filter((block) => block !== '');
    const reread = then.children.map(text).filter((block) => block !== '');
    for (const [at, block] of shown.entries())
      if (block !== reread[at] && (block !== held[at] || held.length !== shown.length)) strangers.push(`page ${index}, block ${at}: ${block}`);
  }
  expect(kept).toBeGreaterThan(400);
  expect({ otherwise, strangers, fellBack, unsure, ordinary, callsKept, hiddenWords }).toEqual({
    otherwise: READ_OTHERWISE,
    strangers: [],
    fellBack: FALLBACKS,
    unsure: UNSURE_FALLBACKS,
    ordinary: ORDINARY_FALLBACKS,
    callsKept: CALLS_KEPT,
    hiddenWords: HIDDEN_WORDS,
  });
}, 180_000);
