/**
 * The reader's Markdown source normalization: what `RichMarkdown` feeds to
 * CommonMark before rendering. Shared so the pre-publish link checks read a
 * page exactly as the reader does (apps/app/src/components/site/mdx-config.ts
 * re-exports it for the reader). Pure string work; no parsers.
 */
import { type DocumentationComponentContract, documentationComponentContractEntries } from './documentation-component-contract';
import { scanDocusaurus } from './docusaurus';
import {
  fencedMarkdownLines,
  type MarkdownLineKind,
  markdownBudgetLines,
  markdownFenceLines,
  markdownIndent,
  markdownLineKinds,
  removeMarkdownIndent,
} from './markdown-code';
import { inlineCodeSpans, matchOneLineElement, removeMdxCommentsOutsideCode, replaceSelfClosingTags } from './markup-scan';
import { rewriteReaderEmbeds, scanAuthoredEmbeds } from './reader-embeds';

const CONTRACT = documentationComponentContractEntries();
/** Block-level component tags whose inner content should be parsed as Markdown. */
export const MDX_BLOCK_TAGS: readonly string[] = CONTRACT.flatMap(([tag, component]) => (component.markdownBody ? [tag] : []));
const BLOCK_TAGS = MDX_BLOCK_TAGS.join('|');
// One piece of a tag's attribute text: a character that isn't `>` or a quote,
// or a whole quoted value on one line, so `title="a > b"` doesn't end the tag
// early. A quote that isn't closed on its line (an apostrophe inside
// title={`it's`}) is an ordinary character, so it can't run on.
const LONE_QUOTE = `"(?![^"\\n]*")|'(?![^'\\n]*')`;
const ATTRIBUTE_PART = `(?:[^>"']|"[^"\\n]*"|'[^'\\n]*'|${LONE_QUOTE})`;
// Attribute text that doesn't end in `/`, so `<Tag … />` isn't read as an opener.
const OPENING_ATTRIBUTES = `(?:${ATTRIBUTE_PART}*(?:[^/>"']|"[^"\\n]*"|'[^'\\n]*'|${LONE_QUOTE}))?`;

/**
 * Rewrites authored component tags into what the HTML parser must see:
 *  1. Self-closing components are expanded into an explicit pair, because HTML
 *     parsers do not honor XML self-closing syntax on unknown elements (sibling
 *     File/RelatedCard nodes would otherwise nest).
 *  2. Tags whose lowercase name is a real HTML element are renamed
 *     (`<Frame>` → `<mdxframe>`; the HTML5 parser drops `<frame>` outside a
 *     frameset). The leading "<" is kept (capture group 1 is only the optional
 *     closing slash) so the tag stays well-formed.
 * Expansion runs first so it matches authored names even for a component that
 * is both self-closing and renamed.
 */
export const readerTagRewriter = (contract: ReadonlyArray<readonly [string, DocumentationComponentContract]>): ((text: string) => string) => {
  const selfClosing = contract.flatMap(([tag, component]) => (component.selfClosing ? [tag] : []));
  const renames = contract.flatMap(([tag, component]) =>
    component.readerTag ? [{ pattern: new RegExp(`<(\\/?)${tag}\\b`, 'gi'), replacement: `<$1${component.readerTag}` }] : [],
  );
  return (text) => {
    // `<Tag …/>` with attribute parts as in ATTRIBUTE_PART, read in linear time.
    const expanded =
      selfClosing.length > 0 ? replaceSelfClosingTags(text, selfClosing, (name, attributes) => `<${name}${attributes}></${name}>`) : text;
    return renames.reduce((renamed, { pattern, replacement }) => renamed.replace(pattern, replacement), expanded);
  };
};
const rewriteReaderTags = readerTagRewriter(CONTRACT);
// Matches an opening block tag on its own line — with or without attributes —
// but not a self-closing tag (`<Frame />`).
const OPEN_TAG = new RegExp(`^\\s*<(?:${BLOCK_TAGS})\\b${OPENING_ATTRIBUTES}>\\s*$`, 'i');
const CLOSE_TAG = new RegExp(`^\\s*</(?:${BLOCK_TAGS})>\\s*$`, 'i');
const COMPONENT_LINE = new RegExp(`^\\s*</?(?:${BLOCK_TAGS})\\b${ATTRIBUTE_PART}*>\\s*$`, 'i');
// A block component opened and closed on one line: `<Callout type="tip">Text</Callout>`.
// matchOneLineElement reads it as `^(\s*)<(BLOCK_TAGS)\b(OPENING_ATTRIBUTES)>(.*\S.*)</\2>\s*$`
// (case-insensitive) would, in linear time.
const oneLineBlock = (line: string) => matchOneLineElement(line, MDX_BLOCK_TAGS);
// The start of a block opener whose attributes go on to later lines.
const OPENER_START = new RegExp(`^\\s*<(?:${BLOCK_TAGS})(?:\\s|$)`, 'i');
const MAX_OPENER_LINES = 32;

/** Join an opening block tag written over several lines (`<Card\n  title="x"\n>`)
 *  onto one line, so the steps below see it as a tag. Line by line, its lone
 *  `>` would otherwise start a blockquote and the tag would render as text. Only
 *  a run of non-blank prose lines that forms a whole opener is joined. `from`, when
 *  given, gets the input line each output line starts at. */
const joinMultilineOpeners = (lines: readonly string[], fenced: readonly boolean[], from?: number[]): { lines: string[]; fenced: boolean[] } => {
  const out: string[] = [];
  const outFenced: boolean[] = [];
  const openerEnd = (i: number): number => {
    const line = lines[i] ?? '';
    if (fenced[i] || !OPENER_START.test(line) || OPEN_TAG.test(line) || oneLineBlock(line)) return -1;
    let joined = line.trimEnd();
    for (let j = i + 1; j < lines.length && j - i < MAX_OPENER_LINES && !fenced[j] && (lines[j] ?? '').trim() !== ''; j++) {
      joined += ` ${(lines[j] ?? '').trim()}`;
      if (OPEN_TAG.test(joined)) return j;
    }
    return -1;
  };
  for (let i = 0; i < lines.length; i++) {
    const end = openerEnd(i);
    from?.push(i);
    if (end < 0) {
      out.push(lines[i] ?? '');
      outFenced.push(Boolean(fenced[i]));
      continue;
    }
    out.push([(lines[i] ?? '').trimEnd(), ...lines.slice(i + 1, end + 1).map((part) => part.trim())].join(' '));
    outFenced.push(false);
    i = end;
  }
  return { lines: out, fenced: outFenced };
};

/** MDX comments are authoring notes: MDX drops them, so the reader must not show
 *  them (or any link inside them). Fenced code and inline code keep them as written;
 *  an indented line is not code in MDX, so a comment there is dropped too. A comment
 *  may span lines; an unclosed `{/*` is left as text. An inline code span or a
 *  comment, whichever starts first, is read as a whole, so a comment containing
 *  backticks is still one comment and a comment shown inside inline code stays
 *  an example (removeMdxCommentsOutsideCode). Lines are pushed one at a time, so a
 *  page of any length fits on the stack. */
const stripMdxComments = (lines: readonly string[], fenced: readonly boolean[]): string[] => {
  const out: string[] = [];
  let start = 0;
  for (let index = 1; index <= lines.length; index += 1) {
    if (index < lines.length && Boolean(fenced[index]) === Boolean(fenced[start])) continue;
    const run = lines.slice(start, index);
    for (const line of fenced[start] ? run : removeMdxCommentsOutsideCode(run.join('\n')).split('\n')) out.push(line);
    start = index;
  }
  return out;
};

/** Where `stripMdxComments` puts each authored line, read over the same runs: `at` is the
 *  stripped line its start lands on, and `commented` whether a removed comment covers any of it. */
const strippedLineOrigins = (lines: readonly string[], fenced: readonly boolean[]): { at: number[]; commented: boolean[] } => {
  const at: number[] = [];
  const commented: boolean[] = [];
  let length = 0;
  let start = 0;
  for (let index = 1; index <= lines.length; index += 1) {
    if (index < lines.length && Boolean(fenced[index]) === Boolean(fenced[start])) continue;
    const run = lines.slice(start, index);
    const code = fenced[start];
    start = index;
    if (code) {
      for (const _ of run) {
        at.push(length);
        commented.push(false);
        length += 1;
      }
      continue;
    }
    const comments: Array<[number, number]> = [];
    removeMdxCommentsOutsideCode(run.join('\n'), comments);
    // A comment starts at `{` and ends after `}`, never on a line break. Each line lands on
    // its own output line, less the line breaks that comments removed before it.
    let removedBreaks = 0;
    let comment = 0;
    let offset = 0;
    // The first comment that ends after `position`, if it covers that position.
    const covers = (position: number): boolean => {
      while (comment < comments.length && (comments[comment] as [number, number])[1] <= position) comment += 1;
      return comment < comments.length && (comments[comment] as [number, number])[0] <= position;
    };
    for (const [line, content] of run.entries()) {
      const end = offset + content.length;
      at.push(length + line - removedBreaks);
      // A comment that covers the line's first character, or starts later on the line.
      commented.push(covers(offset) || (comment < comments.length && (comments[comment] as [number, number])[0] < end));
      if (line < run.length - 1 && covers(end)) removedBreaks += 1;
      offset = end + 1;
    }
    length += run.length - removedBreaks;
  }
  return { at, commented };
};

export type ComponentPattern = 'nested' | 'single' | 'multiple' | 'fence' | 'quote' | 'list';
const quotePrefix = /^(?:[ \t]*>)+ ?/;

const listMarker = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]/;

interface ComponentBody {
  hasList?: boolean;
  parent?: ComponentBody;
  closed?: boolean;
  literal?: boolean;
  restored?: number;
  removed?: number;
  prefix?: string;
  start: number;
  name: string;
  quote: string;
  container: string;
  rows: number[];
  margin: number;
  fence: boolean;
  opening: number;
}

/** Remove a balanced component's layout before parsing Markdown. A child
 * belongs to exactly one body. Only direct children set its margin, never
 * the text inside another component, an MDX comment or a code sample. */
export function componentMarkdown(source: string, visit?: (line: number, indent: string, pattern: ComponentPattern) => void): string {
  if (!source.includes('</') || !source.includes('\n')) return source;
  const lines = source.split('\n');
  const { kinds, closers } = markdownFenceLines(lines);
  const fenced = kinds.map((kind) => kind === 'code');
  const comments = /\{\s*\/\*/.test(source) ? strippedLineOrigins(lines, fenced).commented : [];
  const parts = lines.map((line) =>
    line.replace(quotePrefix, (markers) => {
      // A final > with no following text may end a multiline opener.
      if (markers === line) return '>';
      return '';
    }),
  );
  const starts: number[] = [];
  const joined = joinMultilineOpeners(parts, fenced, starts);
  const stack: ComponentBody[] = [];
  const bodies: ComponentBody[] = [];
  let containers: ReturnType<typeof markdownBudgetLines> | undefined;
  // Measure continuations in columns, after the enclosing quote. Expand
  // leading tabs for the scanner only, never inside the authored output.
  const continuation = (row: number) => {
    containers ??= markdownBudgetLines(
      parts.map((part) => (part === '>' ? '' : /^[ \t]*\t/.test(part) ? ' '.repeat(markdownIndent(part)) + part.trimStart() : part)),
    );
    return containers.facts[row]?.content ?? 0;
  };
  const joinedRows = new Set<number>();
  const startsFence = (row: number) => fenced[row] && (!fenced[row - 1] || closers.has(row - 1));
  let changed = false;
  for (const [n, part] of joined.lines.entries()) {
    const i = starts[n] as number;
    const line = lines[i] as string;
    const body = stack.at(-1);
    const code = fenced[i];
    const tag = !code && !comments[i];
    if (tag && CLOSE_TAG.test(part)) {
      if (!body || part.trim().toLowerCase() !== `</${body.name}>`) continue;
      stack.pop();
      const outer = stack.at(-1);
      outer?.rows.push(i);
      body.closed = true;
      continue;
    }
    const column = markdownIndent(body ? line.slice(body.quote.length) : part);
    if (body) {
      body.rows.push(i);
      if (tag && listMarker.test(part)) body.hasList = true;
      if (!comments[i] && part.trim() && line.trim() !== body.quote.trim() && (!code || startsFence(i))) {
        body.margin = Math.min(body.margin, column);
        if (code) body.fence = true;
      }
    }
    if (tag && OPEN_TAG.test(part)) {
      const name = part.trimStart().slice(1).split(/[\s>]/, 1)[0] ?? '';
      const quote = quotePrefix.exec(line)?.[0] ?? '';
      // Only a list's continuation prefix belongs to the outer container.
      // A four-column top-level sample remains ordinary indented code.
      let container = body?.container ?? '';
      if (column && (!body || body.hasList)) {
        const columns = continuation(i);
        if (columns > container.length) container = ' '.repeat(columns);
        if (!body && column >= markdownIndent(container) + 4) continue;
      }
      const start = i - joinedRows.size;
      const end = starts[n + 1] ?? lines.length;
      if (quote && end > i + 1) {
        // Quote markers inside a quoted attribute belong to that value.
        // Join only line breaks between attributes, never inside a value.
        if (
          !parts[end]?.trim() ||
          lines[end]?.trim() === quote.trim() ||
          parts[end]?.trimStart().startsWith('<iframe') ||
          lines
            .slice(i, end)
            .some((row) => row.trim() === quote.trim() || /[\x22'\x60]/.test(row.replace(/\x22[^\x22]*\x22|'[^']*'|\x60[^\x60]*\x60/g, '')))
        )
          continue;
        lines[i] = quote + part;
        for (let j = i + 1; j < end; j++) joinedRows.add(j);
        changed = true;
      }
      const opened: ComponentBody = {
        parent: body,
        start,
        name: name.toLowerCase(),
        quote,
        container,
        rows: [],
        margin: Number.POSITIVE_INFINITY,
        opening: column,
        fence: false,
      };
      stack.push(opened);
      bodies.push(opened);
    }
  }
  // A later sibling may establish a smaller base. Resolve parents first so
  // tags in a four-column example stay literal, including their children.
  for (const body of bodies) {
    const outer = body.parent;
    body.literal = !!outer && (outer.literal || body.opening >= Math.max(outer.margin, markdownIndent(body.container)) + 4);
    if (!body.closed || body.literal) continue;
    const { margin, rows, quote, container, start } = body;
    if (quote) visit?.(start, '', 'quote');
    else if (container) visit?.(start, '', 'list');
    if (!Number.isFinite(margin)) continue;
    // The outer component has already moved the item and its opening
    // tag. Move its contents by the same amount, preserving the item's
    // own continuation prefix even when a nested component is shallow.
    const width = markdownIndent(container);
    const inherited = outer?.removed ?? 0;
    const prefix = outer && container === outer.container ? (outer.prefix ?? container) : removeMarkdownIndent(container, inherited);
    body.prefix = prefix;
    const marker = quote && !outer?.quote ? removeMarkdownIndent(quote, inherited) : quote;
    // Continuation lines (for example, a Frame's iframe attributes) do
    // not start indented code. Leave shallow bodies alone unless a block
    // reaches four columns, or the opening fence itself needs moving.
    const deepBlock =
      margin >= 4 ||
      rows.some((row, index) => {
        if (fenced[row] && !startsFence(row)) return false;
        if (index && body.name === 'frame' && !startsFence(row) && (lines[row - 1] ?? '').slice(quote.length).trim()) return false;
        const line = lines[row] ?? '';
        if (markdownIndent(line.slice(quote.length)) < 4) return false;
        return startsFence(row) || !!quote || !continuation(row) || OPEN_TAG.test(line) || Boolean(oneLineBlock(line));
      });
    if (
      (!(inherited && (container || marker !== quote)) && (margin <= width || !deepBlock)) ||
      rows.every((row) => !lines[row]?.trim() || (/\/>\s*$/.test(lines[row] ?? '') && COMPONENT_LINE.test(lines[row] ?? '')))
    )
      continue;
    // Keep the containing tags' margin too when writing back an indented
    // sample. Its delimiter is relative to those tags.
    if (outer && body.fence && outer.margin === body.opening && outer.margin > outer.opening && outer.margin < 4) {
      visit?.(outer.start, ' '.repeat(outer.margin - outer.opening), 'fence');
      outer.restored = outer.margin;
    }
    body.restored = margin;
    const base = deepBlock ? Math.max(width, margin) : width;
    body.removed = base - markdownIndent(prefix);
    let fenceMargin = 0;
    let containedFence = false;
    let footnote = false;
    for (const row of rows) {
      const raw = lines[row] ?? '';
      if (!raw.startsWith(quote)) continue;
      const content = raw.slice(quote.length);
      let columns = base;
      if (!fenced[row] && content.trim() && markdownIndent(content) < margin + 4) footnote = /^[ \t]*\[\^[^\]]+\]:/.test(content);
      if (fenced[row] && startsFence(row)) {
        containedFence = continuation(row) > width || footnote;
      }
      if (fenced[row] && !containedFence) {
        if (startsFence(row)) {
          // A sample may start further left than its opening marker.
          // Strip only the indent common to all its nonblank lines.
          // A fence can sit deeper than the surrounding paragraph. Leaving
          // four spaces on the marker would turn it into literal code.
          columns = markdownIndent(content);
          fenceMargin = columns;
          for (let j = row + 1; fenced[j] && !closers.has(j); j++) {
            const inner = (lines[j] ?? '').slice(quote.length);
            if (inner.trim()) fenceMargin = Math.min(fenceMargin, markdownIndent(inner));
          }
        } else columns = closers.has(row) ? markdownIndent(content) : fenceMargin;
      }
      if (!content || markdownIndent(content) < width) continue;
      const next = marker + prefix + removeMarkdownIndent(content, columns);
      if (next !== raw) {
        lines[row] = next;
        changed = true;
      }
    }
    visit?.(
      start,
      container ? '' : ' '.repeat(Math.max(0, margin - (outer?.restored ?? width))),
      body.fence ? 'fence' : outer ? 'nested' : rows.length === 1 ? 'single' : 'multiple',
    );
  }
  return changed ? lines.filter((_, i) => !joinedRows.has(i)).join('\n') : source;
}

// A one-line block component would otherwise sit inside a Markdown paragraph,
// rendering a <div> inside a <p> (invalid HTML that breaks hydration). Give it
// block form so its text is parsed as Markdown inside the component.
// Nested one-liners (`<CardGroup><Card>x</Card></CardGroup>`) expand level by level.
const expandOneLineBlock = (line: string): string[] => {
  const match = oneLineBlock(line);
  if (!match) return [line];
  const { indent, name: tag, attributes, body } = match;
  // Siblings of the same tag on one line (`<Card>a</Card><Card>b</Card>`) would be
  // mis-split by the greedy match; leave those lines as authored.
  if (body.toLowerCase().includes(`</${tag.toLowerCase()}>`)) return [line];
  return [`${indent}<${tag}${attributes}>`, '', ...expandOneLineBlock(body.trim()), '', `${indent}</${tag}>`];
};

/** How the published reader reads each authored line, for a projection that must agree
 *  with it (#591's Markdown export). After the reader strips MDX comments: each line's
 *  kind, and the lines that close a fence with a matching delimiter (`markdownFenceLines`).
 *  `commented` marks lines a stripped comment covers, which the reader never shows.
 *  `code` marks lines the reader finally renders as code, after it also joins multiline
 *  openers and expands one-line blocks. */
export interface ReaderLineView {
  kinds: MarkdownLineKind[];
  closers: ReadonlySet<number>;
  commented: boolean[];
  code: boolean[];
}

export const readerLineView = (authoredSource: readonly string[]): ReaderLineView => {
  // The reader's own steps before tag spacing (see normalizeMdxBlocks), with the stripped line
  // each resulting line comes from.
  const stripped = stripMdxComments(authoredSource, fencedMarkdownLines(authoredSource));
  const from: number[] = [];
  const { lines: authored, fenced: authoredFences } = joinMultilineOpeners(stripped, fencedMarkdownLines(stripped), from);
  const lines: string[] = [];
  const origins: number[] = [];
  for (const [index, line] of authored.entries())
    for (const piece of authoredFences[index] ? [line] : expandOneLineBlock(line)) {
      lines.push(piece);
      origins.push(from[index] as number);
    }
  const { at, commented } = strippedLineOrigins(authoredSource, fencedMarkdownLines(authoredSource));
  const scan = markdownFenceLines(stripped);
  const strippedCode = stripped.map(() => false);
  for (const [index, code] of fencedMarkdownLines(lines).entries()) if (code) strippedCode[origins[index] as number] = true;
  // A line no comment touches is a whole stripped line of its own.
  const closers = new Set<number>();
  for (const [line, start] of at.entries()) if (!commented[line] && scan.closers.has(start)) closers.add(line);
  return {
    kinds: at.map((start) => scan.kinds[start] as MarkdownLineKind),
    closers,
    commented,
    code: at.map((start) => Boolean(strippedCode[start])),
  };
};

// Both tag passes must agree on fenced and inline code. A tag can span lines.
function mapProse(lines: string[], fenced: boolean[], rewrite: (text: string) => string, code: (text: string) => string = (text) => text): string {
  const prose = (text: string) => {
    let output = '';
    let cursor = 0;
    for (const [start, end] of inlineCodeSpans(text)) {
      output += rewrite(text.slice(cursor, start)) + code(text.slice(start, end));
      cursor = end;
    }
    return output + rewrite(text.slice(cursor));
  };
  const segments: string[] = [];
  let start = 0;
  for (let index = 1; index <= lines.length; index += 1) {
    if (index === lines.length || fenced[index] !== fenced[start]) {
      const text = lines.slice(start, index).join('\n');
      segments.push(fenced[start] ? code(text) : prose(text));
      start = index;
    }
  }
  return segments.join('\n');
}

// Keep the scan aligned with the source. A complete iframe consumes its body
// within a Markdown block. An iframe with no closer leaves the rest as text.
function maskComponentLiterals(source: string): string {
  let text = source;
  if (/<iframe\b/i.test(text)) {
    let cursor = 0;
    let masked = '';
    for (const embed of scanAuthoredEmbeds(source)) {
      if (embed.kind !== 'iframe') continue;
      const end = embed.closed ? embed.end : source.length;
      masked += source.slice(cursor, embed.start) + ' '.repeat(end - embed.start);
      cursor = end;
      if (!embed.closed) break;
    }
    text = masked + source.slice(cursor);
  }
  // A simple destination ends at ')'. For a title, definition or incomplete
  // link, also protect a possible title on the following line.
  return text
    .replace(/\]\([^()'"\\\n]*\)|\][(:][ \t]*(?:\r?\n)?[^\n]*(?:\n[ \t]*["'(][^\n]*)?/g, (link) => link.replaceAll('<', ' '))
    .replace(/(?<![\\$])(?:\$\$(?!\$)(?:[^$]|\$(?!\$))*\$\$|\$(?!\$)(?:[^$\\\n]|\\.)*\$)/g, (math) => math.replaceAll('<', ' '));
}

// Only an opener that we can distinguish from a literal example is eligible.
// Mask code and MDX comments without changing any source offsets.
function maskComponentExamples(lines: string[]): string {
  // A fence within a raw HTML block is ambiguous. Leave the remainder of
  // that block alone, as well as potentially indented code in containers.
  let example = false;
  let altDepth = 0;
  // Ignore CR for fence recognition while keeping offsets in the authored text.
  const kinds = markdownLineKinds(lines.map((line) => line.replace(/\r$/, '')));
  let mathFence = 0;
  const protectedLines = kinds.map((kind, index) => {
    const line = lines[index] ?? '';
    example = kind === 'html' && (example || /~~~|```/.test(line));
    if (kind === 'code' || example || /^(?: {0,3}>)*(?: {4}| *\t| {0,3}(?:[-+*]|\d{1,9}[.)])(?: {5}| *\t))/.test(line)) return true;
    const dollars = /^ {0,3}(\${2,})/.exec(line)?.[1]?.length;
    if (mathFence) {
      if (dollars && dollars >= mathFence && line.trim().length === dollars) mathFence = 0;
      return true;
    }
    if (dollars) {
      mathFence = dollars;
      return true;
    }
    // Image descriptions can contain nested brackets and span lines.
    if (!line.trim()) altDepth = 0;
    const inAlt = altDepth > 0 || line.includes('![');
    if (inAlt) {
      for (const match of line.matchAll(/\\.|\[|\]/g)) {
        if (match[0] === '[' && (altDepth || line[match.index - 1] === '!')) altDepth++;
        if (match[0] === ']' && altDepth) altDepth--;
      }
    }
    return inAlt || line.includes(':::');
  });
  const prose = maskComponentLiterals(
    mapProse(
      lines,
      protectedLines,
      (part) => part,
      (code) => code.replace(/[^\n]/g, ' '),
    ),
  );
  const comments: Array<[number, number]> = [];
  if (prose.includes('/*')) removeMdxCommentsOutsideCode(prose, comments);
  let text = '';
  let cursor = 0;
  for (const [start, end] of comments) {
    text += prose.slice(cursor, start) + ' '.repeat(end - start);
    cursor = end;
  }
  return text + prose.slice(cursor);
}

// CommonMark open tag attributes. Validate the original bytes, since masking
// can make a literal example look like a valid tag.
const FILE_OPENER = /^<file(?:[ \t\r\n]+[A-Za-z_:][\w.:-]*(?:[ \t\r\n]*=[ \t\r\n]*(?:[^"'=<>`\s]+|'[^']*'|"[^"]*"))?)*[ \t\r\n]*>$/i;

const FILE_START = /<file(?=[\s/>]|$)/i;

// A File renders a list item. Closing it in prose can put that item in a
// paragraph or join two lines into a math expression. Keep mixed pages intact.
function hasUnsafeFile(lines: string[], lastClose: number): boolean {
  const fileLine = (line: string) =>
    /^ {0,3}<file(?=[ \t/>])/i.test(line) && FILE_OPENER.test(line.trimStart().replace(/(?:\/>|><\/file>|>)\r?$/i, '>'));
  const boundary = (line: string, wrapper: RegExp) => !line.trim() || fileLine(line) || wrapper.test(line);
  let offset = 0;
  for (const [index, line] of lines.entries()) {
    const tail = line.slice(Math.max(0, lastClose - offset));
    offset += line.length + 1;
    if (!FILE_START.test(tail)) continue;
    if (tail.includes('/>') && !FILE_START.test(replaceSelfClosingTags(tail, ['file'], () => ' '))) continue;
    if (
      !fileLine(line) ||
      !boundary(lines[index - 1] ?? '', /^ {0,3}<filetree(?:[ \t][^<>]*)?>\r?$/i) ||
      !boundary(lines[index + 1] ?? '', /^ {0,3}<\/filetree>\r?$/i)
    )
      return true;
  }
  return false;
}

function closeStandaloneFiles(source: string): string {
  if (!FILE_START.test(source)) return source;
  // A closer of either name can end an enclosing block. Even a literal
  // closer rules out earlier rows. An unmatched Icon can hide the rows.
  let lastClose = -1;
  let lastIconClose = -1;
  for (const match of source.matchAll(/<\/(icon|file)(?=[\s/>]|$)/gi)) {
    lastClose = match.index;
    if (match[1]?.toLowerCase() === 'icon') lastIconClose = match.index;
  }
  const icon = /<icon(?=[\s/>]|$)/i;
  const tail = source.slice(lastIconClose + 1);
  if (icon.test(tail) && icon.test(replaceSelfClosingTags(tail, ['icon'], () => ' '))) return source;

  let output = '';
  let cursor = 0;
  const lines = source.split('\n');
  if (hasUnsafeFile(lines, lastClose)) return source;
  const text = maskComponentExamples(lines);
  const tags = /<!--|<\?|<!\[CDATA\[|<(\/?)([a-z][\w:.-]*)(?=[\s/>])/gi;
  while (true) {
    const match = tags.exec(text);
    if (!match) break;
    let start = match.index;
    while (text[start - 1] === '\\') start--;
    if ((match.index - start) % 2) continue;
    if (!match[2]) {
      const end = match[0] === '<!--' ? /--!?>/g : match[0] === '<?' ? /\?>/g : /\]\]>/g;
      end.lastIndex = tags.lastIndex;
      if (!end.test(text)) break;
      tags.lastIndex = end.lastIndex;
      continue;
    }
    // Skip a whole tag, including any tag-like text in quoted attributes.
    let at = tags.lastIndex;
    while (at < text.length && text[at] !== '<' && text[at] !== '>') {
      const char = text[at++];
      if (char === '"' || char === "'") {
        const end = text.indexOf(char, at);
        at = end < 0 ? text.length : end + 1;
      }
    }
    tags.lastIndex = at;
    if (text[at] !== '>') continue;
    const name = match[2].toLowerCase();
    if (!match[1] && /^(?:script|style|textarea|title|xmp|noembed|noframes|plaintext)$/.test(name)) {
      const close = new RegExp(`</${name}(?=[\\s/>])`, 'gi');
      close.lastIndex = at + 1;
      if (!close.test(text)) break;
      tags.lastIndex = close.lastIndex;
      continue;
    }
    if (match[1] || name !== 'file' || match.index <= lastClose || text[at - 1] === '/') continue;
    if (!FILE_OPENER.test(source.slice(match.index, at + 1))) continue;
    output += `${source.slice(cursor, at)} /`;
    cursor = at;
  }
  return output + source.slice(cursor);
}

/** Ensure block component tags are separated from their inner content by a blank
 *  line, so CommonMark parses the children as Markdown. Without this, content
 *  directly after `<Note>` is captured as a raw HTML block and inline Markdown
 *  (**bold**, [links]) renders literally. Idempotent. */
export function normalizeMdxBlocks(src: string): string {
  return normalizeBlocks(src, false);
}

// The upgrade counter compares the complete Markdown passed to CommonMark,
// including list and quote prefixes added after component layout is removed.
export function componentChanges(src: string): Set<ComponentPattern> {
  const found = new Set<ComponentPattern>();
  const current = normalizeBlocks(src, false, (_line, _indent, pattern) => found.add(pattern));
  if (current === normalizeBlocks(src, true)) found.clear();
  return found;
}

function normalizeBlocks(src: string, legacy: boolean, visit?: Parameters<typeof componentMarkdown>[1]): string {
  const page = scanDocusaurus(closeStandaloneFiles(src)).markdown;
  const authoredSource = (legacy ? page : componentMarkdown(page, visit)).split('\n');
  const source = stripMdxComments(authoredSource, fencedMarkdownLines(authoredSource));
  const { lines: authored, fenced: authoredFences } = joinMultilineOpeners(source, fencedMarkdownLines(source));
  let items: ReturnType<typeof markdownBudgetLines> | undefined;
  const lines = authored.flatMap((line, index) => {
    if (authoredFences[index]) return [line];
    const expanded = expandOneLineBlock(line);
    // A one-line component expands into a block. Its new lines still
    // belong to the list item containing the original tag.
    if (!legacy && expanded.length > 1 && /^[ \t]/.test(line)) {
      items ??= markdownBudgetLines(authored);
      const prefix = line.slice(0, items.facts[index]?.content ?? 0);
      if (prefix) {
        for (let i = 1; i < expanded.length - 1; i++) if (expanded[i]) expanded[i] = prefix + expanded[i];
      }
    }
    return expanded;
  });
  const fenced = fencedMarkdownLines(lines);
  const out: string[] = [];
  const prefixes: { prefix: string; hasList: boolean }[] = [];
  let containers: ReturnType<typeof markdownBudgetLines> | undefined;
  const outFenced: boolean[] = [];
  const push = (line: string, inCode = false) => {
    out.push(line);
    outFenced.push(inCode);
  };
  for (let i = 0; i < lines.length; i++) {
    const authoredLine = lines[i] ?? '';
    if (fenced[i]) {
      push(authoredLine, true);
      continue;
    }
    // Indentation is visual authoring syntax, not a request to turn component
    // tags into CommonMark code blocks.
    const quote = legacy ? '' : (quotePrefix.exec(authoredLine)?.[0] ?? '');
    const rest = authoredLine.slice(quote.length);
    const parent = prefixes.at(-1);
    if (!legacy && listMarker.test(rest)) {
      containers ??= markdownBudgetLines(lines);
      if (parent) parent.hasList = true;
    }
    const item =
      (!parent || parent.hasList) && /^[ \t]+</.test(rest) && !CLOSE_TAG.test(rest) ? authoredLine.slice(0, containers?.facts[i]?.content ?? 0) : '';
    const prefix = item || parent?.prefix || quote;
    if (prefix && COMPONENT_LINE.test(rest)) visit?.(i, '', quote ? 'quote' : 'list');
    const line = COMPONENT_LINE.test(rest) ? prefix + rest.trim() : authoredLine;
    if (OPEN_TAG.test(rest)) {
      prefixes.push({ prefix, hasList: false });
      push(line);
      const next = lines[i + 1];
      if (next !== undefined && next.trim() !== quote.trim()) {
        push(quote.trimEnd());
      }
    } else if (CLOSE_TAG.test(rest)) {
      prefixes.pop();
      const prev = out[out.length - 1];
      if (prev !== undefined && prev.trim() !== quote.trim()) {
        push(quote.trimEnd());
      }
      push(line);
    } else {
      push(line);
    }
  }
  // Expand self-closing tags and rename HTML-colliding ones (see readerTagRewriter),
  // then turn iframes into the reader's embed element (see ./reader-embeds).
  const rename = (text: string) => rewriteReaderEmbeds(rewriteReaderTags(text));
  return mapProse(out, outFenced, rename);
}
