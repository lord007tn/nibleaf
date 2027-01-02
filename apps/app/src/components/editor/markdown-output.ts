import type { Editor } from '@tiptap/core';
import { isHistoryTransaction } from '@tiptap/pm/history';
import type { Fragment, Mark, Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, type Selection, type SelectionBookmark, type Transaction } from '@tiptap/pm/state';
import { type Mappable, ReplaceAroundStep, ReplaceStep } from '@tiptap/pm/transform';
import { MarkdownSerializerState } from 'prosemirror-markdown';
import { Markdown } from 'tiptap-markdown';
import { readStructuredSource } from './extensions/mdx-roundtrip';
import {
  createPositionedLineEndings,
  mapLineEndings,
  normalizeLineEndings,
  type PositionedLineEndings,
  positionedLines,
  readLineEndings,
  restorePositionedLineEndings,
  type SerializedLineOwner,
  type SerializedPage,
  type SourceLineEndings,
} from './line-endings';
import { endsLineAtMarker } from './list-item-leads';
import {
  escapeStructuredHtmlBraces,
  STRUCTURED_BLOCK_NODES,
  type StructuredHtmlSource,
  structuredLinkSource,
  unchangedStructuredLinkBody,
  writeStructuredHtmlBlock,
} from './structured-html-source';
import { authoredFenceBoundary, readsBackTight, writesTight } from './tight-lists';

/*
 * Saving a page writes its Markdown into one output buffer (#612). The serializer
 * and the editor's own node writers kept asking that buffer questions about its
 * end: does it end at a blank line (a regular expression run over the whole
 * string), what is on its last line, does it end with this paragraph's text, and
 * then cut it back with `slice`. Each question read or copied everything written
 * so far, once per block or per bold run, so a page twice as long took about four
 * times as long to save, on every autosave.
 *
 * Here the output is a list of the pieces written, in order, and each question
 * looks only at the end it is about: the last character, the current line, the
 * text written since a known length. Every piece is written once and joined once,
 * when the serializer is done. The Markdown is the same, byte for byte: each
 * method below is prosemirror-markdown's or tiptap-markdown's own, with its
 * reads of the whole output replaced by reads of its end.
 */

/** The pieces of Markdown written so far, read only from the end. */
export class MarkdownOutput {
  private pieces: string[] = [];
  private owners: Array<SerializedLineOwner | null> | null = null;
  private joined: string | null = null;
  owner: SerializedLineOwner | null = null;
  get tracksLines(): boolean {
    return this.owners !== null;
  }

  trackLines(): void {
    this.owners = this.pieces.map(() => null);
  }

  claimLastPiece(): void {
    if (this.owners?.length) this.owners[this.owners.length - 1] = this.owner;
  }

  *ownedPieces(): IterableIterator<{ text: string; owner: SerializedLineOwner | null }> {
    for (const [index, text] of this.pieces.entries()) yield { text, owner: this.owners?.[index] ?? null };
  }
  /** Characters written so far. */
  length = 0;
  /** Characters read back from the output or copied out of it (`sliceFrom`,
   *  `lineStart`, the final join), so tests can bound the work (#612). */
  charactersRead = 0;

  append(text: string): void {
    if (text === '') return;
    this.pieces.push(text);
    this.owners?.push(this.owner);
    this.joined = null;
    this.length += text.length;
  }

  /** The last character written, or '' before anything is. */
  lastChar(): string {
    const last = this.pieces[this.pieces.length - 1];
    this.charactersRead += last ? 1 : 0;
    return last ? (last[last.length - 1] ?? '') : '';
  }

  /** Whether the output is empty or ends with a line break: prosemirror-markdown's `/(^|\n)$/`. */
  atLineStart(): boolean {
    return this.length === 0 || this.lastChar() === '\n';
  }

  /** What was written from `start` (a length the output had) to now. */
  sliceFrom(start: number): string {
    if (start >= this.length) return '';
    const tail: string[] = [];
    let remaining = this.length - start;
    for (let index = this.pieces.length - 1; remaining > 0; index -= 1) {
      const piece = this.pieces[index] ?? '';
      tail.push(piece.length > remaining ? piece.slice(piece.length - remaining) : piece);
      remaining -= piece.length;
    }
    this.charactersRead += this.length - start;
    return tail.reverse().join('');
  }

  /** Where the current line starts: just after the last line break, or 0. */
  lineStart(): number {
    let end = this.length;
    for (let index = this.pieces.length - 1; index >= 0; index -= 1) {
      const piece = this.pieces[index] ?? '';
      const at = piece.lastIndexOf('\n');
      this.charactersRead += at === -1 ? piece.length : piece.length - at;
      if (at !== -1) return end - piece.length + at + 1;
      end -= piece.length;
    }
    return 0;
  }

  /** The last line written, without a line break that ends it (a table writes its own):
   *  '' after a blank line or before anything is written. Only that line is read. */
  lastLine(): string {
    const end = this.lastChar() === '\n' ? this.length - 1 : this.length;
    let start = end;
    const parts: string[] = [];
    let pieceEnd = this.length;
    for (let index = this.pieces.length - 1; index >= 0 && pieceEnd > 0; index -= 1) {
      const piece = this.pieces[index] ?? '';
      const pieceStart = pieceEnd - piece.length;
      if (pieceStart < end) {
        const to = Math.min(piece.length, end - pieceStart);
        const at = piece.lastIndexOf('\n', to - 1);
        parts.push(piece.slice(at + 1, to));
        start = pieceStart + at + 1;
        if (at !== -1) break;
      }
      pieceEnd = pieceStart;
    }
    this.charactersRead += end - start;
    return parts.reverse().join('');
  }

  /** The piece holding the character at `start` (a length the output had), and where that
   *  piece starts; the piece count and the length when `start` is the end. */
  private pieceAt(start: number): { index: number; offset: number } {
    let index = this.pieces.length;
    let offset = this.length;
    while (index > 0 && offset > start) {
      index -= 1;
      offset -= this.pieces[index]?.length ?? 0;
    }
    return { index, offset };
  }

  /** What was written from `start` (a length the output had) to the next line break, or
   *  to now: only that line is read. */
  lineFrom(start: number): string {
    let { index, offset } = this.pieceAt(start);
    let at = start - offset;
    let line = '';
    for (; index < this.pieces.length; index += 1, at = 0) {
      const piece = this.pieces[index] ?? '';
      const end = piece.indexOf('\n', at);
      line += piece.slice(at, end === -1 ? piece.length : end);
      if (end !== -1) break;
    }
    this.charactersRead += line.length;
    return line;
  }

  /** Put `text` in at `start` (a length the output had), before what was written from there. */
  insertAt(start: number, text: string): void {
    if (text === '') return;
    const { index, offset } = this.pieceAt(start);
    const piece = this.pieces[index];
    if (piece === undefined) {
      this.pieces.push(text);
      this.owners?.push(this.owner);
    } else {
      const owner = this.owners?.[index] ?? null;
      // The component serializer inserts a missing separator back at its opener
      // while writing its closer. Attribute that new line to the opening edge.
      const insertedOwner = this.owner?.edge === 'end' ? { ...this.owner, edge: 'start' as const } : this.owner;
      const parts = [piece.slice(0, start - offset), text, piece.slice(start - offset)];
      this.pieces.splice(index, 1, ...parts.filter(Boolean));
      this.owners?.splice(index, 1, ...[owner, insertedOwner, owner].filter((_, at) => parts[at] !== ''));
    }
    this.joined = null;
    this.length += text.length;
  }

  /** Cut the output back to its first `length` characters. */
  truncate(length: number): void {
    while (this.length > length) {
      const piece = this.pieces.pop() ?? '';
      const owner = this.owners?.pop() ?? null;
      this.length -= piece.length;
      if (this.length < length) {
        const kept = piece.slice(0, length - this.length);
        this.pieces.push(kept);
        this.owners?.push(owner);
        this.length += kept.length;
      }
    }
    this.joined = null;
  }

  /** All of it, joined once (and kept joined, so reading it again copies nothing). */
  toString(): string {
    if (this.joined !== null) return this.joined;
    if (this.pieces.length > 1) {
      this.charactersRead += this.length;
      const joined = this.pieces.join('');
      if (this.owners) {
        this.joined = joined;
        return joined;
      }
      this.pieces = [joined];
    }
    return this.pieces[0] ?? '';
  }

  /** Replace everything written with `text`. */
  reset(text: string): void {
    this.pieces = text === '' ? [] : [text];
    this.length = text.length;
    if (this.owners) this.owners = text === '' ? [] : [this.owner];
    this.joined = null;
  }
}

type InlineState = { start: number; delimiter: string; end?: number };
type ScanDelims = (this: { src: string; posMax: number }, start: number, canSplitWord: boolean) => { can_open: boolean; can_close: boolean };

/** markdown-it's delimiter scan, which tiptap-markdown trims bold and italic runs with. */
const scanDelimsOf = (editor: Editor): ScanDelims => {
  const storage = editor.storage as unknown as { markdown: { parser: { md: { inline: { State: { prototype: { scanDelims: ScanDelims } } } } } } };
  return storage.markdown.parser.md.inline.State.prototype.scanDelims;
};

/*
 * tiptap-markdown's `trimInline` (src/util/markdown.js), unchanged except that it
 * runs on the end of the output that holds the run instead of all of it, and uses
 * `slice` for `substring` (every index here is non-negative, where the two agree).
 * It only changes text from the run's start on, and reads at most two characters
 * before a position it scans (a surrogate pair before the delimiter), so the
 * window starts two characters before the run.
 */
function shiftDelim(text: string, delim: string, start: number, offset: number): string {
  let res = text.slice(0, start) + text.slice(start + delim.length);
  res = res.slice(0, start + offset) + delim + res.slice(start + offset);
  return res;
}

function trimInline(scanDelims: ScanDelims, text: string, delim: string, from: number, to: number): string {
  const scan = (src: string, pos: number) => scanDelims.call({ src, posMax: src.length }, pos, true);
  let res = text;
  let start = from;
  while (start < to) {
    if (scan(res, start).can_open) break;
    res = shiftDelim(res, delim, start, 1);
    start += 1;
  }
  let end = to;
  while (end > start) {
    if (scan(res, end).can_close) break;
    res = shiftDelim(res, delim, end, -1);
    end -= 1;
  }
  if (end - start < delim.length + 1) res = res.slice(0, start) + res.slice(end + delim.length);
  return res;
}

/** A list item marker's bullet or ordered delimiter (`-`, `*`, `.`, `)`). */
const markerOf = (marker: string): string => /^ *(?:([-*+])|\d+([.)]))/.exec(marker)?.slice(1).find(Boolean) ?? '';

/** A list item's marker with the other bullet (`*` for `-`, `-` for the others) or delimiter (`.` and `)`). */
const alternateMarker = (marker: string): string =>
  marker.replace(/^( *)(?:([-*+])|(\d+)([.)]))/, (_match, indent: string, bullet?: string, number?: string, delimiter?: string) =>
    bullet ? `${indent}${bullet === '-' ? '*' : '-'}` : `${indent}${number}${delimiter === '.' ? ')' : '.'}`,
  );

/**
 * The bullet a bullet list's markers take so that `line`, the line its first marker is
 * written on, does not end as a thematic break: three or more of one of `-` and `*`,
 * with only spaces after the container prefixes before them (`- - - `, `1. * * * `,
 * `> - - - `). An item emptied in a list led by lists ends its line at the marker, so
 * `- - - x` with `x` deleted read back as a rule, and the item after it as indented
 * code. The bullet given is kept when it is safe, then the other of `-` and `*`, then
 * `+`, which never makes a rule; never `avoid`, the bullet of a list of its type just
 * before it (renderList).
 */
function bulletOutsideRule(line: string, bullet: string, avoid: string | undefined): string {
  const makesRule = (candidate: string) => {
    if (candidate === '+') return false;
    let count = 1;
    for (let index = line.length - 1; index >= 0; index--) {
      const character = line[index];
      if (character === candidate) count++;
      else if (character !== ' ' && character !== '\t') break;
    }
    return count >= 3;
  };
  return [bullet, bullet === '-' ? '*' : '-', '+'].find((candidate) => candidate !== avoid && !makesRule(candidate)) ?? bullet;
}

type NodeWriters = Record<string, (state: MarkdownSerializerState, node: PMNode, parent: PMNode, index: number) => void>;
type MarkWriters = Record<string, { open: unknown; close: unknown; escape?: boolean; expelEnclosingWhitespace?: boolean; mixable?: boolean }>;
type SerializerOptions = { tightLists?: boolean; hardBreakNodeName?: string; strict?: boolean };

/** A GFM delimiter can interrupt even a single-column paragraph without a pipe.
 * The header ends in the hard break's backslash, so its last cell is never empty. */
function tableDelimiterAfterBreak(previous: string, prefixLength: number, line: string): boolean {
  const cells = line.replace(/^\||\|$/g, '').split('|');
  if (!cells.every((cell) => /^:?-+:?$/.test(cell.trim()))) return false;
  const header = previous.slice(prefixLength).trimStart();
  let columns = 1;
  let editorColumns = 1;
  for (let i = header.startsWith('|') ? 1 : 0; i < header.length; i++) {
    if (header[i] === '\\') i++;
    else if (header[i] === '|') {
      columns++;
      // markdown-it treats any backslash just before a pipe as escaping
      // it. The reader counts the pipe after an even run of backslashes.
      if (header[i - 1] !== '\\') editorColumns++;
    }
  }
  if (cells.length === columns || cells.length === editorColumns) return true;
  // markdown-it tries tables before lists, so in "- | a | b" it can count
  // the bullet as a third cell. The reader counts only the two inside it.
  return cells.length === editorColumns + 1 && header.startsWith('|') && /[-+*.)] +$/.test(previous.slice(0, prefixLength));
}

/** Closing strike after this space leaves a delimiter inside the next mark. */
function canMixStrikeAcrossMarkBoundary(parent: PMNode, scanDelims: ScanDelims): boolean {
  const { strike, bold } = parent.type.schema.marks;
  if (!strike || !bold) return false;
  for (let index = 1; index < parent.childCount; index++) {
    const previous = parent.child(index - 1);
    const next = parent.child(index);
    if (
      previous.isText &&
      /\s$/.test(previous.text ?? '') &&
      strike.isInSet(previous.marks) &&
      strike.isInSet(next.marks) &&
      bold.isInSet(next.marks) &&
      !bold.isInSet(previous.marks)
    ) {
      // A third mark can reorder the surrounding delimiters when strike becomes mixable.
      return parent.children.every(({ marks, text }, at) => {
        if (!strike.isInSet(marks)) return true;
        if (marks.some((mark) => mark.type !== strike && mark.type !== bold)) return false;
        const before = parent.children[at - 1];
        if (before && strike.isInSet(before.marks)) return true;
        // A mixed strike can put punctuation directly after its opener. A
        // delimiter after a word cannot open there (`a~~-b`).
        const left = text && /^\s/.test(text) ? ' ' : (before?.text?.slice(-2) ?? '');
        const src = `${left}~~${text?.trimStart().slice(0, 2) ?? ''}`;
        return scanDelims.call({ src, posMax: src.length }, left.length, true).can_open;
      });
    }
  }
  return false;
}

/** Continue mixable marks in their current order across a change of style. */
function orderMixableMarks(wanted: Mark[], active: readonly Mark[], mixable: (mark: Mark) => boolean): void {
  for (const [at, mark] of wanted.entries()) {
    if (!mixable(mark)) break;
    for (const [previous, open] of active.entries()) {
      if (!mixable(open)) break;
      if (!mark.eq(open)) continue;
      // Insert before the mark at the old position. Removing an earlier
      // entry shifts that position one place to the left.
      const target = previous > at ? previous - 1 : previous;
      if (at !== target) {
        wanted.splice(at, 1);
        wanted.splice(target, 0, mark);
      }
      break;
    }
  }
}

/** prosemirror-markdown's state with the members its typings mark internal. */
interface StateInternals {
  readonly marks: MarkWriters;
  delim: string;
  closed: PMNode | null;
  inTightList: boolean;
  readonly options: SerializerOptions;
  flushClose(size?: number): void;
  atBlank(): boolean;
}
const SerializerState = MarkdownSerializerState as unknown as new (
  nodes: NodeWriters,
  marks: MarkWriters,
  options: SerializerOptions,
) => MarkdownSerializerState & StateInternals;

/**
 * The serializer state the editor saves with: prosemirror-markdown's, with
 * tiptap-markdown's handling of bold and italic runs, writing into a
 * `MarkdownOutput` (see the note at the top).
 */
class LinearMarkdownSerializerState extends SerializerState {
  declare output: MarkdownOutput;
  inTable = false;
  /** The nodes being rendered, outermost first, each with its parent and index: a
   *  fence reads what comes after the containers it ends (fence-source.ts). */
  readonly path: Array<{
    node: PMNode;
    parent: PMNode | Fragment;
    index: number;
    position: number;
    lastChildEnd?: number;
    lastChildIndex?: number;
    listTight?: boolean;
    continuations?: { header: number; starts: number[] };
  }> = [];
  /** The output's length after each top-level block: where its text ends (`serializeBlocks`). */
  readonly blockEnds: number[] = [];
  private readonly offsets = new WeakMap<object, number[]>();
  private readonly writtenHeadings = new WeakSet<StructuredHtmlSource>();
  private closedOwner: SerializedLineOwner | null = null;
  /** The marker each list was written with: its bullet, or its ordered delimiter (`renderList`). */
  private readonly listMarkers = new WeakMap<PMNode, string>();
  private readonly inlines: InlineState[] = [];
  private atInlineStart = false;
  private structuredLinkBody: { from: number; start: number } | undefined;
  private readonly scanDelims: ScanDelims;

  constructor(nodes: NodeWriters, marks: MarkWriters, options: SerializerOptions, scanDelims: ScanDelims) {
    super(nodes, { ...marks }, options);
    this.scanDelims = scanDelims;
  }

  override flushClose(size = 2): void {
    if (!this.closed) return;
    const owner = this.output.owner;
    if (this.output.tracksLines) this.output.owner = this.closedOwner;
    if (!this.atBlank()) this.output.append('\n');
    if (size > 1) {
      let delimMin = this.delim;
      const trim = /\s+$/.exec(delimMin);
      if (trim) delimMin = delimMin.slice(0, delimMin.length - trim[0].length);
      for (let i = 1; i < size; i++) this.output.append(`${delimMin}\n`);
    }
    this.closed = null;
    this.closedOwner = null;
    this.output.owner = owner;
  }

  override closeBlock(node: PMNode): void {
    super.closeBlock(node);
    if (this.output.tracksLines) {
      const at = this.path.findLastIndex((entry) => entry.node === node);
      const entry = this.path[at];
      // A list closes each item through wrapBlock, passing the list itself.
      // Interior gaps belong to that item; the final gap belongs to the list.
      if (entry?.lastChildEnd === this.output.length && entry.lastChildIndex !== undefined && entry.lastChildIndex < node.childCount - 1) {
        const child = node.child(entry.lastChildIndex);
        const position = entry.position + 1 + (this.offsets.get(node)?.[entry.lastChildIndex] ?? 0);
        this.closedOwner = { node: child, position, depth: at + 1, edge: child.isTextblock || child.isAtom ? 'body' : 'end' };
        return;
      }
      this.closedOwner = entry
        ? {
            node,
            position: entry.position,
            depth: at,
            edge: node.isTextblock || node.isAtom ? 'body' : this.output.owner?.node === node ? this.output.owner.edge : 'end',
          }
        : this.output.owner;
    }
  }

  /**
   * prosemirror-markdown's renderList, with three changes:
   * - a list marked tight is written loose when one of its items cannot be written on
   *   consecutive lines (`writesTight`), and any list is written tight when it reads
   *   back tight anyway (`readsBackTight`);
   * - a bullet list whose first item ends its line at the marker takes a bullet that keeps
   *   that line from reading as a thematic break (`bulletOutsideRule`);
   * - a list written after a list of its type, with nothing written between them (empty
   *   paragraphs write nothing), takes the other marker when it would have the same one:
   *   `*` for `-`, `)` for `.`. With the same marker, the blank lines between them did
   *   not end the first, and the two read back as one loose list. (tiptap-markdown
   *   alternates the `.` and `)` of ordered lists that are next to each other itself.)
   */
  override renderList(node: PMNode, delim: string, firstDelim: (index: number) => string): void {
    const before = this.listWrittenBefore(node);
    // After a list of its type, past empty paragraphs too: they read back as next to each other.
    if (this.closed && (this.closed.type === node.type || before)) this.flushClose(3);
    else if (this.inTightList) this.flushClose(1);
    const avoid = before ? this.listMarkers.get(before) : undefined;
    const alternate = !!before && markerOf(firstDelim(0)) === avoid;
    let bullet: string | null = null;
    const first = node.firstChild;
    if (first && endsLineAtMarker(first)) {
      const current = markerOf(alternate ? alternateMarker(firstDelim(0)) : firstDelim(0));
      if (current === '-' || current === '*' || current === '+') {
        // What the marker follows on its line: the close and the container prefixes, written first as wrapBlock would.
        this.write();
        const safe = bulletOutsideRule(this.output.lineFrom(this.output.lineStart()), current, avoid);
        if (safe !== current) bullet = safe;
      }
    }
    const marked = Boolean(node.attrs.tight === undefined ? this.options.tightLists : node.attrs.tight);
    const isTight = (marked && writesTight(node)) || readsBackTight(node);
    const previousTight = this.inTightList;
    this.inTightList = isTight;
    node.forEach((child, _offset, index) => {
      if (index && isTight) this.flushClose(1);
      const written = firstDelim(index);
      const alternated = alternate ? alternateMarker(written) : written;
      const marker = bullet ? alternated.replace(/^( *)[-*+]/, (_match, indent: string) => `${indent}${bullet}`) : alternated;
      if (index === 0) this.listMarkers.set(node, markerOf(marker));
      this.wrapBlock(delim, marker, node, () => this.render(child, node, index));
    });
    this.inTightList = previousTight;
  }

  /** The list of `list`'s type written just before it, past empty paragraphs, if any. */
  private listWrittenBefore(list: PMNode): PMNode | null {
    const entry = this.path[this.path.length - 1];
    if (entry?.node !== list) return null;
    for (let index = entry.index - 1; index >= 0; index--) {
      const sibling = entry.parent.child(index);
      if (sibling.type === list.type) return sibling;
      if (sibling.type.name !== 'paragraph' || sibling.content.size > 0) return null;
    }
    return null;
  }

  override atBlank(): boolean {
    return this.output.atLineStart();
  }

  override ensureNewLine(): void {
    if (!this.atBlank()) this.output.append('\n');
  }

  override write(content?: string): void {
    this.flushClose();
    if (this.delim && this.atBlank()) this.output.append(this.delim);
    if (content) this.output.append(content);
  }

  override text(text: string, shouldEscape = true): void {
    let content = text;
    if (shouldEscape && /[{}]/.test(text)) {
      const node = this.path.at(-1)?.node;
      const link = node?.isText && node.type.schema.marks.link?.isInSet(node.marks);
      if (link && structuredLinkSource(link)) content = escapeStructuredHtmlBraces(text);
    }
    const lines = content.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? '';
      const escaped = shouldEscape ? this.esc(line, this.atInlineStart) : line;
      this.write();
      // Escape exclamation marks in front of links: prosemirror-markdown's `/(^|[^\\])\!$/`.
      if (!shouldEscape && line[0] === '[') {
        const end = this.output.sliceFrom(Math.max(0, this.output.length - 2));
        if (end.endsWith('!') && (end.length === 1 || end[0] !== '\\')) {
          this.output.truncate(this.output.length - 1);
          this.output.append('\\!');
        }
      }
      this.output.append(shouldEscape && this.atInlineStart && i === 0 ? this.escapeListMarker(escaped, lines.length === 1) : escaped);
      if (i !== lines.length - 1) this.output.append('\n');
    }
  }

  /** A mark may move across a break when trimmed. Check the actual lines
   * after trimming, including whitespace pushed out of emphasis. Read the
   * tail once and rewrite only from the first line that needs an escape. */
  private escapeContinuations(header: number, starts: number[], owner: SerializedLineOwner | null): void {
    const text = this.output.sliceFrom(header);
    const parts: string[] = [];
    let copied = 0;
    for (const offset of starts) {
      const at = offset - header;
      // A delimiter that moved onto this line now protects its first word.
      if (text[at - 1] !== '\n') continue;
      const end = text.indexOf('\n', at);
      const from = at + this.delim.length;
      const line = text.slice(from, end < 0 ? undefined : end);
      const previous = text.slice(text.lastIndexOf('\n', at - 2) + 1, at - 1);
      const escaped = this.escapeContinuation(line, previous);
      if (escaped === line) continue;
      if (parts.length) parts.push(text.slice(copied, from));
      else this.output.truncate(header + from);
      parts.push(escaped);
      copied = end < 0 ? text.length : end;
    }
    if (parts.length) {
      const previous = this.output.owner;
      this.output.owner = owner;
      this.output.append(parts.join('') + text.slice(copied));
      this.output.owner = previous;
    }
  }

  // Only a nonempty list item (numbered from 1 if ordered) can interrupt
  // a paragraph. A setext or table delimiter needs the entire line.
  private escapeContinuation(text: string, previous: string): string {
    if (/^[ \t]*\t/.test(text)) return text.replace(/^[ \t]+/, (indent) => indent.replaceAll('\t', '&#9;').replaceAll(' ', '&#32;'));
    const line = text.replace(/^ {1,3}/, '');
    const indent = text.length - line.length;
    const marker = /^(?:#{1,6}(?=[ \t]|$)|(?:[-+]|0{0,8}1[.)])(?=[ \t]+\S))/.exec(line)?.[0];
    if (marker) {
      const at = indent + (marker.startsWith('#') ? 0 : marker.length - 1);
      return `${text.slice(0, at)}\\${text.slice(at)}`;
    }
    if (!/^[-=:|]/.test(line)) return text;
    const trimmed = line.trimEnd();
    if (/^(?:=+|-+|:{3,}|(?:-[ \t]*){3,})$/.test(trimmed) || tableDelimiterAfterBreak(previous, this.delim.length, trimmed)) {
      return `${text.slice(0, indent)}\\${line}`;
    }
    return text;
  }

  /**
   * `esc` leaves `+`, `1.` and `1)` as they are when a paragraph says nothing else, and
   * `1)` before a space too: each would open a list. A heading and a table's cell hold no
   * list, and a word right after it makes it none.
   */
  private escapeListMarker(text: string, isWhole: boolean): string {
    const marker = /^(\s*)(\+|\d{1,9}[.)])(?=\s|$)/.exec(text);
    if (!marker || this.inTable) return text;
    const entry = this.path.at(-1);
    const { parent } = entry ?? {};
    if (!entry || !parent || !('type' in parent) || parent.type.name !== 'paragraph') return text;
    if (isWhole && marker[0].length === text.length) {
      const next = parent.maybeChild(entry.index + 1);
      if (next && !/^\s/.test(next.text ?? '')) return text;
    }
    const at = marker[0].length - 1;
    return `${text.slice(0, at)}\\${text.slice(at)}`;
  }

  /**
   * Keep the streaming order of prosemirror-markdown 1.13.5. Since 1.14.1
   * renderInline buffers delimiters separately, while our node writers and
   * markString need them in the output as they go.
   */
  override renderInline(parent: PMNode, fromBlockStart = true): void {
    const mixStrike = this.marks.strike !== undefined && canMixStrikeAcrossMarkBoundary(parent, this.scanDelims);
    const mixable = (mark: Mark) => this.marks[mark.type.name]?.mixable || (mixStrike && mark.type.name === 'strike');
    const active: Mark[] = [];
    let trailing = '';
    const paragraph = (parent.type.name === 'paragraph' || parent.isInline) && !this.inTable ? this.path.at(-1) : undefined;
    this.atInlineStart = fromBlockStart;
    for (let index = 0; index <= parent.childCount; index++) {
      let node = parent.maybeChild(index);
      let marks = this.inlineMarks(parent, index);

      // Move whitespace outside emphasis only at the edges of the run.
      let leading = trailing;
      trailing = '';
      if (node?.isText && marks.length) {
        const emphasis = marks.filter((mark) => this.marks[mark.type.name]?.expelEnclosingWhitespace);
        let text = node.text ?? '';
        if (emphasis.some((mark) => !mark.isInSet(active))) {
          const trimmed = text.trimStart();
          leading += text.slice(0, text.length - trimmed.length);
          text = trimmed;
        }
        if (emphasis.length && /\s$/.test(text)) {
          const next = this.inlineMarks(parent, index + 1);
          let closes = emphasis.some((mark) => !mark.isInSet(next));
          if (!closes && parent.maybeChild(index + 1)?.type.name === this.options.hardBreakNodeName) {
            // An outer mark opening or closing at the break can force emphasis
            // to reopen. Compare the same nesting order the writer will use.
            const current = [...marks];
            orderMixableMarks(current, active, mixable);
            const following = [...next];
            orderMixableMarks(following, current, mixable);
            const last = current.findLastIndex((mark) => emphasis.includes(mark));
            closes = current.some((mark, i) => i <= last && !following[i]?.eq(mark));
          }
          if (closes) {
            const trimmed = text.trimEnd();
            trailing = text.slice(trimmed.length);
            text = trimmed;
          }
        }
        if (text !== node.text) {
          node = text ? parent.type.schema.text(text, marks) : null;
          if (!node) marks = active;
        }
      }

      const inner = marks.at(-1);
      const literal = inner && this.marks[inner.type.name]?.escape === false ? inner : null;
      const wanted = literal ? marks.slice(0, -1) : [...marks];
      orderMixableMarks(wanted, active, mixable);
      let keep = 0;
      while (active[keep] && wanted[keep]?.eq(active[keep] as Mark)) keep++;
      while (active.length > keep) this.text(this.markString(active.pop() as Mark, false, parent, index), false);
      if (leading) this.text(leading);
      if (!node) continue;
      for (let i = keep; i < wanted.length; i++) {
        const mark = wanted[i] as Mark;
        active.push(mark);
        this.text(this.markString(mark, true, parent, index), false);
        this.atInlineStart = false;
      }
      if (literal && node.isText) {
        this.text(this.markString(literal, true, parent, index) + node.text + this.markString(literal, false, parent, index + 1), false);
      } else {
        const afterBreak = node.type.name === this.options.hardBreakNodeName && paragraph?.node === parent && parent.maybeChild(index + 1)?.isText;
        if (afterBreak) paragraph.continuations ??= { header: this.output.lineStart(), starts: [] };
        this.render(node, parent, index);
        if (afterBreak && this.atBlank()) paragraph.continuations?.starts.push(this.output.length);
      }
      this.atInlineStart = false;
    }
    this.atInlineStart = false;
  }

  // Whitespace lookahead must use the same marks the break will actually
  // carry. A mark on a later sibling cannot keep this one open.
  private inlineMarks(parent: PMNode, index: number): readonly Mark[] {
    const node = parent.maybeChild(index);
    if (!node || node.type.name !== this.options.hardBreakNodeName) return node?.marks ?? [];
    const next = parent.maybeChild(index + 1);
    return next && (!next.isText || /\S/.test(next.text ?? '')) ? node.marks.filter((mark) => mark.isInSet(next.marks)) : [];
  }

  // tiptap-markdown's MarkdownSerializerState (src/serialize/state.js) from here on.
  override render(node: PMNode, parent: PMNode, index: number): void {
    const container = this.path.at(-1);
    if (index === 0 && container?.node === parent && (node.type.name === 'listItem' || node.type.name === 'taskItem')) {
      container.listTight = this.inTightList;
    }
    const previous = this.closed;
    if (this.inTightList && parent.type?.name === 'listItem' && previous && authoredFenceBoundary(previous, node)) this.flushClose(1);
    const previousOwner = this.output.owner;
    let position = -1;
    if (this.output.tracksLines && node.isBlock) {
      let offsets = this.offsets.get(parent);
      if (!offsets) {
        offsets = [];
        parent.forEach((_node, offset) => {
          offsets?.push(offset);
        });
        this.offsets.set(parent, offsets);
      }
      position = (this.path.findLast((entry) => entry.node === parent)?.position ?? -1) + 1 + (offsets[index] ?? 0);
      this.output.owner = { node, position, depth: this.path.length, edge: node.isTextblock || node.isAtom ? 'body' : 'start' };
      // renderList writes an item's marker before rendering the item. Even an
      // empty item's line must belong to that item rather than the whole list.
      if (node.type.name === 'listItem' || node.type.name === 'taskItem') this.output.claimLastPiece();
    }
    const entry: LinearMarkdownSerializerState['path'][number] = { node, parent, index, position };
    const owner = this.output.owner;
    this.path.push(entry);
    try {
      if (!writeStructuredHtmlBlock(this, node, this.writtenHeadings)) super.render(node, parent, index);
    } finally {
      this.path.pop();
      this.output.owner =
        node.isBlock && previousOwner && !previousOwner.node.isTextblock && !previousOwner.node.isAtom
          ? { ...previousOwner, edge: 'end' }
          : previousOwner;
    }
    const top = this.inlines[this.inlines.length - 1];
    // A run that starts at position 0 is never trimmed there either.
    if (top?.start && top.end) {
      let start = top.start;
      const window = Math.max(0, start - 2);
      const text = this.output.sliceFrom(window);
      while (/\s/.test(text.charAt(start - window))) start += 1;
      const trimmed = trimInline(this.scanDelims, text, top.delimiter, start - window, top.end - window);
      if (trimmed !== text) {
        // Trimming cannot change the prefix before `start`. Keep its owners,
        // especially when the two-character window crosses a block separator.
        const kept = this.output.tracksLines ? start - window : 0;
        this.output.truncate(window + kept);
        this.output.append(trimmed.slice(kept));
      }
      this.inlines.pop();
    }
    if (entry.continuations) this.escapeContinuations(entry.continuations.header, entry.continuations.starts, owner);
    if (this.output.tracksLines && node.isBlock) {
      const container = this.path.findLast((entry) => entry.node === parent);
      if (container) {
        container.lastChildEnd = this.output.length;
        container.lastChildIndex = index;
      }
    }
    if (this.path.length === 0) this.blockEnds.push(this.output.length);
  }

  override markString(mark: Mark, open: boolean, parent: PMNode, index: number): string {
    if (mark.type.name === 'link') {
      const source = structuredLinkSource(mark);
      if (source) {
        if (source.inner !== undefined) {
          if (open) {
            this.write();
            this.structuredLinkBody = { from: index, start: this.output.length + source.open.length };
          } else {
            const body = this.structuredLinkBody;
            this.structuredLinkBody = undefined;
            if (body && unchangedStructuredLinkBody(source.inner, parent, mark, body.from, index)) {
              this.output.truncate(body.start);
              this.output.append(source.inner);
            }
          }
        }
        return open ? source.open : source.close;
      }
    }
    const info = this.marks[mark.type.name];
    if (info?.expelEnclosingWhitespace) {
      if (open) {
        // Inside a quote, the pending separator contains `>`, which the mark's
        // whitespace trim does not skip. Flush it before measuring the run (#604).
        if (parent.type.name === 'paragraph' && (this.closed || this.atBlank()) && this.delim.includes('>')) this.write();
        this.inlines.push({ start: this.output.length, delimiter: String(info.open) });
      } else {
        const top = this.inlines.pop();
        this.inlines.push({ ...(top as InlineState), end: this.output.length });
      }
    }
    return super.markString(mark, open, parent, index);
  }
}

// `out` is prosemirror-markdown's whole output. Reading it joins the pieces once;
// the base constructor assigns it before this class's fields exist.
Object.defineProperty(LinearMarkdownSerializerState.prototype, 'out', {
  configurable: true,
  get(this: LinearMarkdownSerializerState): string {
    return this.output.toString();
  },
  set(this: LinearMarkdownSerializerState, value: string) {
    this.output ??= new MarkdownOutput();
    this.output.reset(value);
  },
});

type MarkdownSerializerLike = {
  nodes: NodeWriters;
  marks: MarkWriters;
  serialize(content: PMNode | Fragment): string;
};

type MarkdownStorageLike = {
  serializer: MarkdownSerializerLike;
  getMarkdown(): string;
  /** The line endings of the Markdown the document was last set from (line-endings.ts). */
  lineEndings: SourceLineEndings | null;
  serializePositioned(content: PMNode): SerializedPage;
  serializeBlocks(doc: PMNode): SerializedBlocks;
};

/** A page's Markdown (LF) and where the text of each top-level block ends in it. */
export interface SerializedBlocks {
  readonly markdown: string;
  readonly ends: readonly number[];
}

type SetContent = (content: unknown, ...rest: unknown[]) => (props: { editor: Editor }) => boolean;
interface LineEndingReset {
  source: SourceLineEndings | null;
  /** The document immediately after setContent, before later chained edits. */
  steps: number;
}

const markdownStorage = (editor: Editor) => (editor.storage as unknown as { markdown: MarkdownStorageLike }).markdown;
const lineEndingsKey = new PluginKey<PositionedLineEndings | null>('markdownLineEndings');
const restoredBookmarks = new WeakMap<Selection, PositionedLineEndings>();
const selectionBookmarks = new WeakMap<Selection, { state: PositionedLineEndings | null }>();

/** History already maps its selection bookmarks through intervening steps and
 * their inverses. Carry ending ownership alongside that public bookmark protocol,
 * without adding history events or changing the selection's type, JSON or ranges. */
class LineEndingBookmark implements SelectionBookmark {
  constructor(
    private readonly bookmark: SelectionBookmark,
    private readonly endings: PositionedLineEndings,
  ) {}

  map(mapping: Mappable): SelectionBookmark {
    return new LineEndingBookmark(this.bookmark.map(mapping), mapLineEndings(this.endings, mapping));
  }

  resolve(doc: PMNode): Selection {
    const selection = this.bookmark.resolve(doc);
    restoredBookmarks.set(selection, this.endings);
    return selection;
  }
}

function keepEndingBookmark(selection: Selection, state: PositionedLineEndings | null): void {
  const existing = selectionBookmarks.get(selection);
  if (existing) {
    existing.state = state;
    return;
  }
  if (!state) return;
  const context: { state: PositionedLineEndings | null } = { state };
  const getBookmark = selection.getBookmark.bind(selection);
  selection.getBookmark = () => {
    const bookmark = getBookmark();
    return context.state ? new LineEndingBookmark(bookmark, context.state) : bookmark;
  };
  selectionBookmarks.set(selection, context);
}

// keyboardShortcut() replays mapped steps, without transaction metadata. Keep
// the source on the replacement too. Inversion/merging and JSON serialization
// remain ordinary ReplaceSteps, so undo/redo keep the latest setContent source.
class LineEndingsReplaceStep extends ReplaceStep {
  readonly lineEndings: SourceLineEndings | null;

  constructor(step: ReplaceStep, lineEndings: SourceLineEndings | null) {
    super(step.from, step.to, step.slice);
    this.lineEndings = lineEndings;
  }

  override map(mapping: Mappable): ReplaceStep | null {
    const mapped = super.map(mapping);
    return mapped && new LineEndingsReplaceStep(mapped, this.lineEndings);
  }
}

/** Recover the last applied replacement, including steps replayed after a
 * transaction's own setContent. Its boundary is where position mapping begins. */
function lineEndingReset(transaction: Transaction): LineEndingReset | undefined {
  const reset = transaction.getMeta(lineEndingsKey) as LineEndingReset | undefined;
  for (let index = transaction.steps.length - 1; index >= (reset?.steps ?? 0); index--) {
    const step = transaction.steps[index];
    if (step instanceof LineEndingsReplaceStep) return { source: step.lineEndings, steps: index + 1 };
  }
  return reset;
}

/** tiptap-markdown, saving with `LinearMarkdownSerializerState`. Its serializer
 *  builds its own state class; this one is the same with the output kept as pieces.
 *  A page is read with LF line endings and saved with its own (line-endings.ts). */
export const LinearMarkdown = Markdown.extend({
  addGlobalAttributes() {
    return [
      ...(this.parent?.() ?? []),
      {
        types: [...new Set(Object.values(STRUCTURED_BLOCK_NODES)), 'link'],
        attributes: {
          sourceStructuredHtml: {
            default: undefined,
            keepOnSplit: false,
            rendered: false,
            parseHTML: readStructuredSource,
          },
        },
      },
    ];
  },
  addCommands() {
    const commands = (this.parent?.() ?? {}) as { setContent?: SetContent };
    const setContent = commands.setContent as SetContent;
    return {
      ...commands,
      // Markdown set as the document (a page load, a re-seed) is read with LF, and
      // its endings are kept for the save. Anything else set has no source to keep.
      // Keep the new source on the transaction: a chain can have `dispatch`
      // without ever being run, so assembling it must not change the page.
      setContent:
        (content: unknown, ...rest: unknown[]) =>
        (props: { editor: Editor; dispatch?: unknown; tr: Transaction }) => {
          const markdown = typeof content === 'string';
          const start = props.tr.steps.length;
          const result = setContent(markdown ? normalizeLineEndings(content) : content, ...rest)(props);
          if (result && props.dispatch) {
            const endings = markdown ? readLineEndings(content) : null;
            props.tr.setMeta(lineEndingsKey, { source: endings, steps: props.tr.steps.length } satisfies LineEndingReset);
            for (let index = start; index < props.tr.steps.length; index++) {
              const step = props.tr.steps[index];
              if (step instanceof ReplaceStep) props.tr.steps[index] = new LineEndingsReplaceStep(step, endings);
            }
          }
          return result;
        },
    } as never;
  },
  addProseMirrorPlugins() {
    return [
      ...(this.parent?.() ?? []),
      new Plugin<PositionedLineEndings | null>({
        key: lineEndingsKey,
        state: {
          init: (_config, state) => {
            const storage = markdownStorage(this.editor);
            const endings = storage.lineEndings
              ? createPositionedLineEndings(storage.lineEndings, () => storage.serializePositioned(state.doc))
              : null;
            keepEndingBookmark(state.selection, endings);
            return endings;
          },
          apply: (transaction, previous) => {
            const reset = lineEndingReset(transaction);
            if (reset) {
              if (!reset.source) return null;
              const loaded = transaction.docs[reset.steps] ?? transaction.doc;
              const endings = createPositionedLineEndings(reset.source, () => markdownStorage(this.editor).serializePositioned(loaded));
              return reset.steps < transaction.steps.length ? mapLineEndings(endings, transaction.mapping.slice(reset.steps)) : endings;
            }
            if (!previous) return null;
            const restored = isHistoryTransaction(transaction) ? restoredBookmarks.get(transaction.selection) : undefined;
            // A page load establishes a new source. Undo across setContent keeps
            // #761's latest-source behavior instead of reviving another page.
            if (restored && restored.source === previous.source) return restored;
            const wrapperChange = transaction.steps.some((step, index) => {
              if (step instanceof ReplaceAroundStep) return true;
              if (!(step instanceof ReplaceStep) || step.slice.content.childCount !== 1) return false;
              const replacement = step.slice.content.firstChild;
              const original = transaction.docs[index]?.nodeAt(step.from);
              return !!replacement?.isLeaf && !replacement.isText && !!original?.isLeaf && step.to - step.from === original.nodeSize;
            });
            if (transaction.docChanged && wrapperChange) {
              // setNodeMarkup replaces wrapper tokens even when nothing changed.
              // Keep true no-ops intact; otherwise prefer main's text matching
              // over guessing which wrapper-owned lines survived.
              if (transaction.doc.eq(transaction.before)) return previous;
              return { ...previous, anchors: [], pristine: false, textFallback: true };
            }
            return transaction.docChanged ? mapLineEndings(previous, transaction.mapping) : previous;
          },
        },
        appendTransaction: (transactions, _oldState, newState) => {
          // Runs only for applied transactions, before update listeners save,
          // including silent setContent and replacements with an equal document.
          for (const transaction of transactions) {
            const reset = lineEndingReset(transaction);
            if (reset) markdownStorage(this.editor).lineEndings = reset.source;
          }
          // Install after history has captured the OLD selection's bookmark.
          // Some transactions reuse that same selection object in the new state.
          keepEndingBookmark(newState.selection, lineEndingsKey.getState(newState) ?? null);
          return null;
        },
      }),
    ];
  },
  onBeforeCreate(event) {
    // The editor's first content, when it is Markdown, is read the same way.
    const { content } = this.editor.options;
    const lineEndings = typeof content === 'string' ? readLineEndings(content) : null;
    if (typeof content === 'string') this.editor.options.content = normalizeLineEndings(content);
    this.parent?.(event);
    const storage = markdownStorage(this.editor);
    storage.lineEndings = lineEndings;
    const { serializer } = storage;
    const scanDelims = scanDelimsOf(this.editor);
    const newState = () => new LinearMarkdownSerializerState(serializer.nodes, serializer.marks, { hardBreakNodeName: 'hardBreak' }, scanDelims);
    const serialize = (content: PMNode | Fragment, positions: boolean): SerializedPage => {
      const state = newState();
      if (positions) state.output.trackLines();
      state.renderContent(content as PMNode);
      return { markdown: state.output.toString(), lines: positions ? positionedLines(state.output.ownedPieces()) : [] };
    };
    serializer.serialize = (content) => serialize(content, false).markdown;
    storage.serializePositioned = (content) => serialize(content, true);
    storage.serializeBlocks = (doc) => {
      const state = newState();
      state.renderContent(doc);
      return { markdown: state.output.toString(), ends: state.blockEnds };
    };
    // Only the whole page is saved with the source's endings; a copied slice keeps LF.
    storage.getMarkdown = () => {
      const endings = lineEndingsKey.getState(this.editor.state);
      return endings
        ? restorePositionedLineEndings(
            endings,
            endings.anchors.length
              ? storage.serializePositioned(this.editor.state.doc)
              : { markdown: serializer.serialize(this.editor.state.doc), lines: [] },
          )
        : serializer.serialize(this.editor.state.doc);
    };
  },
});
