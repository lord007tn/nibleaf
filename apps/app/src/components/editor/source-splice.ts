import { exceedsUtf8Bytes } from '@nibleaf/shared/page-limits';
import { readerBlocks } from '@nibleaf/shared/reader-blocks';
import { createDocument, type Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { checkedComponentSource, editedComponentSource } from './component-child-source';
import { type LoadedMarkdown, markdownToEmit } from './editor-change-origin';
import { type FootnoteLabels, footnoteLabels, LABELS_AS_WRITTEN } from './footnote-labels';
import { FOOTNOTE_LINE, labelKey } from './footnote-source';
import { finalLineEnding, matchLines, normalizeLineEndings, readLineEndings, restoreLineEndings } from './line-endings';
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
 * reads as text: see `readsOtherwise` and `settleDefinitions`. The serializer writes a
 * footnote and its calls as text, so those in a block the writer edited are written back:
 * see `restoreFootnotes`.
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
  /** The same, by group. */
  definitionsIn: ReadonlyMap<number, readonly Definition[]>;
  uses: readonly LabelUses[];
  /** The footnote labels with a backslash, which the lines and the blocks have others for. */
  labels: FootnoteLabels;
}

/** What a group does with the labels the page defines. */
interface LabelUses {
  /** Every label it names, also in code, an address or a tag, where that is no use. */
  named: ReadonlySet<string>;
  /** Those it certainly uses, for a link, an image or a footnote call. */
  used: ReadonlySet<string>;
  /** The footnote it is, when it is one and nothing else. */
  footnote?: string;
}

interface MarkdownStorage {
  parser: { parse(markdown: string): string };
  getMarkdown(): string;
  serializeBlocks(doc: PMNode): SerializedBlocks;
}

/** Past this, reading the page back takes too long while someone writes (about 55 ms at
 *  this size in Chrome, on a laptop). Only check a standalone component above it. */
export const SPLICE_MAX_BYTES = 64 * 1024;
// Reopening a table with many short rows can be particularly
// expensive while typing. Keep this smaller than the whole-page limit.
const COMPONENT_MAX_BYTES = 1024;

const NOTHING_REWRITTEN: readonly RewrittenPart[] = [];
const NO_USES: LabelUses = { named: new Set(), used: new Set() };
/** How often `settleDefinitions` starts over before it gives up. */
const MAX_SETTLING = 4;
const LIST_MARKER = /^\s*(?:[-*+]|\d+[.)])\s/;
const LINK_DEFINITION = /^ {0,3}\[[^\]]+\]:/;
/** What looks like a definition, written as the text the editor reads it as. */
const WRITTEN_AS_TEXT = /^\s*\\\[/;
/** A link definition on one line: an address, and a title or nothing after it. */
const WHOLE_DEFINITION = /^ {0,3}\[[^\]]+\]:[ \t]*(?:<[^<>]*>|\S+)(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^()]*\)))?[ \t]*$/;
/** The markers of the quotes and list items a line is in, and its indentation. */
const CONTAINERS = /^(?:[ \t]|>|[-*+][ \t]|\d+[.)][ \t])*/;
const QUOTES = /^(?: {0,3}> ?)+/;
/** A definition's label, also in a quote or a list item. */
const DEFINED_LABEL = /^(?:[ \t]|>|[-*+][ \t]|\d+[.)][ \t])*\[((?:\\.|[^\\[\]])+)\]:/;
/** That label, and those of definitions right inside it: `[^1]: [^2]: …`. */
const DEFINED_LABELS = /^(?:(?:[ \t]|>|[-*+][ \t]|\d+[.)][ \t])*\[(?:\\.|[^\\[\]])+\]:)+/;
/** `[label]` anywhere, and what follows it: `(` or `[a` make it the text of a link, unless it calls a footnote. */
const BRACKETS = /\\.|\[((?:\\.|[^\\[\]])+)\](?=(\(|\[[^\]])?)/gs;
/** Tags that hide nothing of what is in them. */
const PLAIN_TAG = /<\/?(?:b|br|code|del|em|i|ins|kbd|mark|s|small|strong|sub|sup|u)[ \t]*\/?>/gi;
/** Any other tag, a comment, or braces: the serializer may write a label after it otherwise. */
const MARKUP = /\{|<[a-z/!?]/i;
/** HTML from the start of a line, and tags whose text is not Markdown. */
const RAW_HTML = /^(?:[ \t>]|[-*+][ \t]|\d+[.)][ \t])*<|<(?:pre|script|style|textarea)/im;
/** What else can name a footnote and not show its call: an image's description, a table row with a cell too many, and math. */
const MAY_HIDE_CALL = /!\[|[$|]/;
/** A footnote call as the serializer writes it, as text: `\[^1\]`. No other call opens in one, so none is read twice. */
const WRITTEN_CALL = /\\\[(\^(?:\\(?!\[\^)[^\]\s]|[^\\[\]\s])+)\\\]|\\./gs;
/** A footnote's opening written that way, at the start of a line or where two source lines were joined. */
const WRITTEN_FOOTNOTE = /(^| )\\\[(\^(?:\\[^\]\s]|[^\\[\]\s])+)\\\]:/gm;
/** That opening, where the text of a footnote starts, and the spaces after it. */
const WRITTEN_OPENING = /^\\\[.*?\\\]:\s*/s;
/** Text that opens a block right after a footnote's label, up to where a backslash makes it text. */
const OPENS_BLOCK = /^(?:\d{1,9}(?=[.)](?:\s|$))|(?=#{1,6}(?:\s|$)|[-+](?:\s|$)|>|~~~|```|(?:-[ \t]*){3,}(?:\n|$)))/;
/** These two pass over what a backslash is before: it opens no label, and is not read twice. */
const FOOTNOTE_LABEL = /\\.|\[\^((?:\\.|[^\\[\]\s])+)\]:/g;
const LINK_LIKE_FOOTNOTE = /\\.|\[\^((?:\\.|[^\\[\]\s])+)\]\(/g;
const INDENTED = /^(?: {4}| {0,3}\t)/;
/** A blank line, also in a quote. */
const NO_TEXT = /^[ \t>]*$/;
/** A link that is one whatever is around it, and has no label in its address. */
const PLAIN_LINK = /(?<!\\)\[(?!\^)[^[\]\\`<]*\]\([^\s()<>[\]"'\\]*(?: "[^"()[\]\\]*")?\)/g;
const ADDRESS = /\/\/|www\.|@/i;

const isBlank = (line: string | undefined): boolean => line === undefined || line.trim() === '';
const lineBreaks = (text: string): number => text.split('\n').length - 1;

/** What a line says, without its Markdown: the same for `* _a_` and `- *a*`, `| a   |` and `| a |`. */
const lineKey = (line: string): string => line.replace(/^\s*\d+[.)]\s/, '').replace(/[^\p{L}\p{N}]+/gu, '');

const isFootnote = (label: string): boolean => label.startsWith('^');

/** Whether a label is the same to both parsers. No space may be in a footnote's, and only some are ignored in a link's. */
const isExact = (label: string): boolean => !(label.trim().startsWith('^') ? /\s/ : /[^\S \t]/).test(label);

/** Whether a line that looks like a definition surely is one, when a paragraph cannot go on in it. */
const isDefinitionLine = (line: string, label: string): boolean =>
  !INDENTED.test(line) &&
  !INDENTED.test(line.replace(QUOTES, '')) &&
  ((isFootnote(label) && isExact(label)) || WHOLE_DEFINITION.test(line.replace(CONTAINERS, '')));

interface LabelCount {
  /** Every time, and each time other than as the text of a link. */
  all: number;
  plain: number;
  /** The same, without what may be a definition or may be another label to a parser. */
  sure: number;
  surePlain: number;
}

/** How often a text names each label. A definition does not name its own; a line that may be one does, but not surely. */
function labelsNamed(text: string): Map<string, LabelCount> {
  const named = new Map<string, LabelCount>();
  const add = (label: string, follower: string | undefined, isSure: boolean) => {
    const key = labelKey(label);
    const count = named.get(key) ?? { all: 0, plain: 0, sure: 0, surePlain: 0 };
    const plain = follower === undefined || (isFootnote(key) && follower !== '(') ? 1 : 0;
    count.all += 1;
    count.plain += plain;
    if (isSure) {
      count.sure += 1;
      count.surePlain += plain;
    }
    named.set(key, count);
  };
  /** Whether a paragraph cannot go on in the next line, and whether it is a footnote's that could. */
  let opens = true;
  let isAfterFootnote = false;
  const prose = text
    .split('\n')
    .map((line) => {
      const label = DEFINED_LABEL.exec(line)?.[1];
      // A footnote ends the paragraph before it. A link definition does not, nor does a list that opens with a number.
      const mayOpen = opens || (isAfterFootnote && isFootnote(label ?? '') && !/\d/.test(CONTAINERS.exec(line)?.[0] ?? ''));
      const isDefinition = label !== undefined && mayOpen && isDefinitionLine(line, label);
      isAfterFootnote = isDefinition && isFootnote(label);
      opens = (isDefinition && !isAfterFootnote) || NO_TEXT.test(line);
      const opening = DEFINED_LABELS.exec(line)?.[0] ?? '';
      const labels = [...opening.matchAll(BRACKETS)].flatMap((match) => match[1] ?? []);
      for (const inner of isDefinition ? labels.slice(1) : labels) add(inner, undefined, false);
      return line.slice(opening.length);
    })
    .join('\n')
    // A label can go on after a line break, and a quote's marker is not part of it.
    .replace(/\n[ \t>]*/g, '\n');
  for (const [, label, follower] of prose.matchAll(BRACKETS)) if (label !== undefined) add(label, follower, isExact(label));
  return named;
}

/** Whether a label may be in an address, where it is no use: the serializer writes `[` there as `%5B`. */
function mayNameInAddress(text: string): boolean {
  const rest = text.replace(PLAIN_LINK, 'x');
  // Any other address ends no one knows where: at a space, a parenthesis, a line break.
  const address = rest.indexOf('](');
  if (address >= 0 && rest.includes('[', address)) return true;
  return rest.split(/[ \t\n]+/).some((run) => ADDRESS.test(run.slice(0, Math.max(0, run.lastIndexOf('[')))));
}

/** Whether a label may be in markup, or in the opening line of a fence, where it is no use. */
function mayNameInMarkup(text: string): boolean {
  if (RAW_HTML.test(text)) return true;
  const rest = text.replace(PLAIN_TAG, '');
  const markup = rest.search(MARKUP);
  if (markup >= 0 && rest.includes('[', markup)) return true;
  return text.split('\n').some((line) => ['```', '~~~'].some((fence) => line.includes(fence) && line.includes('[', line.indexOf(fence))));
}

/**
 * The labels a group uses, without reading Markdown again. The serializer writes a link with
 * its address and a footnote call as text (`\[^1\]`), but code as it was: a label its text
 * names less often than the source does is used at least once. That is only sure where both
 * parsers read the label as this does: everywhere else it is named, and not used.
 */
function labelUses(source: string, written: string, own: readonly Definition[], isOneFootnote: boolean): LabelUses {
  const named = labelsNamed(source);
  const after = labelsNamed(written);
  const used = new Set<string>();
  const uses = { named: new Set(named.keys()), used, footnote: isOneFootnote ? own[0]?.label : undefined };
  // Lines the editor has no block for have no text to compare with.
  if (written === '' || mayNameInAddress(source) || mayNameInMarkup(source)) return uses;
  // A title in a definition can name a footnote, and the serializer leaves it out.
  const showsCalls = !MAY_HIDE_CALL.test(source) && (own.length === 0 || isOneFootnote);
  for (const [label, { sure, surePlain }] of named) {
    const { all, plain } = after.get(label) ?? { all: 0, plain: 0 };
    if (isFootnote(label) ? showsCalls && (sure > all || surePlain > plain) : surePlain > plain) used.add(label);
  }
  return uses;
}

const unescaped = (label: string): string => label.replace(/\\(.)/gs, '$1');

/** How often a serialized text says each footnote call, as text. */
function writtenCalls(text: string): Map<string, number> {
  const calls = new Map<string, number>();
  if (!text.includes('\\[^')) return calls;
  for (const [, label] of text.matchAll(WRITTEN_CALL)) {
    if (label === undefined) continue;
    const key = labelKey(unescaped(label));
    calls.set(key, (calls.get(key) ?? 0) + 1);
  }
  return calls;
}

/**
 * The footnotes a text surely calls each time the serializer's text for it says so, and
 * nowhere else than there or in code. The rules are those of `labelUses`, for every
 * mention in place of one.
 */
function certainCalls(source: string, written: string): ReadonlySet<string> {
  const certain = new Set<string>();
  const calls = writtenCalls(written);
  if (calls.size === 0 || MAY_HIDE_CALL.test(source) || mayNameInAddress(source) || mayNameInMarkup(source)) return certain;
  const named = labelsNamed(source);
  const after = labelsNamed(written);
  for (const [label, count] of calls) {
    const { all, surePlain } = named.get(label) ?? { all: 0, surePlain: 0 };
    if (all === surePlain && all === count + (after.get(label)?.all ?? 0)) certain.add(label);
  }
  return certain;
}

const joinBlocks = (blocks: readonly WrittenBlock[]): string =>
  blocks.map(({ lead, text }, index) => (index === 0 ? text : `${lead}${text}`)).join('');

/** Whether both lines open a list item, or neither: `- <Note>` opens a list in the
 *  source, not the component the editor reads after it (#871). */
const opensAlike = (left = '', right = ''): boolean => LIST_MARKER.test(left) === LIST_MARKER.test(right);

function writtenBlocks(doc: PMNode, { markdown, ends }: SerializedBlocks, labels: FootnoteLabels): WrittenBlock[] {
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
      blocks.push({ node, lead, text: labels.hide(text), trail: body.slice(text.length) });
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

/** Which lines that look like a link definition are code (`[key: string]: string;`): the
 *  serializer writes those as they were, and leaves every definition out. */
function linesOfCode(source: readonly string[], written: readonly string[]): (line: string) => boolean {
  const left = new Map<string, number>();
  for (const line of written) if (DEFINED_LABEL.test(line)) left.set(line, (left.get(line) ?? 0) + 1);
  if (left.size === 0) return () => false;
  for (const line of source) if (left.has(line)) left.set(line, (left.get(line) ?? 0) - 1);
  return (line) => (left.get(line) ?? -1) >= 0;
}

/** Cut the source into groups (see the note at the top). Linear in the page's length. */
function groupSource(source: string, blocks: readonly WrittenBlock[], labels: FootnoteLabels): GroupedSource {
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
     *  as text: a footnote, and `[a]: </b c.png>`. */
    const isDefinition = (opening: string) => {
      if (!LINK_DEFINITION.test(opening) || ownLines.has(opening)) return false;
      if (FOOTNOTE_LINE.test(opening)) return false;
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
    const isCode = linesOfCode(lines.slice(group.from, group.to), written.slice(group.block, group.block + group.count).flat());
    for (let line = group.from; line < group.to; line++) {
      const text = lines[line] ?? '';
      const label = DEFINED_LABEL.exec(text)?.[1];
      const previous = definitions.at(-1);
      if (label !== undefined && !isFootnote(labelKey(label)) && isCode(text)) continue;
      if (label !== undefined) definitions.push({ group: index, label: labelKey(label), from: line, to: line + 1 });
      else if (previous?.group === index) previous.to = line + 1;
    }
  }
  const byGroup = new Map<number, Definition[]>();
  for (const definition of definitions) {
    const same = byGroup.get(definition.group);
    if (same) same.push(definition);
    else byGroup.set(definition.group, [definition]);
  }
  const uses = groups.map(({ from, to, block, count }, index): LabelUses => {
    if (definitions.length === 0) return NO_USES;
    const own = byGroup.get(index) ?? [];
    const isOneFootnote = own.length === 1 && own[0]?.from === from && FOOTNOTE_LINE.test(lines[from] ?? '');
    return labelUses(lines.slice(from, to).join('\n'), joinBlocks(blocks.slice(block, block + count)), own, isOneFootnote);
  });
  return { lines, blocks, groups, definitions, definitionsIn: byGroup, uses, labels };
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

/** Loaded groups that were edited, and the current blocks they became: those between the same two kept groups. */
interface EditedRun {
  groups: number[];
  blocks: number[];
}

function editedRuns({ blocks, groups }: GroupedSource, { kept }: Comparison, current: readonly WrittenBlock[]): EditedRun[] {
  const runs: EditedRun[] = [];
  const runOf = new Map<number, EditedRun>();
  const saying = new Map<string, number[]>();
  let own: number[] = [];
  let from = 0;
  const close = (to: number) => {
    const run: EditedRun = { groups: own, blocks: [] };
    for (let block = from; block < to; block++) {
      run.blocks.push(block);
      runOf.set(block, run);
      const text = current[block]?.text ?? '';
      const same = saying.get(text);
      if (same) same.push(block);
      else saying.set(text, [block]);
    }
    runs.push(run);
    own = [];
  };
  for (const [index, { count }] of groups.entries()) {
    if (count === 0) continue;
    const at = kept.get(index);
    if (at === undefined) {
      own.push(index);
      continue;
    }
    close(at);
    from = at + count;
  }
  close(current.length);
  // A block that only moved is still the one it was.
  for (const run of runs)
    for (const index of run.groups) {
      const group = groups[index];
      const text = group?.count === 1 ? (blocks[group.block]?.text ?? '') : '';
      if (!text.includes('\\[^')) continue;
      const same = saying.get(text) ?? [];
      const moved = same.some((block) => runOf.get(block) === run) ? undefined : same.pop();
      if (moved === undefined) continue;
      const other = runOf.get(moved);
      if (other) other.blocks = other.blocks.filter((block) => block !== moved);
      run.blocks.push(moved);
      runOf.set(moved, run);
    }
  return runs;
}

/** The labels that lines may define more than once, also right inside another definition. */
function repeatedLabels(lines: readonly string[]): ReadonlySet<string> {
  const once = new Set<string>();
  const repeated = new Set<string>();
  for (const line of lines)
    for (const [, label] of (DEFINED_LABELS.exec(line)?.[0] ?? '').matchAll(BRACKETS)) {
      const key = labelKey(label ?? '');
      (once.has(key) ? repeated : once).add(key);
    }
  return repeated;
}

/** A footnote in an edited paragraph, or the text there before the first one (no label). */
interface FootnotePart {
  label?: string;
  text: string;
  /** The serializer's text for it. */
  written: string;
  uses: LabelUses;
  /** Whether it may have taken in text readers were shown elsewhere, by what is gone around it: a paragraph, or a footnote's label. */
  mayHide: boolean;
}

/** An edited code block that is a footnote's later paragraph: its group, and the footnote. */
interface Continuation {
  group: number;
  label: string;
}

/** What the blocks the writer edited still are to readers, by current block. */
interface RestoredFootnotes {
  texts: ReadonlyMap<number, string>;
  /** The footnotes a block calls, when it is not one. */
  calls: ReadonlyMap<number, ReadonlySet<string>>;
  parts: ReadonlyMap<number, readonly FootnotePart[]>;
  continued: ReadonlyMap<number, Continuation>;
  /** The labels of the footnotes in `parts`. */
  labels: ReadonlySet<string>;
}

const NOTHING_RESTORED: RestoredFootnotes = { texts: new Map(), calls: new Map(), parts: new Map(), continued: new Map(), labels: new Set() };

/** A serialized paragraph cut before each of its footnotes that `isOne` accepts. */
function cutFootnotes(written: string, isOne: (label: string) => boolean): Array<{ label?: string; written: string }> {
  const parts: Array<{ label?: string; written: string }> = [];
  let label: string | undefined;
  let start = 0;
  const cut = (to: number) => parts.push({ label, written: written.slice(start, to).replace(/\n$/, '') });
  if (written.includes('\\[^'))
    for (const { index, 1: space = '', 2: name = '' } of written.matchAll(WRITTEN_FOOTNOTE)) {
      const key = labelKey(unescaped(name));
      if (!isOne(key)) continue;
      if (index > 0) cut(index);
      label = key;
      start = index + space.length;
    }
  cut(written.length);
  return parts;
}

/** A footnote's serialized text with its opening as one. A block the text would open stays text, unless `source` opens it too. */
function asFootnote(written: string, source: string): string {
  const [opening = ''] = WRITTEN_OPENING.exec(written) ?? [];
  const body = written.slice(opening.length);
  const opens = OPENS_BLOCK.exec(body)?.[0];
  const isAuthored = opens === undefined || OPENS_BLOCK.exec(source.replace(FOOTNOTE_LINE, '').trimStart())?.[0] === opens;
  const label = opening.replace(/^\\\[(.*)\\\]:/s, (_match, name: string) => `[${unescaped(name)}]:`);
  return `${label}${isAuthored ? body : `${opens}\\${body.slice(opens.length)}`}`;
}

/** The footnotes the edited groups were, by label: their source, and the serializer's text. Only those that surely are one. */
function editedFootnotes(source: GroupedSource, runs: readonly EditedRun[], repeated: ReadonlySet<string>) {
  const { lines, blocks, groups, definitionsIn } = source;
  const found = new Map<string, { source: string; written: string }>();
  const openings = new Map<string, number>();
  for (const { text } of blocks)
    for (const { label } of cutFootnotes(text, () => true)) if (label !== undefined) openings.set(label, (openings.get(label) ?? 0) + 1);
  for (const index of runs.flatMap((run) => run.groups)) {
    const group = groups[index];
    if (!group || !(definitionsIn.get(index) ?? []).some(({ label }) => isFootnote(label))) continue;
    if (blocks.slice(group.block, group.block + group.count).some(({ node }) => node.type.name !== 'paragraph')) continue;
    const written = new Map(cutFootnotes(loadedText(source, index), () => true).map((part) => [part.label, part.written]));
    for (const { label, from, to } of definitionsIn.get(index) ?? []) {
      const own = written.get(label);
      if (own === undefined || repeated.has(label) || openings.get(label) !== 1 || !FOOTNOTE_LINE.test(lines[from] ?? '')) continue;
      found.set(label, { source: lines.slice(from, to).join('\n'), written: group.count === 1 ? own : '' });
    }
  }
  return found;
}

/** The footnote a source group belongs to: the last one it opens, or for indented lines, the one above them. */
function footnoteOf({ lines, groups, definitionsIn }: GroupedSource, index: number): string | undefined {
  for (let at = index; at >= 0; at--) {
    const last = definitionsIn.get(at)?.at(-1);
    if (last) return isFootnote(last.label) && FOOTNOTE_LINE.test(lines[last.from] ?? '') ? last.label : undefined;
    if (!INDENTED.test(lines[groups[at]?.from ?? 0] ?? '')) return undefined;
  }
  return undefined;
}

/** Whether a block is code the page did not fence, in no language. */
const isPlainCode = (block: WrittenBlock | undefined): boolean =>
  block?.node.type.name === 'codeBlock' && !block.node.attrs.language && !block.node.attrs.sourceFenceOpen;

/** The edited code blocks that are a later paragraph of the footnote right above them. The editor reads those as indented code. */
function continuedFootnotes(
  source: GroupedSource,
  { kept }: Comparison,
  runs: readonly EditedRun[],
  current: readonly WrittenBlock[],
  parts: ReadonlyMap<number, readonly FootnotePart[]>,
): Map<number, Continuation> {
  const { lines, groups } = source;
  const continued = new Map<number, Continuation>();
  let endOf: Map<number, number> | undefined;
  for (const run of runs) {
    const indented = run.groups.filter((index) => groups[index]?.count === 1 && INDENTED.test(lines[groups[index].from] ?? ''));
    if (indented.length === 0) continue;
    const code = run.blocks.filter((block) => isPlainCode(current[block]));
    // As many as there were: each is the one at its place.
    if (indented.length !== code.length) continue;
    for (const [place, index] of indented.entries()) {
      const block = code[place] ?? -1;
      if (current[block]?.node.textContent.trim() === '') continue;
      const label = footnoteOf(source, index);
      if (label === undefined) continue;
      endOf ??= new Map([...kept].map(([at, first]) => [first + (groups[at]?.count ?? 1) - 1, at]));
      const above = endOf.get(block - 1);
      const over = above === undefined ? (parts.get(block - 1)?.at(-1)?.label ?? continued.get(block - 1)?.label) : footnoteOf(source, above);
      if (over === label) continued.set(block, { group: index, label });
    }
  }
  return continued;
}

/**
 * The edited blocks with the footnotes and the footnote calls they had: the serializer
 * writes `[^1]` as text, and readers would see just that.
 *
 * A footnote is one again when its label still opens a line of an edited paragraph, there
 * and nowhere else. One of several on neighbouring lines that says what it did gets its
 * source back.
 *
 * A call is only when it is certain on both sides: in the source every mention of that
 * footnote was one, the edit added none (a writer who types `[^1]` types text, as before),
 * its one footnote is still on the page, and in the new text it is nothing else to a
 * parser. The rest is written as before, and reported.
 */
function restoreFootnotes(
  source: GroupedSource,
  comparison: Comparison,
  runs: readonly EditedRun[],
  current: readonly WrittenBlock[],
): RestoredFootnotes {
  const { groups, definitions, definitionsIn } = source;
  if (!definitions.some(({ label }) => isFootnote(label))) return NOTHING_RESTORED;
  const repeated = repeatedLabels(source.lines);
  const edited = editedFootnotes(source, runs, repeated);
  const openings = new Map<string, number>();
  const blocks = runs.flatMap((run) => run.blocks);
  const isParagraph = (block: number) => current[block]?.node.type.name === 'paragraph';
  for (const block of blocks)
    for (const { label } of isParagraph(block) ? cutFootnotes(current[block]?.text ?? '', (one) => edited.has(one)) : [])
      if (label !== undefined) openings.set(label, (openings.get(label) ?? 0) + 1);
  const isOne = (label: string) => openings.get(label) === 1;
  const cuts = new Map<number, Array<{ label?: string; text: string; written: string }>>();
  for (const block of blocks) {
    const cut = isParagraph(block) ? cutFootnotes(current[block]?.text ?? '', isOne) : [];
    if (!cut.some(({ label }) => label !== undefined)) continue;
    cuts.set(
      block,
      cut.map(({ label, written }) => {
        const was = label === undefined ? undefined : edited.get(label);
        if (!was) return { label, written, text: written };
        return { label, written, text: was.written === written ? was.source : asFootnote(written, was.source) };
      }),
    );
  }
  const restored = new Set([...openings.keys()].filter(isOne));
  const footnotes = new Set<string>();
  for (const { group, label } of definitions)
    if (isFootnote(label) && !repeated.has(label) && (groups[group]?.count === 0 || comparison.kept.has(group) || restored.has(label)))
      footnotes.add(label);

  const texts = new Map<number, string>();
  const calls = new Map<number, ReadonlySet<string>>();
  const parts = new Map<number, readonly FootnotePart[]>();
  const textOf = (block: number) =>
    cuts
      .get(block)
      ?.map(({ text }) => text)
      .join('\n') ??
    current[block]?.text ??
    '';
  for (const run of footnotes.size > 0 ? runs : []) {
    /** How many of each call there were; none when one mention was no certain call. */
    const had = new Map<string, number>();
    for (const index of run.groups) {
      const written = cutFootnotes(loadedText(source, index), (label) => edited.has(label))
        .map((part) => (part.label === undefined ? part.written : asFootnote(part.written, '')))
        .join('\n');
      const certain = certainCalls(groupText(source, index), written);
      for (const [label, count] of writtenCalls(written))
        had.set(label, certain.has(label) ? (had.get(label) ?? 0) + count : Number.NEGATIVE_INFINITY);
    }
    const has = new Map<string, number>();
    if (had.size > 0)
      for (const block of run.blocks) for (const [label, count] of writtenCalls(textOf(block))) has.set(label, (has.get(label) ?? 0) + count);
    const same = new Set([...has].filter(([label, count]) => footnotes.has(label) && count <= (had.get(label) ?? 0)).map(([label]) => label));
    const isJoined = run.blocks.length < run.groups.reduce((sum, index) => sum + (groups[index]?.count ?? 0), 0);
    const mayHide = isJoined || run.groups.some((index) => definitionsIn.get(index)?.some(({ label }) => isFootnote(label) && !restored.has(label)));
    for (const block of run.blocks) {
      const written = textOf(block);
      const certain = same.size === 0 ? same : new Set([...certainCalls(withCalls(written, same), written)].filter((label) => same.has(label)));
      const cut = cuts.get(block)?.map((part) => {
        const text = certain.size === 0 ? part.text : withCalls(part.text, certain);
        return {
          ...part,
          text,
          uses: labelUses(text, part.written, [], false),
          mayHide: mayHide && part.text !== edited.get(part.label ?? '')?.source,
        };
      });
      if (cut) parts.set(block, cut);
      else if (certain.size > 0) calls.set(block, certain);
      if (cut || certain.size > 0) texts.set(block, cut ? cut.map(({ text }) => text).join('\n') : withCalls(written, certain));
    }
  }
  const continued = continuedFootnotes(source, comparison, runs, current, parts);
  for (const block of continued.keys()) texts.set(block, source.labels.hide(current[block]?.node.textContent ?? '').replace(/^(?=.*\S)/gm, '    '));
  return { texts, calls, parts, continued, labels: restored };
}

/** A serialized text with the calls of these footnotes as calls. */
const withCalls = (written: string, labels: ReadonlySet<string>): string =>
  written.replace(WRITTEN_CALL, (match, label: string | undefined) =>
    label !== undefined && labels.has(labelKey(unescaped(label))) ? `[${unescaped(label)}]` : match,
  );

/**
 * By edited group that called a footnote, the text that now only says so. The writer did not
 * ask for that: they see the same `[^1]` before and after, and readers do not.
 */
function brokenCalls(source: GroupedSource, runs: readonly EditedRun[], textOf: (block: number) => string): Map<number, string> {
  const broken = new Map<number, string>();
  const footnotes = new Set(source.definitions.map(({ label }) => label).filter(isFootnote));
  if (footnotes.size === 0) return broken;
  /** The footnotes that were in edited blocks: their own opening is no call. */
  const own = new Set(
    runs
      .flatMap(({ groups }) => groups.flatMap((index) => source.definitionsIn.get(index) ?? []))
      .flatMap(({ label, from }) => (FOOTNOTE_LINE.test(source.lines[from] ?? '') ? [label] : [])),
  );
  const callsIn = (text: string) =>
    writtenCalls(text.replace(WRITTEN_FOOTNOTE, (match, _space, label: string) => (own.has(labelKey(unescaped(label))) ? '' : match)));
  for (const run of runs) {
    const now = run.blocks.map((block) => ({ text: textOf(block), calls: callsIn(textOf(block)) }));
    /** By footnote, the blocks that say it and are not reported yet, and the first of all. */
    const saying = new Map<string, number[]>();
    for (const [at, { calls }] of now.entries())
      for (const label of calls.keys()) {
        const same = saying.get(label);
        if (same) same.push(at);
        else saying.set(label, [at]);
      }
    if (saying.size === 0) continue;
    const firstSaying = new Map([...saying].map(([label, [first]]) => [label, first]));
    // As many blocks as there were: each is the one at its place.
    const isPaired = run.groups.reduce((sum, index) => sum + (source.groups[index]?.count ?? 0), 0) === now.length;
    let place = 0;
    for (const index of run.groups) {
      const count = source.groups[index]?.count ?? 0;
      const own = isPaired ? Array.from({ length: count }, (_, offset) => place + offset) : [];
      place += count;
      const written = loadedText(source, index);
      const calls = [...callsIn(written).keys()].filter((label) => footnotes.has(label) && saying.has(label));
      if (calls.length === 0) continue;
      const named = labelsNamed(groupText(source, index));
      const after = labelsNamed(written);
      const called = calls.filter((label) => (named.get(label)?.all ?? 0) > (after.get(label)?.all ?? 0));
      if (called.length === 0) continue;
      const found = new Set(own.filter((at) => called.some((label) => now[at]?.calls.has(label))));
      if (found.size === 0)
        for (const label of called) {
          for (const at of saying.get(label) ?? []) found.add(at);
          saying.set(label, []);
        }
      if (found.size === 0) found.add(firstSaying.get(called[0] ?? '') ?? 0);
      const text = [...found].sort((left, right) => left - right).map((at) => now[at]?.text ?? '');
      broken.set(index, text.join('\n\n'));
    }
  }
  return broken;
}

/**
 * What a serialized text says: words with their marks, and any other character on its own.
 * The backslash before a character is not said, nor is `*`, `_`, `~` or a backtick without one.
 */
const TOKEN = /\\([^\s\p{L}\p{N}]\p{M}*)|([\p{L}\p{N}][\p{L}\p{N}\p{M}]*)|[*_~`]|(\S\p{M}*)/gu;
const ENTITIES: Readonly<Record<string, string>> = { '&lt;': '<', '&gt;': '>', '&amp;': '&' };
const tokensOf = (text: string): string[] =>
  [...text.replace(/&(?:lt|gt|amp);/g, (entity) => ENTITIES[entity] ?? entity).matchAll(TOKEN)].flatMap(
    ([, escaped, word, other]) => escaped ?? word ?? other ?? [],
  );
const isWord = (token: string): boolean => /^[\p{L}\p{N}]/u.test(token);
/** What a text can be told by: its words, or all it says when it has none (`→`). A full stop tells nothing of a sentence. */
const tellingOf = (tokens: readonly string[]): readonly string[] => (tokens.some(isWord) ? tokens.filter(isWord) : tokens);
/** A joined word that was edited too is told by its ends, which must be more than chance. */
const MIN_JOINED = 3;

const countOf = (tokens: Iterable<string>): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
  return counts;
};

/** Whether a footnote whose label has a backslash opens a serialized text: the serializer escapes labels its own way, so they are compared without. In code it is as it was. */
const opensEscaped = (written: string, label: string): boolean =>
  label.includes('\\') && !labelKey(written).includes(`[${label}]:`) && labelKey(unescaped(written)).includes(`[${unescaped(label)}]:`);

/** The footnotes in a serialized block, and what is before the first one: what each says. Its label is one token, and none of its words: `[^1]: 1`. */
const saidIn = (written: string): Array<{ label?: string; opening: string[]; tokens: string[] }> =>
  cutFootnotes(written, () => true).map(({ label, written: part }) => {
    const opening = label === undefined ? '' : (WRITTEN_OPENING.exec(part)?.[0] ?? '');
    return { label, opening: label === undefined ? [] : [`[^${label}]:`], tokens: tokensOf(part.slice(opening.length)) };
  });

/**
 * Cuts a word where two texts were joined with no space between them: `IntroSecret` is no
 * word of either. `lasts` and `firsts` are the last and first words of the texts there were.
 * No more cuts than there were texts to join, so a long word costs no more than its length.
 */
function wordCutter(lasts: ReadonlySet<string>, firsts: ReadonlySet<string>, texts: number): (word: string) => string[] {
  const lengthsOf = (words: ReadonlySet<string>) => [...new Set([...words].map(({ length }) => length))].sort((left, right) => right - left);
  const lastLengths = lengthsOf(lasts);
  const firstLengths = lengthsOf(firsts);
  const isFirst = (word: string) => firstLengths.includes(word.length) && firsts.has(word);
  /** Where to cut a word, and whether what is after that may be several texts. */
  const cutAt = (word: string, isJoined: boolean): { at: number; goesOn: boolean } | undefined => {
    let edited: { at: number; goesOn: boolean } | undefined;
    for (const lastLength of lastLengths) {
      if (lastLength >= word.length || !lasts.has(word.slice(0, lastLength))) continue;
      const rest = word.slice(lastLength);
      if (isFirst(rest)) return { at: lastLength, goesOn: false };
      if (edited || lastLength < MIN_JOINED) continue;
      for (const length of firstLengths) {
        if (length >= rest.length || length < MIN_JOINED) continue;
        if (firsts.has(rest.slice(-length))) edited = { at: word.length - length, goesOn: false };
        else if (firsts.has(rest.slice(0, length))) edited = { at: lastLength, goesOn: true };
        else continue;
        break;
      }
    }
    if (edited || !isJoined) return edited;
    const first = firstLengths.find((length) => length < word.length && firsts.has(word.slice(0, length)));
    return first === undefined ? undefined : { at: first, goesOn: false };
  };
  return (word) => {
    const parts: string[] = [];
    let rest = word;
    while (parts.length < texts - 1) {
      const cut = cutAt(rest, parts.length > 0);
      if (!cut) break;
      parts.push(rest.slice(0, cut.at));
      rest = rest.slice(cut.at);
      if (!cut.goesOn) break;
    }
    return [...parts, rest];
  };
}

/** How a word starts and ends, whatever its case: of one that was edited (`isEdited`), also its first letters, for a word that short. */
const wordEnds = (word: string, isEdited: boolean): string[] => {
  const text = word.toLowerCase();
  const ends = text.length < MIN_JOINED ? [] : [`-${text.slice(-MIN_JOINED)}`];
  for (let length = isEdited ? 1 : Math.min(text.length, MIN_JOINED); length <= Math.min(text.length, MIN_JOINED); length++)
    ends.push(`${text.slice(0, length)}-`);
  return ends;
};

/** A token of an edited block, the label it is after there, and whether it was cut off a joined word. */
interface SaidToken {
  token: string;
  block: number;
  label?: string;
  isJoined: boolean;
}
/** A token of an edited group, and the place it is at now. */
interface LoadedToken {
  token: string;
  place?: number;
}

/** What the edited groups said, and the blocks where that is now. */
interface MovedText {
  /** Whether the edited blocks say `token` more often than they would without a text that said it `own` times. */
  isMore(token: string, own: number): boolean;
  /** The blocks that hold what a group said, in order: its own, and not one that says the same. */
  blocksOf(group: number): readonly number[];
  /**
   * Of the groups readers were shown (all but `own`). `hiddenIn`: the blocks with one of the
   * `hiding` footnotes that says the first or the last word now, when readers are not shown it where it
   * was, and it was not just edited there. `stillShown`: those of symbols alone (`→`) that
   * still open a paragraph, whatever a footnote says.
   */
  followShown(
    hiding: ReadonlySet<string>,
    footnotes: ReadonlySet<string>,
    own: ReadonlySet<number>,
  ): { hiddenIn: ReadonlyMap<number, readonly number[]>; stillShown: ReadonlySet<number> };
  /** The block where the last word of a footnote is now joined to another text. */
  joinedTo(label: string): number | undefined;
}

/**
 * Follows the text of the edited groups to the edited blocks. Both are read as words, in
 * order, and matched as lines are, so a word that many of them say is each time the one at
 * its place. A text that was moved elsewhere is found by its rarest word, each at the next
 * place that says it.
 */
function followText(source: GroupedSource, runs: readonly EditedRun[], edited: readonly WrittenBlock[]): MovedText {
  const loaded = runs.map(({ groups }) =>
    groups.flatMap((group) => {
      const { block = 0, count = 0 } = source.groups[group] ?? {};
      return source.blocks
        .slice(block, block + count)
        .flatMap(({ text }) => saidIn(text).map((said) => ({ ...said, group, places: [] as Array<number | undefined> })));
    }),
  );
  const then = countOf(loaded.flatMap((texts) => texts.flatMap(({ opening, tokens }) => opening.concat(tokens))));
  const current = runs.map(({ blocks }) =>
    blocks.map((block) => ({
      block,
      tokens: saidIn(edited[block]?.text ?? '').flatMap(({ label, opening, tokens }) => opening.concat(tokens).map((token) => ({ token, label }))),
    })),
  );
  const before = countOf(current.flatMap((texts) => texts.flatMap(({ tokens }) => tokens.map(({ token }) => token))));

  const now = new Map<string, number>();
  /** Every token of the edited blocks. */
  const said: SaidToken[] = [];
  /** By token, the places in `said` that were not matched, and how many of them are taken. */
  const free = new Map<string, { places: number[]; taken: number }>();
  const tokensIn = new Map<number, LoadedToken[]>();
  const lastJoined = new Map<string, number>();
  /** Where each run starts and ends in `said`. */
  const saidBy: Array<{ from: number; to: number }> = [];
  for (const [run, texts] of loaded.entries()) {
    const words = texts.map(({ tokens }) => tokens.filter(isWord));
    const cut = wordCutter(new Set(words.flatMap((own) => own.at(-1) ?? [])), new Set(words.flatMap((own) => own[0] ?? [])), texts.length);
    const start = said.length;
    for (const { block, tokens } of current[run] ?? [])
      for (const { token, label } of tokens) {
        const parts = isWord(token) && (before.get(token) ?? 0) > (then.get(token) ?? 0) ? cut(token) : [token];
        for (const part of parts) {
          said.push({ token: part, block, label, isJoined: parts.length > 1 });
          now.set(part, (now.get(part) ?? 0) + 1);
        }
      }
    saidBy[run] = { from: start, to: said.length };
    const all: string[] = [];
    for (const { opening, tokens } of texts) for (const token of opening.concat(tokens)) all.push(token);
    const placeOf = new Map<number, number>();
    const saved = said.slice(start).map(({ token }) => token);
    for (const [offset, at] of matchLines(all, saved).entries()) {
      const place = start + offset;
      const token = saved[offset] ?? '';
      if (at >= 0) placeOf.set(at, place);
      else {
        const same = free.get(token);
        if (same) same.places.push(place);
        else free.set(token, { places: [place], taken: 0 });
      }
    }
    let at = 0;
    for (const { label, group, opening, tokens, places } of texts) {
      at += opening.length;
      const own = tokensIn.get(group) ?? [];
      for (const [offset, token] of tokens.entries()) {
        const place = placeOf.get(at + offset);
        places.push(place);
        own.push({ token, place });
      }
      tokensIn.set(group, own);
      const last = tokens.some(isWord) ? said[placeOf.get(at + tokens.findLastIndex(isWord)) ?? -1] : undefined;
      if (label !== undefined && last?.isJoined) lastJoined.set(label, last.block);
      at += tokens.length;
    }
  }

  const isMore = (token: string, own: number) => (now.get(token) ?? 0) > (then.get(token) ?? 0) - own;
  const found = new Map<number, readonly number[]>();
  const blocksOf = (group: number): readonly number[] => {
    const known = found.get(group);
    if (known) return known;
    const own = tokensIn.get(group) ?? [];
    const telling = new Set(tellingOf(own.map(({ token }) => token)));
    const counts = countOf(own.map(({ token }) => token));
    const blocks = new Set<number>();
    let rarest: LoadedToken | undefined;
    for (const one of own) {
      // Joined to another text, it is no other one that says the same.
      const at = said[one.place ?? -1];
      if (!telling.has(one.token) || !(at?.isJoined || isMore(one.token, counts.get(one.token) ?? 0))) continue;
      if (at) blocks.add(at.block);
      if (!rarest || (now.get(one.token) ?? 0) < (now.get(rarest.token) ?? 0)) rarest = one;
    }
    const moved = rarest && rarest.place === undefined ? free.get(rarest.token) : undefined;
    const next = said[moved?.places[moved.taken] ?? -1];
    if (moved && next) {
      moved.taken += 1;
      blocks.add(next.block);
    }
    const inOrder = [...blocks].sort((left, right) => left - right);
    found.set(group, inOrder);
    return inOrder;
  };
  const followShown: MovedText['followShown'] = (hiding, footnotes, own) => {
    // A footnote ends where the next one starts, not where its text only looks like a label.
    const hiddenPlaces = new Set<number>();
    let inside: string | undefined;
    for (const [place, { block, label }] of said.entries()) {
      if (block !== said[place - 1]?.block) inside = undefined;
      if (label !== undefined && footnotes.has(label)) inside = label;
      if (inside !== undefined && hiding.has(inside)) hiddenPlaces.add(place);
    }
    const isHidden = (place: number | undefined) => place !== undefined && hiddenPlaces.has(place);
    const defined = new Set(source.definitions.map(({ label }) => label));
    const hiddenIn = new Map<number, readonly number[]>();
    const stillShown = new Set<number>();
    for (const [run, texts] of loaded.entries()) {
      const { from, to } = saidBy[run] ?? { from: 0, to: 0 };
      const seen: number[] = [];
      const unseen: number[] = [];
      for (let place = from; place < to; place++) (isHidden(place) ? unseen : seen).push(place);
      if (unseen.length === 0) continue;
      const wasUnseen: string[] = [];
      const shown: Array<LoadedToken & { group: number; isGone: boolean; opens?: boolean }> = [];
      let was: { group: number; label?: string } | undefined;
      for (const { label, group, tokens, places } of texts) {
        if (was?.group !== group || label === undefined || defined.has(label)) was = { group, label };
        const isUnseen = was.label !== undefined && hiding.has(was.label);
        for (const [offset, token] of tokens.entries())
          if (isUnseen) wasUnseen.push(token);
          else {
            const place = places[offset];
            shown.push({ token, group, place, isGone: place === undefined || isHidden(place) });
          }
      }
      // What readers were shown and still are: a footnote that says it too may have been matched before it.
      const claimed = new Set(shown.flatMap(({ place, isGone }) => (isGone || place === undefined ? [] : [place])));
      const tokenAt = (place: number) => said[place]?.token ?? '';
      const slots = new Set<string>();
      let slot = 0;
      const slotOf = new Int32Array(shown.length).fill(-1);
      for (const [index, at] of matchLines(
        shown.map(({ token }) => token),
        seen.map(tokenAt),
      ).entries()) {
        const one = shown[at];
        if (one) {
          const place = seen[index] ?? -1;
          if (!claimed.has(place)) one.isGone = false;
          one.opens = said[place - 1]?.block !== said[place]?.block;
          slot += 1;
          slotOf[at] = slot;
        } else for (const end of wordEnds(tokenAt(seen[index] ?? -1), true)) slots.add(`${slot} ${end}`);
      }
      // And what a footnote says now that it did not.
      const taken = new Set<number>();
      const free = new Map<string, number[]>();
      for (const [index, at] of matchLines(wasUnseen, unseen.map(tokenAt)).entries()) {
        const place = unseen[index] ?? -1;
        if (at >= 0) {
          if (!said[place]?.isJoined) taken.add(place);
          continue;
        }
        const same = free.get(tokenAt(place));
        if (same) same.push(place);
        else free.set(tokenAt(place), [place]);
      }
      const byGroup = new Map<number, typeof shown>();
      slot = 0;
      for (const [index, one] of shown.entries()) {
        slot = Math.max(slot, slotOf[index] ?? -1);
        // A word that was only edited is still where it was.
        if (one.isGone && wordEnds(one.token, false).some((end) => slots.has(`${slot} ${end}`))) one.isGone = false;
        const same = byGroup.get(one.group);
        if (same) same.push(one);
        else byGroup.set(one.group, [one]);
      }
      const candidates = [...byGroup].flatMap(([group, tokens]) => {
        if (own.has(group)) return [];
        const telling = new Set(tellingOf(tokens.map(({ token }) => token)));
        const all = tokens.filter(({ token }) => telling.has(token));
        // Text that is joined, or split off to be, takes its first or its last word along.
        const ends = [...new Set([all[0], all.at(-1)])];
        if (all[0]?.opens && !all.some(({ token, isGone }) => isGone || isWord(token))) stillShown.add(group);
        return [{ group, gone: ends.flatMap((one) => (one?.isGone ? [one] : [])), places: new Set<number>() }];
      });
      // The word at the same place first, then the next one that says the same.
      for (const { gone, places } of candidates)
        for (const { place } of gone)
          if (place !== undefined && isHidden(place) && !taken.has(place)) {
            taken.add(place);
            places.add(place);
          }
      for (const same of free.values()) same.reverse();
      for (const { group, gone, places } of candidates) {
        for (const { token, place } of gone) {
          if (place !== undefined && places.has(place)) continue;
          const same = free.get(token);
          let next = same?.pop();
          while (next !== undefined && taken.has(next)) next = same?.pop();
          if (next !== undefined) places.add(next);
        }
        if (places.size > 0)
          hiddenIn.set(
            group,
            [...new Set([...places].map((place) => said[place]?.block ?? -1))].sort((one, other) => one - other),
          );
      }
    }
    return { hiddenIn, stillShown };
  };
  return { isMore, blocksOf, followShown, joinedTo: (label) => lastJoined.get(label) };
}

/** The footnotes nothing on the loaded page names, but for others like them: readers were surely not shown them. */
function hiddenFootnotes({ definitions, uses }: GroupedSource): ReadonlySet<string> {
  const namedBy = new Map(uses.flatMap(({ named, footnote }) => (footnote === undefined ? [] : [[footnote, named] as const])));
  const named = reach(
    uses.flatMap(({ named: labels, footnote }) => (footnote === undefined ? [...labels] : [])),
    namedBy,
  );
  return new Set(definitions.map(({ label }) => label).filter((label) => isFootnote(label) && !named.has(label)));
}

const tokensOfJoined = (tokens: string): string[] => tokens.split(' ').filter((token) => token !== '');

/** What tells the end of a footnote's text, when it does not end with that any more. */
function cutOff(before: readonly string[], after: readonly string[]): readonly string[] {
  const was = before.join(' ');
  const is = after.join(' ');
  let same = 0;
  while (same < is.length && was[same] === is[same]) same++;
  // Cut inside a word, what is left of it went. A word that was changed is one that went.
  if (same < is.length && was[same] !== ' ') same = was.lastIndexOf(' ', same - 1) + 1;
  const cut = tellingOf(tokensOfJoined(was.slice(same)));
  const left = tokensOfJoined(is.slice(same));
  return cut.at(-1) === (cut.some(isWord) ? left.filter(isWord) : left).at(-1) ? [] : cut;
}

/**
 * Whether a text starts or ends with what was `cut` off a footnote, as after Enter or a
 * paste. One word in common is chance, unless it is all there is. So is the full stop a
 * text ends with: what has no word must start it.
 */
function takesUp(text: readonly string[], cut: readonly string[]): boolean {
  const enough = Math.min(2, cut.length);
  const starts = (own: readonly string[]) => cut.slice(0, enough).every((token, index) => own[index] === token);
  if (!cut.some(isWord)) return starts(text);
  const words = text.filter(isWord);
  const end = Math.min(enough, words.length);
  return starts(words) || (end > 0 && cut.slice(-end).every((word, index) => words[words.length - end + index] === word));
}

/**
 * By edited group, what became of a footnote in it that is none any more, or of a later
 * paragraph of one that has left it: the text it is now, or nothing when it is gone and
 * still called. One the writer removed with its calls is not in it.
 *
 * Its label may be nowhere on the page. Then it is still there when the page has as many
 * blocks at that place as before, or more of its words than the other edited blocks had.
 *
 * Text can also move and leave the footnote one: a paragraph joined to a footnote nothing
 * calls is hidden with it, and Enter in such a footnote shows readers what is after it.
 */
function brokenFootnotes(
  source: GroupedSource,
  { kept }: Comparison,
  runs: readonly EditedRun[],
  { footnotes, ends, hiding, joined }: Pick<SettledDefinitions, 'footnotes' | 'ends' | 'hiding' | 'joined'>,
  textOf: (block: number) => string,
  current: readonly WrittenBlock[],
): Map<number, string> {
  const broken = new Map<number, string>();
  const isLost = ({ label }: Definition) => isFootnote(label) && !footnotes.has(label);
  const continued = new Set(ends.values());
  /** Whether a group is a later paragraph that is not in its footnote now. */
  const hasLeft = (index: number) =>
    !continued.has(index) &&
    !source.definitionsIn.has(index) &&
    INDENTED.test(source.lines[source.groups[index]?.from ?? 0] ?? '') &&
    footnoteOf(source, index) !== undefined;
  const lost = runs.map(({ groups }) => groups.filter((index) => hasLeft(index) || source.definitionsIn.get(index)?.some(isLost)));
  if (hiding.size === 0 && footnotes.size === 0 && lost.every((groups) => groups.length === 0)) return broken;

  const moved = followText(source, runs, current);
  const saying = new Map<string, Set<string>>();
  for (const block of runs.flatMap((run) => run.blocks)) {
    const text = textOf(block);
    for (const label of writtenCalls(text).keys()) saying.set(label, (saying.get(label) ?? new Set()).add(text));
  }
  for (const index of kept.keys()) for (const label of source.uses[index]?.named ?? []) if (!saying.has(label)) saying.set(label, new Set());
  const hidden = hiddenFootnotes(source);
  const withFootnote = new Set([...source.definitionsIn].flatMap(([index, own]) => (own.some(({ label }) => footnotes.has(label)) ? [index] : [])));
  const { hiddenIn, stillShown } = moved.followShown(hiding, footnotes, withFootnote);
  for (const [at, run] of runs.entries()) {
    const isPaired = run.groups.reduce((sum, index) => sum + (source.groups[index]?.count ?? 0), 0) === run.blocks.length;
    const isLostHere = new Set(lost[at]);
    let place = 0;
    for (const index of run.groups) {
      const count = source.groups[index]?.count ?? 0;
      const own = isPaired ? run.blocks.slice(place, place + count) : [];
      place += count;
      if (!isLostHere.has(index)) continue;
      const written = loadedText(source, index);
      const calls = writtenCalls(written);
      const labels = (source.definitionsIn.get(index) ?? []).filter(
        (definition) => isLost(definition) && (calls.has(definition.label) || opensEscaped(written, definition.label)),
      );
      if (labels.length === 0 && !hasLeft(index)) continue;
      const texts = new Set<string>();
      let isCalled = false;
      for (const { label } of labels) {
        const said = saying.get(label);
        isCalled ||= said !== undefined;
        const opened = [...(said ?? [])].filter((text) => cutFootnotes(text, (one) => one === label).some((part) => part.label === label));
        for (const text of opened.length > 0 ? opened : (said ?? [])) texts.add(text);
      }
      if (texts.size === 0) for (const block of own.length > 0 ? own : moved.blocksOf(index)) texts.add(textOf(block));
      if (texts.size > 0 || isCalled) broken.set(index, [...texts].join('\n\n'));
    }
    // Text readers were shown, in a footnote that may not be.
    const isTaken = run.blocks.some((block) => joined.has(block));
    for (const index of run.groups) {
      if (broken.has(index)) continue;
      const text = new Set(hiddenIn.get(index));
      // Whatever became of its words: where something is gone, one of them in the footnote is enough (#1180).
      if (isTaken && !withFootnote.has(index) && !stillShown.has(index))
        for (const block of moved.blocksOf(index)) if (joined.has(block)) text.add(block);
      if (text.size > 0)
        broken.set(
          index,
          [...text]
            .sort((one, other) => one - other)
            .map(textOf)
            .join('\n\n'),
        );
    }
    // Text readers were not shown, cut off the footnote it was in.
    const cuts = run.groups.filter((index) => source.definitionsIn.get(index)?.some(({ label }) => hidden.has(label) && footnotes.has(label)));
    if (cuts.length === 0) continue;
    const parts = run.blocks.map((block) => cutFootnotes(current[block]?.text ?? '', (label) => footnotes.has(label)));
    const placeOf = new Map(parts.flatMap((own, place) => own.map(({ label }) => [label, place] as const)));
    const bodyOf = (own: ReturnType<typeof cutFootnotes>, label: string) =>
      tokensOf((own.find((part) => part.label === label)?.written ?? '').replace(WRITTEN_OPENING, ''));
    for (const index of cuts) {
      if (broken.has(index)) continue;
      const loaded = cutFootnotes(loadedText(source, index), () => true);
      for (const { label } of source.definitionsIn.get(index) ?? []) {
        const from = placeOf.get(label);
        if (from === undefined || !hidden.has(label)) continue;
        const cut = cutOff(bodyOf(loaded, label), bodyOf(parts[from] ?? [], label));
        const counts = countOf(cut);
        const joinedTo = moved.joinedTo(label);
        if (cut.length === 0 || (joinedTo === undefined && !cut.some((token) => moved.isMore(token, counts.get(token) ?? 0)))) continue;
        let last = from;
        // Up to the next footnote: what is after that one was never in this one.
        for (let place = from + 1; place < parts.length && parts[place]?.[0]?.label === undefined; place++)
          if (joinedTo === run.blocks[place] || takesUp(tokensOf(parts[place]?.[0]?.written ?? ''), cut)) last = place;
        if (last > from)
          broken.set(
            index,
            run.blocks
              .slice(from, last + 1)
              .map(textOf)
              .join('\n\n'),
          );
      }
    }
  }
  return broken;
}

interface SettledDefinitions {
  /** By edited block, its text with the footnotes and calls that stay. */
  texts: ReadonlyMap<number, string>;
  /** By edited block that ends in a footnote, the group that did. */
  ends: ReadonlyMap<number, number>;
  /** The footnotes that stay in edited blocks. */
  footnotes: ReadonlySet<string>;
  /** The footnotes in edited blocks that are not surely shown to readers: text joined to one is hidden with it. */
  hiding: ReadonlySet<string>;
  /** The blocks of those that may have taken text in, by what is gone around them (`mayHide`). */
  joined: ReadonlySet<number>;
  /** The footnotes nothing calls any more, now text. */
  asText: ReadonlySet<string>;
  kept: ReadonlyMap<number, number>;
  /** By kept group of several footnotes, its text when some are written as text and others are still called. */
  parted: ReadonlyMap<number, string>;
  /** By source-only group, the text of it still to write; none when it all goes. */
  sourceOnly: ReadonlyMap<number, string>;
}

/** Every label that can be reached from `roots`, through the text of the footnotes among them. */
function reach(roots: Iterable<string>, through: ReadonlyMap<string, ReadonlySet<string>>): Set<string> {
  const reached = new Set(roots);
  // A set takes in what is added to it while it is read.
  for (const label of reached) for (const next of through.get(label) ?? []) reached.add(next);
  return reached;
}

/**
 * A definition the page used goes with the last thing that used it: the serializer writes
 * a link with its address, and the editor never shows the definition. One in a kept block
 * takes the block with it: a footnote nothing calls any more is not shown to readers at
 * all, so it is written as the text the editor shows. Of several footnotes on neighbouring
 * lines, only those are, and the ones still called stay. A definition nothing used stays.
 *
 * An edited footnote is treated the same. One nothing called when the page was loaded stays
 * one: readers were never shown it, and an edit to it must not show it to them.
 *
 * A footnote calls others only for as long as it is called itself. Null when a definition
 * may have lost its last use and what is left only may use it: that page is saved as the
 * serializer writes it.
 */
function settleDefinitions(
  source: GroupedSource,
  comparison: Comparison,
  current: readonly WrittenBlock[],
  restored: RestoredFootnotes,
): SettledDefinitions | null {
  const { groups, definitions, definitionsIn, uses } = source;
  const kept = new Map(comparison.kept);
  const parted = new Map<number, string>();
  const usedAtLoad = new Set(uses.flatMap(({ used }) => [...used]));
  const repeated = repeatedLabels(source.lines);
  const groupOf = new Map(definitions.map(({ label, group }) => [label, group]));
  const continuedBy = new Map([...restored.continued].map(([block, { group }]) => [group, block]));
  /** Footnotes nothing calls any more, written as text. */
  const asText = new Set<string>();
  const settled = (unused: ReadonlySet<string>, stillUsed: ReadonlySet<string>): SettledDefinitions => {
    const texts = new Map(restored.texts);
    const ends = new Map<number, number>();
    for (const [block, parts] of restored.parts) {
      const isText = ({ label }: FootnotePart) => label !== undefined && asText.has(label);
      if (parts.some(isText)) texts.set(block, parts.map((part) => (isText(part) ? part.written : part.text)).join('\n'));
      const last = parts.at(-1)?.label;
      const group = last === undefined || asText.has(last) ? undefined : groupOf.get(last);
      if (group !== undefined && definitionsIn.get(group)?.at(-1)?.label === last) ends.set(block, group);
    }
    for (const [block, { group, label }] of restored.continued) {
      if (asText.has(label)) texts.delete(block);
      else ends.set(block, group);
    }
    const footnotes = new Set([...restored.labels].filter((label) => !asText.has(label)));
    const isUnsure = ({ label }: FootnotePart) => label !== undefined && footnotes.has(label) && !stillUsed.has(label);
    const hiding = new Set<string>();
    const joined = new Set<number>();
    for (const [block, parts] of restored.parts) {
      for (const part of parts) if (part.label !== undefined && isUnsure(part)) hiding.add(part.label);
      if (parts.some((part) => part.mayHide && isUnsure(part))) joined.add(block);
    }
    return {
      texts,
      ends,
      footnotes,
      hiding,
      joined,
      asText: new Set([...asText, ...unused]),
      kept,
      parted,
      sourceOnly: sourceOnlyText(source, unused),
    };
  };
  for (let pass = 0; definitions.length > 0; pass++) {
    if (pass === MAX_SETTLING) return null;
    const lost: string[] = [];
    const using: string[] = [];
    const naming: string[] = [];
    const usedBy = new Map<string, ReadonlySet<string>>();
    const namedBy = new Map<string, ReadonlySet<string>>();
    const keptBlocks = new Set<number>();
    for (const [index, { count }] of groups.entries()) {
      const { named, used, footnote } = uses[index] ?? NO_USES;
      const first = kept.get(index);
      if (count > 0 && first === undefined) {
        // A link definition a footnote's later paragraph still names stays.
        const block = continuedBy.get(index);
        const still = block === undefined ? undefined : labelsNamed(restored.texts.get(block) ?? '');
        for (const label of named) if (isFootnote(label) || !still?.has(label)) lost.push(label);
        continue;
      }
      for (let block = first ?? 0; block < (first ?? 0) + count; block++) keptBlocks.add(block);
      // The first footnote with a label is the one readers are shown.
      if (footnote !== undefined && !namedBy.has(footnote)) {
        // With another one in a quote or a list, it may not be this one.
        usedBy.set(footnote, repeated.has(footnote) ? NO_USES.used : used);
        namedBy.set(footnote, named);
      } else {
        if (footnote === undefined) using.push(...used);
        naming.push(...named);
      }
    }
    // Markup the editor writes as it found it can still use one.
    const nameAll = (text: string) => {
      for (const [label, { all, plain }] of labelsNamed(text)) if (isFootnote(label) ? all : plain) naming.push(label);
    };
    for (const [index, { text }] of current.entries()) {
      if (keptBlocks.has(index)) continue;
      const parts = restored.parts.get(index);
      if (!parts) {
        using.push(...(restored.calls.get(index) ?? []));
        nameAll(restored.texts.get(index) ?? text);
      }
      for (const { label, written, uses: own } of parts ?? []) {
        if (label === undefined) {
          using.push(...own.used);
          naming.push(...own.named);
        } else if (asText.has(label)) nameAll(written);
        else {
          usedBy.set(label, own.used);
          namedBy.set(label, own.named);
        }
      }
    }

    const affected = reach(lost, namedBy);
    const stillUsed = reach(using, usedBy);
    const stillNamed = reach(naming.concat(using), namedBy);
    const unused = new Set<string>();
    // One that went with its block needs no decision.
    const left = new Set(
      definitions
        .filter(({ group, label }) => groups[group]?.count === 0 || kept.has(group) || (restored.labels.has(label) && !asText.has(label)))
        .map(({ label }) => label),
    );
    for (const label of left) {
      if (!affected.has(label) || stillUsed.has(label)) continue;
      if (stillNamed.has(label) || !usedAtLoad.has(label)) return null;
      unused.add(label);
    }
    let isSettled = true;
    for (const parts of restored.parts.values()) {
      const own = parts.flatMap(({ label }) => (label === undefined || asText.has(label) ? [] : [label]));
      if (!own.some((label) => unused.has(label))) continue;
      // One that is left takes in the text on the lines after it: only when it is shown.
      const isEachShown = own.every((label) => unused.has(label) || stillUsed.has(label));
      for (const label of own) if (unused.has(label) || !isEachShown) asText.add(label);
      isSettled = false;
    }
    for (const group of new Set(
      definitions.filter(({ group, label }) => unused.has(label) && kept.has(group)).map((definition) => definition.group),
    )) {
      const text = partFootnotes(source, group, unused, (label) => stillUsed.has(label) && !repeated.has(label));
      if (text !== null) {
        parted.set(group, text);
        continue;
      }
      parted.delete(group);
      kept.delete(group);
      for (const { label } of definitionsIn.get(group) ?? []) if (isFootnote(label)) asText.add(label);
      isSettled = false;
    }
    if (isSettled) return settled(unused, stillUsed);
  }
  return settled(new Set(), new Set());
}

/**
 * The source of footnotes on neighbouring lines, one paragraph to the editor, with the
 * `unused` ones as text. Null when it is anything else, or none is left. Also when one that
 * is left may not be shown to readers: it takes in the text on the lines after it, which
 * would then be hidden with it.
 */
function partFootnotes(
  { lines, groups, definitionsIn }: GroupedSource,
  index: number,
  unused: ReadonlySet<string>,
  isShown: (label: string) => boolean,
): string | null {
  const group = groups[index];
  const own = definitionsIn.get(index) ?? [];
  if (group?.count !== 1 || own[0]?.from !== group.from) return null;
  if (own.every(({ label }) => unused.has(label)) || !own.every(({ from }) => FOOTNOTE_LINE.test(lines[from] ?? ''))) return null;
  if (!own.every(({ label }) => unused.has(label) || isShown(label))) return null;
  const text = lines.slice(group.from, group.to);
  for (const { label, from } of own)
    if (unused.has(label)) text[from - group.from] = (lines[from] ?? '').replace(/\[(\^[^\]\s]+)\]/, (_match, name: string) => `\\[${name}\\]`);
  return text.join('\n');
}

/** The text of each source-only group, without the definitions of the `unused` labels. */
function sourceOnlyText({ lines, groups, definitions }: GroupedSource, unused: ReadonlySet<string>): Map<number, string> {
  const gone = new Set<number>();
  for (const { label, from, to } of definitions) if (unused.has(label)) for (let line = from; line < to; line++) gone.add(line);
  const left = new Map<number, string>();
  for (const [index, { from, to, count }] of groups.entries()) {
    if (count > 0) continue;
    const text = lines
      .slice(from, to)
      .filter((_line, offset) => !gone.has(from + offset))
      .join('\n');
    if (text !== '') left.set(index, text);
  }
  return left;
}

/**
 * Whether published readers may be shown another page than the one the editor reads. They
 * have footnotes, and the editor does not:
 * - `[^1](/spec)` is a link to the editor, and shows readers a footnote and then "(/spec)";
 * - an indented block after a footnote is part of it, and code to the editor. A footnote
 *   takes in one that now follows it (`joined`), and one that no longer follows what it did
 *   (`moved`) may have left its footnote: a call in it is then only code.
 */
function readsOtherwise({ lines, groups, uses }: GroupedSource, { page, joined, moved }: SplicedSource): boolean {
  if (joined && lines.some((line) => FOOTNOTE_LINE.test(line))) return true;
  if (moved && groups.some(({ from }, index) => INDENTED.test(lines[from] ?? '') && [...(uses[index]?.named ?? [])].some(isFootnote))) return true;
  const footnotes = new Set<string>();
  for (const line of lines) for (const [, label] of line.matchAll(FOOTNOTE_LABEL)) if (label !== undefined) footnotes.add(labelKey(label));
  if (footnotes.size === 0) return false;
  for (const [, label] of page.matchAll(LINK_LIKE_FOOTNOTE)) if (label !== undefined && footnotes.has(labelKey(label))) return true;
  return false;
}

const sourceText = ({ lines }: GroupedSource, { from, to }: SourceGroup): string => lines.slice(from, to).join('\n');
const groupText = (source: GroupedSource, index: number): string => {
  const group = source.groups[index];
  return group ? sourceText(source, group) : '';
};
/** What the serializer wrote for a group when the page was loaded. */
const loadedText = ({ blocks, groups }: GroupedSource, index: number): string => {
  const group = groups[index];
  return group ? joinBlocks(blocks.slice(group.block, group.block + group.count)) : '';
};

interface SplicedSource {
  page: string;
  /** Whether a kept indented block now follows a kept block it did not follow. */
  joined: boolean;
  /** Whether one no longer follows what it followed. */
  moved: boolean;
  /** By kept group that was a later paragraph of a footnote and is in none now, the page around it: it changed for readers, and not in a letter. */
  left: ReadonlyMap<number, RewrittenPart>;
}

/** The page with the source of every kept group, and the serializer's text for the rest. LF. */
function splice(
  source: GroupedSource,
  current: readonly WrittenBlock[],
  { texts, ends, asText, kept, parted, sourceOnly }: SettledDefinitions,
): SplicedSource {
  const { lines, groups } = source;
  /** `ends`: the group an edited footnote was the end of, whose later paragraphs are its own. */
  const items: Array<{ text: string; lead: string; group?: number; ends?: number }> = [];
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
      items.push({ text: texts.get(index) ?? block.text, lead: block.lead || '\n\n', ends: ends.get(index) });
      continue;
    }
    writeSourceOnly(at);
    items.push({ text: parted.get(at) ?? sourceText(source, group), lead: block.lead || '\n\n', group: at });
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
  const groupOf = new Map(source.definitions.map(({ label, group }) => [label, group]));
  const openedAt = new Map<string, number>();
  let markdown = '';
  let joined = false;
  let moved = false;
  const left = new Map<number, RewrittenPart>();
  /** The footnote the page is in, and the item it opened in. */
  let inside: { label: string; item: number } | undefined;
  for (const [index, item] of items.entries()) {
    const group = item.group ?? item.ends;
    const label = group === undefined ? undefined : footnoteOf(source, group);
    const isLater = group !== undefined && !source.definitionsIn.has(group) && INDENTED.test(item.text);
    if (label === undefined || (!isLater && asText.has(label))) inside = undefined;
    else if (!isLater) inside = { label, item: index };
    else if (inside?.label !== label) {
      const from = groups[groupOf.get(label) ?? -1]?.from ?? lines.length;
      const opened = openedAt.get(label);
      if (item.group !== undefined && items[index - 1]?.group !== item.group - 1)
        left.set(item.group, {
          before: lines.slice(Math.min(from, groups[item.group]?.from ?? 0), groups[item.group]?.to).join('\n'),
          after: items
            .slice(opened ?? Math.max(0, index - 1), index + 1)
            .map(({ text }) => text)
            .join('\n\n'),
        });
      inside = undefined;
    }
    if (inside?.item === index) openedAt.set(inside.label, index);
    const previous = items[index - 1];
    const above = previous?.group ?? previous?.ends;
    if (item.group && item.group !== (above ?? -1) + 1 && INDENTED.test(item.text)) {
      moved = true;
      joined ||= above !== undefined;
    }
    if (!previous) {
      markdown += item.text;
      continue;
    }
    if (previous.group !== undefined && item.group === previous.group + 1) {
      markdown += gap(groups[previous.group]?.to ?? 0, groups[item.group]?.from ?? 0);
    } else {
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
  return { page: `${opening.join('')}${markdown}${closing}`, joined, moved, left };
}

/** Untouched groups the serializer's page writes differently, source-only ones it leaves out, and edited ones whose footnotes or calls it `broke`. */
function rewrittenParts(
  source: GroupedSource,
  { untouched }: Comparison,
  { kept, parted, sourceOnly }: Pick<SettledDefinitions, 'kept' | 'parted' | 'sourceOnly'>,
  broke: ReadonlyMap<number, string>,
  spliced?: SplicedSource,
): RewrittenPart[] {
  const parts: RewrittenPart[] = [];
  for (const [index, group] of source.groups.entries()) {
    if (spliced && (group.count === 0 || kept.has(index))) {
      const part = parted.get(index);
      const left = spliced.left.get(index);
      if (part !== undefined) parts.push({ before: sourceText(source, group), after: part });
      else if (left !== undefined) parts.push(left);
      continue;
    }
    if (group.count === 0) {
      const left = sourceOnly.get(index);
      if (left !== undefined) parts.push({ before: left, after: '' });
      continue;
    }
    const before = sourceText(source, group);
    const after = untouched.get(index);
    // A group the writer edited all of is theirs, as is one that is gone. So is one run of
    // lines they edited part of: a paragraph the editor splits around its image.
    if (after === undefined || (!after.all && chunksOf(source.lines, group.from, group.to).length === 1)) {
      const text = broke.get(index);
      // One that lost its later paragraphs too is said with them.
      const isSaid = text !== undefined && [...(spliced?.left.values() ?? [])].some((part) => part.before.startsWith(`${before}\n`));
      if (text !== undefined && !isSaid) parts.push({ before, after: text });
      continue;
    }
    const now = after.all ? after.text : loadedText(source, index);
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
/** The same with every label as it is, once the writer has typed a character the made-up ones have. */
const groupedAsWritten = new WeakMap<LoadedPage, GroupedSource>();

// Only paired block components from the loaded document can have Markdown
// children. A comparison, autolink or literal tag in a code span cannot.
function containsComponent(block: PMNode): boolean {
  const component = (node: PMNode) => Boolean(node.isBlock && node.attrs.sourceOpen && node.attrs.sourceClose);
  let found = component(block);
  if (!found)
    block.descendants((node) => {
      if (component(node)) found = true;
      return !found && !node.isTextblock;
    });
  return found;
}

// Find a single path through the transaction. In particular, a changed
// list or table must still have exactly the same structure and marks.
function changedChild(before: PMNode, after: PMNode) {
  if (!before.sameMarkup(after) || before.childCount !== after.childCount) return;
  let changed = -1;
  for (let i = 0; i < before.childCount; i++) {
    if (before.child(i) === after.child(i)) continue;
    if (changed !== -1) return;
    changed = i;
  }
  if (changed !== -1) return { before: before.child(changed), after: after.child(changed) };
}

// Spaces that Markdown would collapse or trim cannot survive a reload.
function plainWords(text: string) {
  return /^[\p{L}\p{M}\p{N} ]+$/u.test(text) && !/^ | {2}| $/.test(text);
}

function largeComponentEdit(loaded: LoadedPage, doc: PMNode, serialize: (block: PMNode) => string, parse: (source: string) => PMNode) {
  const { source } = loaded;
  // The reader strips MDX comments, including ones between a label and its colon.
  if (!source.includes('<') || source.includes('[^') || source.includes(']:') || source.includes(']{/*')) return;
  const change = changedChild(loaded.doc, doc);
  if (!change) return;
  const { before, after } = change;
  const open = String(before.attrs.sourceOpen ?? '').trim();
  const close = String(before.attrs.sourceClose ?? '').trim();
  if (!open || !close || !before.sameMarkup(after)) return;
  const start = source.indexOf(open);
  const last = source.indexOf(close);
  if (start < 0 || last <= start || start !== source.lastIndexOf(open) || last !== source.lastIndexOf(close)) return;
  const end = last + close.length;
  if (start && !/\r?\n\r?\n$/.test(source.slice(Math.max(0, start - 4), start))) return;
  if (end !== source.length && !/^\r?\n(?:\r?\n|$)/.test(source.slice(end))) return;
  const original = source.slice(start, end);
  if (exceedsUtf8Bytes(original, COMPONENT_MAX_BYTES)) return;

  function apply(at: number, removed: string, value: string) {
    if (exceedsUtf8Bytes(serialize(after), COMPONENT_MAX_BYTES)) return;
    const encoder = new TextEncoder();
    if (encoder.encode(original).length - encoder.encode(removed).length + encoder.encode(value).length > COMPONENT_MAX_BYTES) return;
    const candidate = checkedComponentSource(original, at, removed.length, value, after, parse);
    if (candidate !== undefined) return source.slice(0, start) + candidate + source.slice(end);
  }

  // A new paragraph after the sole paragraph can use the page's line
  // ending without reflowing anything or joining a neighboring block.
  if (before.childCount === 1 && after.childCount === 2 && before.child(0).eq(after.child(0))) {
    const first = before.child(0);
    const second = after.child(1);
    if (first.type.name !== 'paragraph' || !first.sameMarkup(second) || !plainWords(second.textContent) || serialize(second) !== second.textContent)
      return;
    const line = serialize(first);
    const indent = /^\n( {0,3})/.exec(original.slice(open.length))?.[1];
    if (!line || indent === undefined || original !== `${open}\n${indent}${line}\n${close}`) return;
    const ending = readLineEndings(source)?.dominant ?? '\n';
    const insert = ending + indent + second.textContent + ending;
    return apply(original.length - close.length, '', insert);
  }

  // Locate the whole changed block, not just a word that could also be
  // in an attribute or opaque child. A compact table, lazy quote, etc.
  // cannot be matched by its serialization and needs the regular writer.
  let block = changedChild(before, after);
  while (block?.before.attrs.sourceOpen) block = changedChild(block.before, block.after);
  if (!block) return;
  let leaf = block;
  while (!leaf.before.isText) {
    // The transaction retains the original fence lines, so a reopened edit cannot match it.
    if (leaf.before.attrs.sourceFenceLines) return;
    if (leaf.after.isTextblock && /^[ \t]|[ \t]{2}|[ \t]$/.test(leaf.after.textContent)) return;
    const child = changedChild(leaf.before, leaf.after);
    if (!child) return;
    leaf = child;
  }
  const old = leaf.before.text;
  const next = leaf.after.text;
  if (!old || !next || !leaf.before.sameMarkup(leaf.after) || !plainWords(old.trim()) || !plainWords(next.trim())) return;
  if (old.startsWith(' ') !== next.startsWith(' ') || old.endsWith(' ') !== next.endsWith(' ')) return;
  // Four-space indentation in a tab can load as code. Match the literal
  // line in that case, without introducing the writer's synthetic fence.
  const indented = block.before.type.name === 'codeBlock' && !block.before.attrs.sourceFenceOpen;
  const written = indented ? old : serialize(block.before).replace(/\n$/, '');
  const at = original.indexOf(written);
  const offset = written.indexOf(old);
  if (at < open.length || at !== original.lastIndexOf(written) || offset < 0 || offset !== written.lastIndexOf(old)) return;
  const prefix = original.slice(original.lastIndexOf('\n', at - 1) + 1, at);
  if (!/^ *$/.test(prefix) || !/^\r?\n/.test(original.slice(at + written.length))) return;
  return apply(at + offset, old, next);
}

/** One formatted paragraph can need the whole-block writer while a separate
 * component needs its original children. Restrict this pass to stable block
 * boundaries. Definitions, moves and ambiguous groups need the page splice. */
function independentEdits(
  loaded: LoadedPage,
  doc: PMNode,
  storage: MarkdownStorage,
  parse: (source: string) => PMNode,
  serialize: (block: PMNode) => string,
  literalOnly: boolean,
): string | undefined {
  const { source } = loaded;
  if (!source.includes('<') || source.includes('[^') || loaded.doc.childCount !== doc.childCount || !containsComponent(loaded.doc)) return;
  const current = writtenBlocks(doc, storage.serializeBlocks(doc), LABELS_AS_WRITTEN);
  let groupedSource = grouped.get(loaded);
  if (!groupedSource) {
    const original = writtenBlocks(loaded.doc, storage.serializeBlocks(loaded.doc), LABELS_AS_WRITTEN);
    groupedSource = groupSource(normalizeLineEndings(source), original, LABELS_AS_WRITTEN);
    grouped.set(loaded, groupedSource);
  }
  const { blocks, groups, definitions, lines } = groupedSource;
  if (definitions.length || blocks.length < 2 || current.length !== blocks.length || groups.length !== blocks.length) return;
  if (groups.some((group, index) => group.count !== 1 || group.block !== index || (index > 0 && group.from <= (groups[index - 1]?.to ?? 0)))) return;
  const originals = new Set(blocks.map((block) => block.node));
  const endings = readLineEndings(source);
  const parts = lines.map((line, i) => line + (endings?.endings[i] ?? (i === lines.length - 1 ? '' : '\n')));
  let kept = false;
  let rewritten = false;
  for (const group of groups) {
    const before = blocks[group.block];
    const after = current[group.block];
    if (!before || !after) return;
    if (before.node === after.node) {
      if (containsComponent(before.node)) kept = true;
      continue;
    }
    if (originals.has(after.node) || before.node.type !== after.node.type) return;
    const { from, to } = group;
    const ending = endings?.endings[to - 1] ?? (to === lines.length ? '' : '\n');
    const raw = parts.slice(from, to).join('');
    const original = raw.slice(0, raw.length - ending.length);
    const wrap = (node: PMNode) => doc.type.create(null, node);
    const candidate = editedComponentSource(
      { source: original, serialized: before.text, doc: wrap(before.node) },
      wrap(after.node),
      serialize,
      parse,
      { pageEnding: endings?.dominant ?? '\n', literalOnly },
    );
    if (candidate !== undefined) {
      kept = true;
      parts[from] = candidate + ending;
    } else {
      rewritten = true;
      // Match unchanged lines only within this block. New lines use the page's usual ending.
      const block = endings && {
        source: original,
        normalized: normalizeLineEndings(original),
        lines: lines.slice(from, to),
        endings: endings.endings.slice(from, to - 1),
        dominant: endings.dominant,
      };
      parts[from] = restoreLineEndings(block, after.text) + ending;
    }
    parts.fill('', from + 1, to);
  }
  // A local paragraph rewrite can preserve the source of every block.
  // Only the older literal-only pass needs a whole-block rewrite.
  if (!kept || (literalOnly && !rewritten)) return;
  const page = parts.join('');
  // Reject a replacement that changes the way the reader groups a neighbor
  // (for example a list continuation or a fence extending into the next block).
  const expected = groups.flatMap(({ from, to }) => readerBlocks(parts.slice(from, to).join('')));
  const actual = readerBlocks(page);
  return expected.length === actual.length && expected.every((block, index) => block === actual[index]) ? page : undefined;
}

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
  // A restored component margin can make the first serialization byte-identical
  // even on a mixed-ending page. Keep matching the edited lines there.
  if (
    source.slice(0, source.length - finalLineEnding(source).length) === loaded.serialized &&
    !(source.includes('<') && source.includes('\r') && new Set(readLineEndings(source)?.endings).size > 1)
  )
    return asWritten;
  const { doc, schema } = editor.state;
  const parse = (text: string) => createDocument(storage.parser.parse(normalizeLineEndings(text)), schema);
  const serialize = (block: PMNode) => storage.serializeBlocks(schema.topNodeType.create(null, block)).markdown;
  const large = exceedsUtf8Bytes(source, SPLICE_MAX_BYTES);
  const largeOutput = exceedsUtf8Bytes(written, SPLICE_MAX_BYTES);
  if (large || largeOutput) {
    try {
      const page = largeComponentEdit(loaded, doc, serialize, parse);
      if (page !== undefined) return { markdown: page, rewritten: NOTHING_REWRITTEN };
    } catch {
      // A component that cannot be checked in isolation needs the regular save.
    }
  }
  if (!large) {
    const comparable = (node: PMNode) =>
      storage
        .serializeBlocks(node)
        .markdown.split('\n')
        .map((line) => line.trimEnd())
        .join('\n');
    // A child rewrite can fail on reload even when the previous literal
    // splice would work. Check each candidate against its own expected edit.
    for (const mode of ['page', 'blocks', 'literal'] as const) {
      try {
        let expected = doc;
        const candidate =
          mode === 'page'
            ? editedComponentSource(loaded, doc, serialize, parse, {
                onSplit(normalized) {
                  expected = normalized;
                },
              })
            : independentEdits(loaded, doc, storage, parse, serialize, mode === 'literal');
        if (candidate === undefined) continue;
        if (exceedsUtf8Bytes(candidate, SPLICE_MAX_BYTES)) {
          // The writer can omit enough layout for only the literal edit to cross the limit.
          if (mode === 'page' && !largeOutput) {
            const page = largeComponentEdit(loaded, doc, serialize, parse);
            if (page !== undefined) return { markdown: page, rewritten: NOTHING_REWRITTEN };
          }
          continue;
        }
        if (comparable(parse(candidate)) === comparable(expected)) {
          return { markdown: candidate, rewritten: NOTHING_REWRITTEN };
        }
      } catch {
        // Try the next candidate before falling back to the page writer.
      }
    }
  }
  try {
    const saved = storage.serializeBlocks(doc);
    const group = (labels: FootnoteLabels) =>
      groupSource(labels.hide(lines), writtenBlocks(loaded.doc, storage.serializeBlocks(loaded.doc), labels), labels);
    const lines = normalizeLineEndings(source);
    let groups = grouped.get(loaded);
    if (!groups) {
      groups = group(footnoteLabels(lines, loaded.serialized));
      grouped.set(loaded, groups);
    }
    if (groups.labels.isTaken(saved.markdown)) {
      groups = groupedAsWritten.get(loaded) ?? group(LABELS_AS_WRITTEN);
      groupedAsWritten.set(loaded, groups);
    }
    const { labels } = groups;
    const current = writtenBlocks(doc, saved, labels);
    const comparison = compareGroups(groups, current);
    const runs = editedRuns(groups, comparison, current);
    const endings = readLineEndings(source);
    const oneEnding = !endings || endings.endings.every((ending) => ending === endings.dominant);
    const mayKeep = oneEnding && !large && !exceedsUtf8Bytes(saved.markdown, SPLICE_MAX_BYTES);
    const reread = (text: string) => {
      const again = createDocument(storage.parser.parse(text), schema);
      return writtenBlocks(again, storage.serializeBlocks(again), labels);
    };
    const restored = mayKeep ? restoreFootnotes(groups, comparison, runs, current) : NOTHING_RESTORED;
    const brokenIn = ({ texts, ...footnotes }: Pick<SettledDefinitions, 'texts' | 'footnotes' | 'ends' | 'hiding' | 'joined'>) => {
      const textOf = (block: number) => texts.get(block) ?? current[block]?.text ?? '';
      const broken = brokenCalls(groups, runs, textOf);
      try {
        return new Map([...broken, ...brokenFootnotes(groups, comparison, runs, footnotes, textOf, current)]);
      } catch {
        // It only finds what to report: the page is saved the same without it.
        return broken;
      }
    };
    const shown = (parts: readonly RewrittenPart[]) => parts.map(({ before, after }) => ({ before: labels.show(before), after: labels.show(after) }));
    // With the footnotes and calls of the edited blocks, and without when the editor then reads another page.
    for (const footnotes of restored.texts.size > 0 ? [restored, NOTHING_RESTORED] : [NOTHING_RESTORED]) {
      const settled = mayKeep ? settleDefinitions(groups, comparison, current, footnotes) : null;
      if (!settled) continue;
      const splicedSource = splice(groups, current, settled);
      const spliced = labels.show(splicedSource.page);
      if (readsOtherwise(groups, splicedSource) || !readsAs(reread(spliced), current, () => reread(saved.markdown))) continue;
      return {
        markdown: endings ? spliced.replaceAll('\n', endings.dominant) : spliced,
        rewritten: shown(rewrittenParts(groups, comparison, settled, brokenIn(settled), splicedSource)),
      };
    }
    const settled = settleDefinitions(groups, comparison, current, NOTHING_RESTORED) ?? {
      kept: comparison.kept,
      parted: new Map(),
      sourceOnly: sourceOnlyText(groups, new Set()),
    };
    return {
      markdown,
      rewritten: shown(
        rewrittenParts(
          groups,
          comparison,
          settled,
          brokenIn({ texts: new Map(), footnotes: new Set(), ends: new Map(), hiding: new Set(), joined: new Set() }),
        ),
      ),
    };
  } catch {
    // The save matters more than its formatting.
    return asWritten;
  }
}
