/**
 * The reader's Markdown source normalization: what `RichMarkdown` feeds to
 * CommonMark before rendering. Shared so the pre-publish link checks read a
 * page exactly as the reader does (apps/app/src/components/site/mdx-config.ts
 * re-exports it for the reader). Pure string work; no parsers.
 */
import { type DocumentationComponentContract, documentationComponentContractEntries } from './documentation-component-contract';
import { scanDocusaurus } from './docusaurus';
import { fencedMarkdownLines, type MarkdownLineKind, markdownFenceLines, markdownIndent, removeMarkdownIndent } from './markdown-code';
import { inlineCodeSpans, matchOneLineElement, removeMdxCommentsOutsideCode, replaceSelfClosingTags } from './markup-scan';
import { rewriteReaderEmbeds } from './reader-embeds';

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
const prepareComponentLines = (lines: readonly string[], fenced: readonly boolean[], from?: number[]): { lines: string[]; fenced: boolean[] } => {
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
  dedentComponentBodies(out, outFenced);
  return { lines: out, fenced: outFenced };
};

/** Read a separate margin for each balanced component. A less-indented sibling
 * limits that margin. Neither the body of a fence nor a nested component does. */
export function dedentComponentBodies(lines: string[], fenced: readonly boolean[]) {
  interface Body {
    start: number;
    name: string;
    margin: number;
    needsIndent: boolean;
    rows: number[];
  }
  const stack: Body[] = [];
  const indents = new Map<number, string>();
  for (const [index, line] of lines.entries()) {
    const parent = stack.at(-1);
    if (!fenced[index] && CLOSE_TAG.test(line)) {
      if (parent && line.trim().toLowerCase() === `</${parent.name}>`) {
        stack.pop();
        const outer = stack.at(-1);
        const { margin, rows, start } = parent;
        const opening = markdownIndent(lines[start] ?? '');
        // Leave shallow layouts alone: CommonMark already accepts up to three
        // spaces, and the editor preserves those on images and fence markers.
        if (parent.needsIndent && margin > opening && Number.isFinite(margin)) {
          if (outer) outer.needsIndent = true;
          indents.set(start, ' '.repeat(margin - opening));
          for (const row of rows) lines[row] = removeMarkdownIndent(lines[row] ?? '', margin);
        }
        outer?.rows.push(index);
      }
      continue;
    }
    if (parent) {
      parent.rows.push(index);
      if (line.trim() && !(fenced[index] && fenced[index - 1])) {
        const width = markdownIndent(line);
        parent.margin = Math.min(parent.margin, width);
        // Component tags already have their own layout. Only their Markdown needs a margin.
        if (width >= 4 && !COMPONENT_LINE.test(line)) parent.needsIndent = true;
      }
    }
    if (!fenced[index] && (parent || markdownIndent(line) < 4) && OPEN_TAG.test(line)) {
      const name = line.trimStart().slice(1).split(/[\s>]/, 1)[0] ?? '';
      stack.push({ start: index, name: name.toLowerCase(), margin: Number.POSITIVE_INFINITY, needsIndent: false, rows: [] });
    }
  }
  return indents;
}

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
  const { lines: authored, fenced: authoredFences } = prepareComponentLines(stripped, fencedMarkdownLines(stripped), from);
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

/** Ensure block component tags are separated from their inner content by a blank
 *  line, so CommonMark parses the children as Markdown. Without this, content
 *  directly after `<Note>` is captured as a raw HTML block and inline Markdown
 *  (**bold**, [links]) renders literally. Idempotent. */
export function normalizeMdxBlocks(src: string): string {
  // Code samples are never rewritten: every step below skips fenced lines.
  const authoredSource = scanDocusaurus(src).markdown.split('\n');
  const source = stripMdxComments(authoredSource, fencedMarkdownLines(authoredSource));
  const { lines: authored, fenced: authoredFences } = prepareComponentLines(source, fencedMarkdownLines(source));
  const lines = authored.flatMap((line, index) => (authoredFences[index] ? [line] : expandOneLineBlock(line)));
  const fenced = fencedMarkdownLines(lines);
  const out: string[] = [];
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
    const line = COMPONENT_LINE.test(authoredLine) ? authoredLine.trim() : authoredLine;
    if (OPEN_TAG.test(line)) {
      push(line);
      const next = lines[i + 1];
      if (next !== undefined && next.trim() !== '') {
        push('');
      }
    } else if (CLOSE_TAG.test(line)) {
      const prev = out[out.length - 1];
      if (prev !== undefined && prev.trim() !== '') {
        push('');
      }
      push(line);
    } else {
      push(line);
    }
  }
  // Expand self-closing tags and rename HTML-colliding ones (see readerTagRewriter),
  // then turn iframes into the reader's embed element (see ./reader-embeds).
  const rename = (text: string) => rewriteReaderEmbeds(rewriteReaderTags(text));
  // Rename outside inline code spans only, so component reference pages keep their examples.
  const prose = (text: string) => {
    let output = '';
    let cursor = 0;
    for (const [start, end] of inlineCodeSpans(text)) {
      output += rename(text.slice(cursor, start)) + text.slice(start, end);
      cursor = end;
    }
    return output + rename(text.slice(cursor));
  };
  // Renames apply to runs of prose only (a tag may span lines), never inside code.
  const segments: string[] = [];
  let start = 0;
  for (let index = 1; index <= out.length; index += 1) {
    if (index === out.length || outFenced[index] !== outFenced[start]) {
      const text = out.slice(start, index).join('\n');
      segments.push(outFenced[start] ? text : prose(text));
      start = index;
    }
  }
  return segments.join('\n');
}
