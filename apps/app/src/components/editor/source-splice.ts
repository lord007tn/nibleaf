import { exceedsUtf8Bytes } from '@nibleaf/shared/page-limits';
import { createDocument, type Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { type LoadedMarkdown, markdownToEmit } from './editor-change-origin';
import { finalLineEnding, matchLines, normalizeLineEndings, readLineEndings } from './line-endings';
import type { SerializedBlocks } from './markdown-output';

/*
 * An edit changes only the blocks the writer edited. The serializer writes the whole
 * page its own way, so one letter typed anywhere rewrote every `_italic_`, `*` list,
 * padded table, setext heading and reference link on a page a developer had written,
 * and the next pull request showed all of it.
 *
 * The serializer is not changed. After it has written the page, each top-level block the
 * writer did not touch gets the source it was loaded from back:
 * - at the first edit, the source is cut into groups: the lines each block was read
 *   from, or several blocks together where the lines between them cannot be told apart;
 * - a group is kept when its blocks are the ones that were loaded, still next to each
 *   other, and still written the way they were at load;
 * - lines the editor has no block for (link definitions) are kept, until the writer
 *   removes the last thing that used one: they cannot see it, so it goes too.
 *
 * How the lines were paired with the blocks is a guess, so the result is never trusted:
 * it is read back, and must read as the page the serializer wrote. When it does not, or
 * anything here throws, the serializer's page is saved, exactly as before. Text is never
 * at stake, only its formatting.
 *
 * That reading is the editor's. The published reader also has footnotes, which the editor
 * reads as text or as links: see `readsOtherwise` and `settleDefinitions`.
 *
 * A page the serializer writes back as it was takes none of this work.
 */

/** The page an editor was seeded with: its Markdown, the serializer's version, and the document. */
export interface LoadedPage extends LoadedMarkdown {
  doc: PMNode;
}

/** Markdown the writer did not edit that the save writes differently (LF line endings). */
export interface RewrittenPart {
  before: string;
  after: string;
}

interface SplicedPage {
  markdown: string;
  rewritten: readonly RewrittenPart[];
}

/** A top-level block that writes something: its text, and the line breaks written around it. */
interface WrittenBlock {
  node: PMNode;
  /** All the line breaks between the block before it and this one. */
  lead: string;
  text: string;
  /** The line breaks the block itself ends with (a table's, or those in an unclosed fence). */
  trail: string;
}

/** Consecutive source lines, and the loaded blocks they were read as (none: lines only the source has). */
interface SourceGroup {
  /** First source line, and the one after the last. */
  from: number;
  to: number;
  /** First loaded block, and how many. */
  block: number;
  count: number;
}

/** A `[label]: …` line: a link definition or a footnote, and the lines up to the next one. */
interface Definition {
  group: number;
  label: string;
  from: number;
  to: number;
}

interface GroupedSource {
  lines: readonly string[];
  blocks: readonly WrittenBlock[];
  groups: readonly SourceGroup[];
  definitions: readonly Definition[];
  /** By group, the labels its links, images and footnote calls use. */
  uses: ReadonlyArray<ReadonlySet<string>>;
}

interface MarkdownStorage {
  parser: { parse(markdown: string): string };
  getMarkdown(): string;
  serializeBlocks(doc: PMNode): SerializedBlocks;
}

/** Past this, reading the page back takes too long while someone writes (about 55 ms at
 *  this size in Chrome, on a laptop), so it is saved as the serializer writes it. */
export const SPLICE_MAX_BYTES = 64 * 1024;

const NOTHING_REWRITTEN: readonly RewrittenPart[] = [];
const LIST_MARKER = /^\s*(?:[-*+]|\d+[.)])\s/;
const LINK_DEFINITION = /^ {0,3}\[[^\]]+\]:/;
const FOOTNOTE = /^ {0,3}\[\^[^\]\s]+\]:/;
/** What looks like a definition, written as the text the editor reads it as. */
const WRITTEN_AS_TEXT = /^\s*\\\[/;
/** A link definition on one line: an address, and a title or nothing after it. */
const WHOLE_DEFINITION = /^ {0,3}\[[^\]]+\]:[ \t]*(?:<[^<>]*>|\S+)(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^()]*\)))?[ \t]*$/;
/** A definition's label, also in a quote or a list item. */
const DEFINED_LABEL = /^(?:[ \t]|>|[-*+][ \t]|\d+[.)][ \t])*\[((?:\\.|[^\\[\]])+)\]:/;
/** `[label]`, `[text][label]`, `![alt][label]` and `[^label]`, but not `[text](address)`. */
const REFERENCE = /\\.|\[((?:\\.|[^\\[\]])+)\](?!\(|\[[^\]])/gs;
const CODE = /`[^`]*`/g;
const FOOTNOTE_LABEL = /\[\^((?:\\.|[^\\[\]\s])+)\]:/g;
const LINK_LIKE_FOOTNOTE = /\[\^((?:\\.|[^\\[\]\s])+)\]\(/g;
const INDENTED = /^(?: {4}| {0,3}\t)/;

const isBlank = (line: string | undefined): boolean => line === undefined || line.trim() === '';
const lineBreaks = (text: string): number => text.split('\n').length - 1;

/** What a line says, without its Markdown: the same for `* _a_` and `- *a*`, `| a   |` and `| a |`. */
const lineKey = (line: string): string => line.replace(/^\s*\d+[.)]\s/, '').replace(/[^\p{L}\p{N}]+/gu, '');

/** Labels are the same whatever their case and spaces. */
const labelKey = (label: string): string => label.trim().replace(/\s+/g, ' ').toLowerCase().toUpperCase();

function labelsUsed(text: string): Set<string> {
  const used = new Set<string>();
  const uses = text
    .split('\n')
    .map((line) => line.replace(DEFINED_LABEL, ''))
    .join('\n')
    .replace(CODE, ' ');
  for (const [, label] of uses.matchAll(REFERENCE)) if (label !== undefined) used.add(labelKey(label));
  return used;
}

const joinBlocks = (blocks: readonly WrittenBlock[]): string =>
  blocks.map(({ lead, text }, index) => (index === 0 ? text : `${lead}${text}`)).join('');

/** Whether both lines open a list item, or neither: `- <Note>` opens a list in the
 *  source, not the component the editor reads after it (#871). */
const opensAlike = (left = '', right = ''): boolean => LIST_MARKER.test(left) === LIST_MARKER.test(right);

function writtenBlocks(doc: PMNode, { markdown, ends }: SerializedBlocks): WrittenBlock[] {
  const blocks: WrittenBlock[] = [];
  let start = 0;
  doc.forEach((node, _offset, index) => {
    const end = ends[index] ?? start;
    const chunk = markdown.slice(start, end);
    const body = chunk.replace(/^\n+/, '');
    const text = body.replace(/\n+$/, '');
    // An empty paragraph writes nothing: the blocks around it are next to each other.
    if (text !== '') {
      const lead = `${blocks.at(-1)?.trail ?? ''}${chunk.slice(0, chunk.length - body.length)}`;
      blocks.push({ node, lead, text, trail: body.slice(text.length) });
    }
    start = Math.max(start, end);
  });
  return blocks;
}

/** `[from, to)` of each run of lines with no blank line in it. */
function chunksOf(lines: readonly string[], from: number, to: number): Array<[number, number]> {
  const chunks: Array<[number, number]> = [];
  for (let line = from; line < to; line++) {
    if (isBlank(lines[line])) continue;
    const start = line;
    while (line < to && !isBlank(lines[line])) line++;
    chunks.push([start, line]);
  }
  return chunks;
}

/**
 * Give blocks `[block, until)` the source `chunks` they were read from: one each, in
 * order, when the counts agree. Otherwise those at both ends that say the same, and
 * the ones left between them share the chunks left.
 */
function pairChunks(
  lines: readonly string[],
  chunks: ReadonlyArray<[number, number]>,
  written: ReadonlyArray<readonly string[]>,
  block: number,
  until: number,
): SourceGroup[] {
  const counts = written.slice(block, until).map((own) => chunksOf(own, 0, own.length).length);
  const groups: SourceGroup[] = [];
  const give = (first: number, count: number, from: number, to: number) => {
    const start = chunks[from]?.[0];
    const end = chunks[to - 1]?.[1];
    if (count > 0 && start !== undefined && end !== undefined && from < to) groups.push({ from: start, to: end, block: first, count });
  };
  let chunk = 0;
  let chunkEnd = chunks.length;
  let last = until;
  let next = block;
  if (counts.reduce((sum, count) => sum + count, 0) !== chunks.length) {
    const says = (index: number, from: number, to: number) => {
      if (from < chunk || to > chunkEnd || from >= to) return false;
      const own = written[index] ?? [];
      const read = lines.slice(chunks[from]?.[0], chunks[to - 1]?.[1]);
      return opensAlike(own[0], read[0]) && own.map(lineKey).join('') === read.map(lineKey).join('');
    };
    for (; next < last; next++) {
      const to = chunk + (counts[next - block] ?? 0);
      if (!says(next, chunk, to)) break;
      give(next, 1, chunk, to);
      chunk = to;
    }
    for (; last > next; last--) {
      const from = chunkEnd - (counts[last - 1 - block] ?? 0);
      if (!says(last - 1, from, chunkEnd)) break;
      give(last - 1, 1, from, chunkEnd);
      chunkEnd = from;
    }
    give(next, last - next, chunk, chunkEnd);
    return groups;
  }
  for (; next < last; next++) {
    const to = chunk + (counts[next - block] ?? 0);
    give(next, 1, chunk, to);
    chunk = to;
  }
  return groups;
}

/** Cut the source into groups (see the note at the top). Linear in the page's length. */
function groupSource(source: string, blocks: readonly WrittenBlock[]): GroupedSource {
  const lines = source.split('\n');
  const written = blocks.map((block) => block.text.split('\n'));
  const starts: number[] = [];
  const allWritten: string[] = [];
  for (const own of written) {
    starts.push(allWritten.length);
    for (const line of own) allWritten.push(line);
  }
  // A block starts at the source line that says what its first line says. `![a](/b)` says
  // what `[a]: /b` does, but was read from `![a]`.
  const openingKey = (line: string) => (WHOLE_DEFINITION.test(line) ? line : lineKey(line));
  const match = matchLines(lines.map(openingKey), allWritten.map(openingKey));
  const anchors: Array<{ block: number; line: number }> = [];
  for (const [block, start] of starts.entries()) {
    const line = match[start] ?? -1;
    const opening = allWritten[start] ?? '';
    if (line >= 0 && lineKey(opening) !== '' && opensAlike(opening, lines[line])) anchors.push({ block, line });
  }
  const first = anchors[0];
  if (!first || first.block > 0 || first.line > 0) anchors.unshift({ block: 0, line: 0 });

  const groups: SourceGroup[] = [];
  for (const [index, anchor] of anchors.entries()) {
    const next = anchors[index + 1];
    const until = next?.block ?? blocks.length;
    const ownLines = new Set(written.slice(anchor.block, until).flat());
    let textKeys: Set<string> | undefined;
    /** Whether the editor has no block for a chunk that opens like a definition. It reads some
     *  as text: a footnote, unless that is one word or an address, and `[a]: </b c.png>`. */
    const isDefinition = (opening: string) => {
      if (!LINK_DEFINITION.test(opening) || ownLines.has(opening)) return false;
      if (FOOTNOTE.test(opening) && !WHOLE_DEFINITION.test(opening)) return false;
      textKeys ??= new Set([...ownLines].filter((line) => WRITTEN_AS_TEXT.test(line)).map(lineKey));
      return !textKeys.has(lineKey(opening));
    };
    const chunks: Array<[number, number]> = [];
    const sourceOnly: Array<[number, number]> = [];
    for (const chunk of chunksOf(lines, anchor.line, next?.line ?? lines.length)) {
      const opening = lines[chunk[0]] ?? '';
      const isSourceOnly = until === anchor.block || isDefinition(opening);
      (isSourceOnly ? sourceOnly : chunks).push(chunk);
    }
    const own = pairChunks(lines, chunks, written, anchor.block, until);
    // A definition between two chunks of one group is already in it.
    for (const [from, to] of sourceOnly) {
      if (!own.some((group) => from >= group.from && to <= group.to)) own.push({ from, to, block: until, count: 0 });
    }
    groups.push(...own.sort((left, right) => left.from - right.from));
  }
  const definitions: Definition[] = [];
  for (const [index, group] of groups.entries()) {
    for (let line = group.from; line < group.to; line++) {
      const label = DEFINED_LABEL.exec(lines[line] ?? '')?.[1];
      const previous = definitions.at(-1);
      if (label !== undefined) definitions.push({ group: index, label: labelKey(label), from: line, to: line + 1 });
      else if (previous?.group === index) previous.to = line + 1;
    }
  }
  const uses = groups.map(({ from, to, count }) =>
    count > 0 && definitions.length > 0 ? labelsUsed(lines.slice(from, to).join('\n')) : new Set<string>(),
  );
  return { lines, blocks, groups, definitions, uses };
}

/** For each current block, the loaded block it is, or -1. Blocks only ever match in order. */
function untouchedBlocks(loaded: readonly WrittenBlock[], current: readonly WrittenBlock[]): Int32Array {
  // ProseMirror keeps the nodes a change does not affect, so most are the same object.
  const ids = new Map<PMNode, string>();
  const idOf = ({ node }: WrittenBlock) => {
    const id = ids.get(node) ?? String(ids.size);
    ids.set(node, id);
    return id;
  };
  const match = matchLines(loaded.map(idOf), current.map(idOf));
  // Between them, a block edited and put back is a new object that says the same.
  let from = 0;
  let loadedFrom = 0;
  while (from < current.length) {
    if ((match[from] ?? -1) >= 0) {
      loadedFrom = (match[from] ?? -1) + 1;
      from += 1;
      continue;
    }
    let to = from;
    while (to < current.length && (match[to] ?? -1) < 0) to++;
    let start = from;
    let loadedEnd = to < current.length ? (match[to] ?? loaded.length) : loaded.length;
    let end = to;
    const same = (left: number, right: number) => loaded[left] && current[right] && loaded[left].node.eq(current[right].node);
    while (start < end && loadedFrom < loadedEnd && same(loadedFrom, start)) match[start++] = loadedFrom++;
    while (start < end && loadedFrom < loadedEnd && same(loadedEnd - 1, end - 1)) match[--end] = --loadedEnd;
    from = to;
  }
  return match;
}

interface Comparison {
  /** The first current block of each kept group, by group index. */
  kept: ReadonlyMap<number, number>;
  /** By group with a block the writer did not touch: the group's text now, and whether they touched none of it. */
  untouched: ReadonlyMap<number, { text: string; all: boolean }>;
}

function compareGroups({ blocks, groups }: GroupedSource, current: readonly WrittenBlock[]): Comparison {
  const match = untouchedBlocks(blocks, current);
  const currentOf = new Int32Array(blocks.length).fill(-1);
  for (const [index, loaded] of match.entries()) if (loaded >= 0) currentOf[loaded] = index;
  const kept = new Map<number, number>();
  const untouched = new Map<number, { text: string; all: boolean }>();
  /** Where the last untouched block before the group is now, and the first after it. */
  let before = -1;
  let scanned = 0;
  const followedBy = new Int32Array(blocks.length + 1).fill(current.length);
  for (let block = blocks.length - 1; block >= 0; block--)
    followedBy[block] = (currentOf[block] ?? -1) >= 0 ? (currentOf[block] ?? 0) : (followedBy[block + 1] ?? 0);
  for (const [index, group] of groups.entries()) {
    if (group.count === 0) continue;
    for (; scanned < group.block; scanned++) before = Math.max(before, currentOf[scanned] ?? -1);
    const own = Array.from(currentOf.subarray(group.block, group.block + group.count));
    const found = own.filter((at) => at >= 0);
    const first = own[0] ?? -1;
    if (first >= 0 && own.every((at, offset) => at === first + offset && current[at]?.text === blocks[group.block + offset]?.text))
      kept.set(index, first);
    if (found.length === 0) continue;
    const all = found.length === own.length;
    const [from, to] = all ? [first, (own.at(-1) ?? first) + 1] : [before + 1, followedBy[group.block + group.count] ?? current.length];
    untouched.set(index, { text: joinBlocks(current.slice(from, to)), all });
  }
  return { kept, untouched };
}

interface SettledDefinitions {
  kept: ReadonlyMap<number, number>;
  /** By source-only group, the text of it still to write; none when it all goes. */
  sourceOnly: ReadonlyMap<number, string>;
}

/**
 * A definition the page used goes with the last thing that used it: the serializer writes
 * a link with its address, and the editor never shows the definition. One in a kept block
 * takes the block with it: a footnote nothing calls any more is not shown to readers at
 * all, so it is written as the text the editor shows. A definition nothing used stays.
 */
function settleDefinitions(source: GroupedSource, comparison: Comparison, current: readonly WrittenBlock[]): SettledDefinitions {
  const { lines, groups, definitions, uses } = source;
  const kept = new Map(comparison.kept);
  const gone = new Set<number>();
  if (definitions.length > 0) {
    const byLabel = new Map<string, Definition[]>();
    for (const definition of definitions) {
      const same = byLabel.get(definition.label);
      if (same) same.push(definition);
      else byLabel.set(definition.label, [definition]);
    }
    const usedAtLoad = new Set(uses.flatMap((labels) => [...labels]));
    const users = new Map<string, number>();
    const count = (labels: ReadonlySet<string>, by: number) => {
      for (const label of labels) users.set(label, (users.get(label) ?? 0) + by);
    };
    const keptBlocks = new Set<number>();
    for (const [index, first] of kept) {
      count(uses[index] ?? new Set(), 1);
      for (let block = first; block < first + (groups[index]?.count ?? 0); block++) keptBlocks.add(block);
    }
    // Markup the editor writes as it found it can still use one.
    for (const [index, { text }] of current.entries()) if (!keptBlocks.has(index)) count(labelsUsed(text), 1);
    const unused = (label: string) => usedAtLoad.has(label) && (users.get(label) ?? 0) <= 0;
    const labels = [...byLabel.keys()].filter(unused);
    for (const label of labels)
      for (const { group, from, to } of byLabel.get(label) ?? []) {
        if (groups[group]?.count === 0) for (let line = from; line < to; line++) gone.add(line);
        if (!kept.delete(group)) continue;
        count(uses[group] ?? new Set(), -1);
        for (const used of uses[group] ?? []) if (unused(used) && byLabel.has(used)) labels.push(used);
      }
  }
  const sourceOnly = new Map<number, string>();
  for (const [index, { from, to, count }] of groups.entries()) {
    if (count > 0) continue;
    const text = lines
      .slice(from, to)
      .filter((_line, offset) => !gone.has(from + offset))
      .join('\n');
    if (text !== '') sourceOnly.set(index, text);
  }
  return { kept, sourceOnly };
}

/**
 * Whether published readers may be shown another page than the one the editor reads. They
 * have footnotes, and the editor does not:
 * - `[^1]: /spec` makes `[^1]` a link to the editor, and once its paragraph is written
 *   again, `[^1](/spec)` shows readers a footnote and then "(/spec)";
 * - a footnote takes in the indented block after it, code to the editor, when the block
 *   that was between them is gone (`joined`).
 */
function readsOtherwise({ lines }: GroupedSource, spliced: string, joined: boolean): boolean {
  if (joined && lines.some((line) => FOOTNOTE.test(line))) return true;
  const footnotes = new Set<string>();
  for (const line of lines) for (const [, label] of line.matchAll(FOOTNOTE_LABEL)) footnotes.add(labelKey(label ?? ''));
  if (footnotes.size === 0) return false;
  for (const [, label] of spliced.matchAll(LINK_LIKE_FOOTNOTE)) if (footnotes.has(labelKey(label ?? ''))) return true;
  return false;
}

const sourceText = ({ lines }: GroupedSource, { from, to }: SourceGroup): string => lines.slice(from, to).join('\n');

/** The page with the source of every kept group, and the serializer's text for the rest (LF);
 *  and whether an indented block now follows a kept one it did not follow. */
function splice(
  source: GroupedSource,
  current: readonly WrittenBlock[],
  { kept, sourceOnly }: SettledDefinitions,
): { page: string; joined: boolean } {
  const { lines, groups } = source;
  const items: Array<{ text: string; lead: string; group?: number }> = [];
  let nextGroup = 0;
  /** The source-only groups from the next one up to `until`; without it, those right after the last one written. */
  const writeSourceOnly = (until?: number) => {
    for (; nextGroup < (until ?? groups.length); nextGroup++) {
      const group = groups[nextGroup];
      const text = sourceOnly.get(nextGroup);
      if (text !== undefined) items.push({ text, lead: '\n\n', group: nextGroup });
      if (group?.count !== 0 && until === undefined) return;
    }
  };
  const groupAt = new Map([...kept].map(([group, block]) => [block, group]));
  writeSourceOnly();
  for (let index = 0; index < current.length; index++) {
    const block = current[index] as WrittenBlock;
    const at = groupAt.get(index);
    const group = at === undefined ? undefined : groups[at];
    if (at === undefined || !group) {
      items.push({ text: block.text, lead: block.lead || '\n\n' });
      continue;
    }
    writeSourceOnly(at);
    items.push({ text: sourceText(source, group), lead: block.lead || '\n\n', group: at });
    nextGroup = at + 1;
    index += group.count - 1;
    writeSourceOnly();
  }
  writeSourceOnly(groups.length);

  /** The line break after line `from - 1` and the blank lines up to `to`, as written. */
  const gap = (from: number, to: number) =>
    `\n${lines
      .slice(from, to)
      .map((line) => `${line}\n`)
      .join('')}`;
  let markdown = '';
  let joined = false;
  for (const [index, item] of items.entries()) {
    const previous = items[index - 1];
    if (!previous) {
      markdown += item.text;
      continue;
    }
    if (previous.group !== undefined && item.group === previous.group + 1) {
      markdown += gap(groups[previous.group]?.to ?? 0, groups[item.group]?.from ?? 0);
    } else {
      joined ||= previous.group !== undefined && item.group !== undefined && INDENTED.test(item.text);
      // A block keeps the blank lines it had on the side of an edit, when they still separate it.
      const before = previous.group ?? (item.group === undefined ? undefined : item.group - 1);
      const own = before === undefined ? undefined : groups[before];
      const after = before === undefined ? undefined : groups[before + 1];
      const authored = own && after ? gap(own.to, after.from) : '';
      markdown += lineBreaks(authored) >= lineBreaks(item.lead) ? authored : item.lead;
    }
    markdown += item.text;
  }
  const opening = lines.slice(0, groups[0]?.from ?? 0).map((line) => `${line}\n`);
  const end = groups.at(-1)?.to ?? lines.length;
  // An edited block that ends in line breaks of its own already ends the page.
  const trail = items.at(-1)?.group === undefined ? (current.at(-1)?.trail ?? '') : '';
  const closing = trail || (end < lines.length ? `\n${lines.slice(end).join('\n')}` : '');
  return { page: `${opening.join('')}${markdown}${closing}`, joined };
}

/** Untouched groups the serializer's page writes differently, and source-only ones it leaves out. */
function rewrittenParts(
  source: GroupedSource,
  { untouched }: Comparison,
  { kept, sourceOnly }: SettledDefinitions,
  spliced: boolean,
): RewrittenPart[] {
  const parts: RewrittenPart[] = [];
  for (const [index, group] of source.groups.entries()) {
    if (spliced && (group.count === 0 || kept.has(index))) continue;
    if (group.count === 0) {
      const left = sourceOnly.get(index);
      if (left !== undefined) parts.push({ before: left, after: '' });
      continue;
    }
    const before = sourceText(source, group);
    const after = untouched.get(index);
    // A group the writer edited all of is theirs, as is one that is gone. So is one run of
    // lines they edited part of: a paragraph the editor splits around its image.
    if (after === undefined || (!after.all && chunksOf(source.lines, group.from, group.to).length === 1)) continue;
    const now = after.all ? after.text : joinBlocks(source.blocks.slice(group.block, group.block + group.count));
    if (before !== now) parts.push({ before, after: after.text });
  }
  return parts;
}

/**
 * Whether the page `read` back is the page the serializer wrote, block for block. Some
 * blocks do not read back as they were written, whoever writes them (a paragraph being
 * typed ends in a space), so a block may also be what that one reads back as.
 */
function readsAs(read: readonly WrittenBlock[], written: readonly WrittenBlock[], rereadWritten: () => readonly WrittenBlock[]): boolean {
  const same = (index: number, blocks: readonly WrittenBlock[]) => read[index]?.text === blocks[index]?.text;
  if (read.length === written.length && read.every((_block, index) => same(index, written))) return true;
  const again = rereadWritten();
  return (
    read.length === again.length && read.every((_block, index) => same(index, again) || (written.length === read.length && same(index, written)))
  );
}

const grouped = new WeakMap<LoadedPage, GroupedSource>();

/**
 * The Markdown to emit for `editor`'s document: the serializer's, with the source of the
 * blocks the writer did not touch, and what could not be kept (see the note at the top).
 */
export function emitPreservingSource(editor: Editor, loaded: LoadedPage | null): SplicedPage {
  const storage = (editor.storage as unknown as { markdown: MarkdownStorage }).markdown;
  const written = storage.getMarkdown();
  const markdown = markdownToEmit(loaded, written);
  const asWritten: SplicedPage = { markdown, rewritten: NOTHING_REWRITTEN };
  // Nothing to keep: undone to what was loaded, emptied, or a page that saves as it was written.
  if (!loaded || written === '' || markdown === loaded.source) return asWritten;
  const { source } = loaded;
  if (source.slice(0, source.length - finalLineEnding(source).length) === loaded.serialized) return asWritten;
  try {
    const { doc, schema } = editor.state;
    let groups = grouped.get(loaded);
    if (!groups) {
      groups = groupSource(normalizeLineEndings(source), writtenBlocks(loaded.doc, storage.serializeBlocks(loaded.doc)));
      grouped.set(loaded, groups);
    }
    const saved = storage.serializeBlocks(doc);
    const current = writtenBlocks(doc, saved);
    const comparison = compareGroups(groups, current);
    const settled = settleDefinitions(groups, comparison, current);
    const endings = readLineEndings(source);
    const oneEnding = !endings || endings.endings.every((ending) => ending === endings.dominant);
    if (oneEnding && !exceedsUtf8Bytes(source, SPLICE_MAX_BYTES) && !exceedsUtf8Bytes(saved.markdown, SPLICE_MAX_BYTES)) {
      const { page: spliced, joined } = splice(groups, current, settled);
      const reread = (text: string) => {
        const again = createDocument(storage.parser.parse(text), schema);
        return writtenBlocks(again, storage.serializeBlocks(again));
      };
      if (!readsOtherwise(groups, spliced, joined) && readsAs(reread(spliced), current, () => reread(saved.markdown))) {
        return {
          markdown: endings ? spliced.replaceAll('\n', endings.dominant) : spliced,
          rewritten: rewrittenParts(groups, comparison, settled, true),
        };
      }
    }
    return { markdown, rewritten: rewrittenParts(groups, comparison, settled, false) };
  } catch {
    // The save matters more than its formatting.
    return asWritten;
  }
}
