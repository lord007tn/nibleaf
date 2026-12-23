// @vitest-environment jsdom
import { readerNodes, readerTree } from '@nibleaf/shared/testing/reader-tree';
import { createDocument, Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { afterAll, expect, it, vi } from 'vitest';
import { applyCorpusEdits, type DifferentialEditor, serializerCorpus } from './__fixtures__/serializer-corpus';
import { markdownToEmit } from './editor-change-origin';
import { emitPreservingSource } from './source-splice';
import { buildEditorExtensions, getMarkdown, seedMarkdown } from './tiptap-editor';

/*
 * The seeded corpus (#612) with link definitions, footnotes and setext headings, edited
 * as a writer would, saved with the source of the untouched blocks (source-splice.ts): it
 * must read, block for block, as the page the serializer writes, or be that page. Its fences and containers are broken on purpose,
 * so some pages cannot be kept; the number that fall back only ever goes down.
 *
 * The published reader reads footnotes and the editor does not, so its parser is asked too:
 * no text turns up after a footnote, and no definition outlives what used it.
 */

const editor = new Editor({ element: document.createElement('div'), extensions: buildEditorExtensions() });
afterAll(() => editor.destroy());
const { parser, serializer } = (
  editor.storage as unknown as { markdown: { parser: { parse(source: string): string }; serializer: { serialize(doc: PMNode): string } } }
).markdown;
const MAX_FALLBACKS = 43;
/** Pages where a footnote the editor reads as a link was written as one: always saved as before. */
const MAX_FOOTNOTE_FALLBACKS = 78;
const LINK_LIKE_FOOTNOTE = /\[\^[^\]]+\]\(/;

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

it('every page reads as the one saved before, and few fall back to it', () => {
  const read = (markdown: string) => createDocument(parser.parse(markdown), editor.schema);
  /** Every character the page shows, in order: what a save must never lose. */
  const text = (doc: PMNode) => doc.textContent.replace(/\s+/g, '');
  const failures: number[] = [];
  let kept = 0;
  let fellBack = 0;
  let footnotes = 0;
  for (const { index, source, edits } of serializerCorpus(undefined, undefined, { references: true })) {
    seedMarkdown(editor, source);
    const loaded = { source, serialized: getMarkdown(editor), doc: editor.state.doc };
    applyCorpusEdits(editor as unknown as DifferentialEditor, edits);
    const saved = getMarkdown(editor);
    const before = markdownToEmit(loaded, saved);
    const parse = vi.spyOn(parser, 'parse');
    const { markdown } = emitPreservingSource(editor, loaded);
    const tried = parse.mock.calls[0]?.[0];
    parse.mockRestore();
    if (markdown === before) {
      if (tried !== undefined && tried !== before) fellBack += 1;
      else if (tried === undefined && LINK_LIKE_FOOTNOTE.test(before)) footnotes += 1;
      continue;
    }
    kept += 1;
    const loadedLabels = readerLabels(source);
    const labels = readerLabels(markdown);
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
    if (text(now) !== text(editor.state.doc) && serializer.serialize(now) !== serializer.serialize(read(before))) failures.push(index);
  }
  expect(failures).toEqual([]);
  expect(kept).toBeGreaterThan(400);
  expect(fellBack).toBeLessThanOrEqual(MAX_FALLBACKS);
  expect(footnotes).toBeLessThanOrEqual(MAX_FOOTNOTE_FALLBACKS);
}, 180_000);
