import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { closesMarkdownFence, type MarkdownFence, openingMarkdownFence, protectMarkdownCode } from '@nibleaf/shared/markdown-code';
import { forwardIndexOf } from '@nibleaf/shared/markup-scan';
import { ImportError } from '../../errors';
import { GitBookImportBudget } from './gitbook-budget';
import { liquidPairs, liquidTokens, stripHeadingEnd } from './gitbook-tokens';
import {
  decodeImportEntities,
  type ImportFidelityIssue,
  importContainerPrefix,
  importEmbed,
  isImportMediaUrl,
  normalizeImportFidelity,
} from './import-fidelity';
import { readImportFrontmatter } from './import-frontmatter';
import { importCodeLines, importParagraphEnds, protectImportCode } from './import-markdown-code';
import { markdownReferences, replaceImportReferences } from './import-references';
import { repositoryFileDetails } from './repository-file';

/**
 * GitBook Git Sync Markdown → Nibleaf Markdown/MDX. GitBook stores its blocks
 * as Liquid-style tags (`{% hint %}`, `{% tabs %}`, `{% stepper %}`, …) plus a
 * handful of HTML conventions (`<figure>`, `<details>`, card tables, button
 * anchors). Each is mapped onto the renderer's existing components; anything
 * without an equivalent is unwrapped so its content survives, and reported.
 *
 * Kept pure (no prisma / fetch / `@/…` imports) so it is unit-testable.
 */

export interface GitBookPageMeta {
  description?: string;
  icon?: string;
  hidden?: boolean;
  /** The page has an `if` condition, so GitBook shows it only to some visitors, or it may have one: see `unreadable`. */
  limited?: boolean;
  /** The front matter can't be read. Nothing in the file may be processed or repeated anywhere. */
  unreadable?: boolean;
  /** GitBook keeps the page out of search engines, and with `noIndex` also out of its own search. */
  noindex?: boolean;
  omittedMetadata?: boolean;
  mode?: 'wide';
  hideToc?: boolean;
}

const isDict = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const hasValue = (value: unknown): boolean => {
  if (Array.isArray(value)) return value.length > 0;
  if (isDict(value)) return Object.keys(value).length > 0;
  return typeof value === 'string' ? Boolean(value.trim()) : Boolean(value);
};

/** GitBook frontmatter is real YAML (folded descriptions, nested `layout`), so
 * the shared line-based reader is not enough here. A file whose front matter can't
 * be read (never closed, not valid YAML, or not a mapping) may have a condition in
 * it: it counts as limited, and `body` is all its text after the opening line. */
export const parseGitBookFrontmatter = (raw: string): { meta: GitBookPageMeta; body: string } => {
  const { data, body } = readImportFrontmatter(raw);
  if (!data) return { meta: { limited: true, unreadable: true }, body };
  const meta: GitBookPageMeta = {};
  if (typeof data.description === 'string' && data.description.trim()) meta.description = data.description.trim().replace(/\s+/g, ' ');
  if (typeof data.icon === 'string' && data.icon.trim()) meta.icon = data.icon.trim();
  if (Object.keys(data).some((key) => /^(?:cover|tags|keywords|search[-_]?keywords)$/i.test(key) && hasValue(data[key]))) meta.omittedMetadata = true;
  if (data.hidden === true) meta.hidden = true;
  // Any condition counts, also an empty one: Nibleaf can't tell who may see the page.
  if (Object.keys(data).some((key) => key.toLowerCase() === 'if')) meta.limited = true;
  if (data.noIndex === true || data.noRobotsIndex === true) meta.noindex = true;
  const layout = isDict(data.layout) ? data.layout : {};
  if (layout.width === 'wide') meta.mode = 'wide';
  if (isDict(layout.tableOfContents) && layout.tableOfContents.visible === false) meta.hideToc = true;
  return { meta, body };
};

// Markdown-it already distinguishes list continuations from indented code.
// GitBook also indents the contents of hints and tabs. Keep fences there.
const protectGitBookCode = (source: string) => {
  const code = importCodeLines(source);
  if (/{%\s*(?:hint|tab)\b/i.test(source) && code.includes(true)) {
    const fences = importCodeLines(source, false);
    let depth = 0;
    for (const [index, line] of source.split(/\r\n?|\n/).entries()) {
      if (fences[index]) continue;
      if (depth) code[index] = false;
      if (code[index]) continue;
      for (const tag of liquidTokens(line)) {
        if (tag.name === 'hint' || tag.name === 'tab') depth++;
        if (tag.name === 'endhint' || tag.name === 'endtab') depth = Math.max(0, depth - 1);
      }
    }
  }
  const markdown = protectImportCode(source, { code, inlineByParagraph: true });
  const text = markdown.content;
  if (!text.includes('{%') && !text.includes('visitor.')) return markdown;
  const literals: string[] = [];
  const prefix = `\uE002${randomUUID()}:`;
  const marker = new RegExp(`${prefix}(\\d+)\uE003`, 'g');
  const output: string[] = [];
  const openings = /<pre\b[^<>]*>\s*<code\b[^<>]*>|{%\s*raw\s*%}|\\{%[^{}]*?%}/gi;
  let cursor = 0;
  for (let match = openings.exec(text); match; match = openings.exec(text)) {
    if (!match[0].startsWith('\\')) {
      const close = match[0].startsWith('<') ? /<\/code>\s*<\/pre>/gi : /{%\s*endraw\s*%}/gi;
      close.lastIndex = openings.lastIndex;
      if (!close.exec(text)) break;
      openings.lastIndex = close.lastIndex;
    }
    output.push(text.slice(cursor, match.index), `${prefix + literals.length}\uE003`);
    cursor = openings.lastIndex;
    literals.push(text.slice(match.index, cursor));
  }
  if (!literals.length) return markdown;
  return {
    blocks: markdown.blocks,
    content: output.join('') + text.slice(cursor),
    restore: (value: string) => markdown.restore(value.replace(marker, (_, n: string) => literals[Number(n)] ?? '')),
  };
};

export type ConditionNote = (count: number, issue?: 'unclosed' | 'unmatched') => void;

/** A malformed opening is as restrictive as an unfinished block. Check before
 * other Liquid tags can consume it, including after expanding reusable files. */
export const omitGitBookConditions = (source: string, note?: ConditionNote): string => {
  if (!/{%\s*(?:-\s*)?(?:if|endif|else|elif|elsif)\b|visitor\./i.test(source)) return source;
  const code = protectGitBookCode(source);
  let count = 0;
  const text = replaceHtmlBlocks(code.content, /<code\b[^<>]*>/gi, '</code>', (whole, inner, open) => {
    if (!htmlAttribute(open, 'class')?.split(/\s+/).includes('expression') || !/\bvisitor\./i.test(decodeImportEntities(inner))) return whole;
    count++;
    return '';
  });
  const output: string[] = [];
  let cursor = 0;
  let depth = 0;
  let unmatched = false;
  const nextEnd = forwardIndexOf(text, '%}');
  const nextStart = forwardIndexOf(text, '{%');
  const tags = /{%\s*(?:-\s*)?(if|endif|else|elif|elsif)\b/gi;
  for (let match = tags.exec(text); match; match = tags.exec(text)) {
    const name = match[1]?.toLowerCase();
    const end = nextEnd(tags.lastIndex);
    const nested = nextStart(tags.lastIndex);
    const malformed = end < 0 || (nested >= 0 && nested < end);
    if (name === 'if') {
      if (!depth) output.push(text.slice(cursor, match.index));
      count++;
      depth++;
      if (malformed) break;
    } else if (!depth) {
      unmatched = true;
      output.push(text.slice(cursor, match.index));
      cursor = malformed ? tags.lastIndex : end + 2;
    } else if (name === 'endif' && !malformed) {
      depth--;
      if (!depth) cursor = end + 2;
    }
    if (!malformed) tags.lastIndex = end + 2;
  }
  if (!count && !unmatched) return source;
  if (unmatched) note?.(0, 'unmatched');
  if (count) note?.(count, depth ? 'unclosed' : undefined);
  if (!depth) output.push(text.slice(cursor));
  return code.restore(output.join('').replace(/\n{3,}/g, '\n\n'));
};

/** Lift a leading `# Title` out of the body: GitBook pages always open with
 * their title as an H1, which Nibleaf renders from the page title instead. */
export const extractGitBookTitle = (body: string): { title?: string; body: string } => {
  const prefix = /^\s*#[ \t]+/.exec(body);
  if (!prefix) return { body };
  const newline = body.indexOf('\n', prefix[0].length);
  const end = newline < 0 ? body.length : newline;
  const title = plainGitBookText(stripHeadingEnd(body.slice(prefix[0].length, end))).trim();
  if (!title) return { body };
  const rest = body.slice(newline < 0 ? end : end + 1);
  let blankEnd = 0;
  for (let index = 0; index < rest.length; index++) {
    if (rest[index] === '\n') blankEnd = index + 1;
    else if (rest[index] !== ' ' && rest[index] !== '\t' && rest[index] !== '\r') break;
  }
  return { title, body: rest.slice(blankEnd) };
};

const tagAttributes = (source: string): Record<string, string> => {
  const attributes: Record<string, string> = {};
  const word = /[A-Za-z][\w-]*/y;
  let cursor = 0;
  while (cursor < source.length) {
    if (!/[A-Za-z]/.test(source[cursor] ?? '')) {
      cursor++;
      continue;
    }
    word.lastIndex = cursor;
    const name = word.exec(source)?.[0];
    if (!name) {
      cursor++;
      continue;
    }
    cursor = word.lastIndex;
    while (/\s/.test(source[cursor] ?? '')) cursor++;
    if (source[cursor] !== '=') continue;
    cursor++;
    while (/\s/.test(source[cursor] ?? '')) cursor++;
    const quote = source[cursor];
    let value: string;
    if (quote === '"' || quote === "'") {
      const end = source.indexOf(quote, cursor + 1);
      if (end < 0) break;
      value = source.slice(cursor + 1, end);
      cursor = end + 1;
    } else {
      const start = cursor;
      while (cursor < source.length && !/[\s"']/.test(source[cursor] ?? '')) cursor++;
      value = source.slice(start, cursor);
    }
    attributes[name] = value.startsWith('<') && value.endsWith('>') ? value.slice(1, -1) : value;
  }
  return attributes;
};

const htmlAttribute = (tag: string, name: string): string | undefined => {
  const value = Object.entries(tagAttributes(tag)).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
  return value === undefined ? undefined : decodeImportEntities(value);
};

/** decodeURIComponent that keeps malformed escapes (`100%`) as written. */
export const safeDecodeUri = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const HTML_TAGS = new Set(
  'a abbr b blockquote br button caption code col colgroup dd del details div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i iframe img input ins label li ol p picture pre s script small source span strong style sub summary sup table tbody td th thead tr u ul video'.split(
    ' ',
  ),
);

export const plainGitBookText = (value: string): string => {
  const decoded = decodeImportEntities(value);
  const closingNames = new Set([...decoded.matchAll(/<\/([A-Za-z][\w-]*)>/g)].map((match) => match[1]?.toLowerCase()));
  const text: string[] = [];
  for (let index = 0; index < decoded.length; index++) {
    if (decoded[index] === '<' && /[A-Za-z/!?]/.test(decoded[index + 1] ?? '')) {
      const end = decoded.indexOf('>', index + 1);
      if (end < 0) {
        text.push(decoded.slice(index));
        break;
      }
      const token = decoded.slice(index + 1, end);
      // Preserve bare generic type names when they have no paired closing tag.
      const name = /^\/?([A-Za-z][\w-]*)/.exec(token)?.[1]?.toLowerCase() ?? '';
      const suffix = token.slice(name.length + (token.startsWith('/') ? 1 : 0)).trim();
      const attributes =
        !suffix ||
        suffix === '/' ||
        suffix.includes('=') ||
        /^(?:data-[\w-]+|disabled|checked|hidden|open|selected|multiple|required)(?:\s+(?:data-[\w-]+|disabled|checked|hidden|open|selected|multiple|required))*$/.test(
          suffix,
        );
      const valid = (attributes && /^\/?[A-Za-z][\w-]*(?:\s[^<>]*|\/)?$/.test(token)) || /^[!?][^<>]*$/.test(token);
      if (!valid || (!HTML_TAGS.has(name) && !closingNames.has(name) && !token.startsWith('/') && !/^[!?]/.test(token))) {
        text.push(decoded.slice(index, end + 1));
      } else {
        index = end;
        continue;
      }
      index = end;
    } else text.push(decoded[index] ?? '');
  }
  return text.join('').replace(/\s+/g, ' ').trim();
};

/** Attribute values are emitted inside double quotes on JSX-like tags. */
const attr = (value: string): string => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** Markdown image destination; angle brackets keep spaces/parentheses (common
 * in `.gitbook/assets/image (1).png`) intact for the asset pass. */
const textChild = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\{/g, '&#123;');

const imageMarkdown = (alt: string, src: string): string =>
  `![${alt.replace(/[[\]\n]/g, ' ').trim()}](${/[\s()<>]/.test(src) ? `<${src.replace(/>/g, '%3E')}>` : src})`;

const HINT_COMPONENT: Record<string, string> = { info: 'Info', success: 'Check', warning: 'Warning', danger: 'Danger', tip: 'Tip' };

/** Liquid tags GitBook defines whose output has a direct Nibleaf mapping. */
const KNOWN_TAGS = new Set([
  'hint',
  'tabs',
  'tab',
  'stepper',
  'step',
  'columns',
  'column',
  'updates',
  'update',
  'code',
  'embed',
  'video',
  'file',
  'content-ref',
  'include',
  'prompt',
  'if',
  'swagger',
  'openapi',
  'openapi-operation',
  'openapi-schemas',
  'openapi-webhook',
]);

export interface GitBookConversionContext {
  conditions?: ConditionNote;
  /** Map a `{% file src %}` / card cover path to a browser-reachable URL. */
  resolveFile(reference: string): string | undefined;
}

/** A block that does not come across as it was. */
type GitBookBlockChange = { kind: 'openapi' | 'variables' | 'images' | 'unsupported'; name?: string };

export interface GitBookConversionResult {
  content: string;
  warnings: string[];
  changes: GitBookBlockChange[];
  issues: ImportFidelityIssue[];
}

/** `{% code title="x" %}` annotates the fence that follows it. Fences must be
 * tracked so GitBook *examples* of its own syntax (inside code) stay literal. */
const applyCodeAnnotations = (content: string): string => {
  const output: string[] = [];
  let fence: MarkdownFence | undefined;
  let pendingTitle: string | undefined;
  const codeLines = importCodeLines(content);
  for (const [lineIndex, rawLine] of (content.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? []).entries()) {
    const ending = /(?:\r\n|\r|\n)$/.exec(rawLine)?.[0] ?? '';
    const line = rawLine.slice(0, rawLine.length - ending.length);
    if (fence) {
      output.push(rawLine);
      if (closesMarkdownFence(line, fence, Number.POSITIVE_INFINITY)) fence = undefined;
      continue;
    }
    if (codeLines[lineIndex] && !openingMarkdownFence(line, 3)) {
      output.push(rawLine);
      continue;
    }
    const tokens = liquidTokens(line);
    const token = tokens.length === 1 ? tokens[0] : undefined;
    const standalone = token && !line.slice(0, token.start).trim() && !line.slice(token.end).trim();
    if (standalone && token.name === 'code') {
      pendingTitle = tagAttributes(token.attributes).title;
      continue;
    }
    if (standalone && token.name === 'endcode') continue;
    const opening = openingMarkdownFence(line, Number.POSITIVE_INFINITY);
    if (opening) {
      fence = opening;
      if (pendingTitle && !/\btitle\s*=/.test(line)) {
        const [, indent = '', marker = '', info = ''] = line.match(/^(\s*)(`{3,}|~{3,})(.*)$/) ?? [];
        const language = info.trim().split(/\s+/)[0] ?? '';
        output.push(`${indent}${marker}${language || 'text'} title="${pendingTitle.replace(/"/g, "'")}"${ending}`);
      } else {
        output.push(rawLine);
      }
      pendingTitle = undefined;
      continue;
    }
    output.push(rawLine);
  }
  return output.join('');
};

const replaceHtmlBlocks = (
  source: string,
  opening: RegExp,
  closing: string,
  replace: (whole: string, inner: string, open: string, start: number) => string,
): string => {
  // ASCII only: lowercasing `İ` adds a code unit, which would shift every later offset.
  const lower = source.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
  const output: string[] = [];
  const openings = [...source.matchAll(opening)];
  let cursor = 0;
  let end = -1;
  for (let index = 0; index < openings.length; index++) {
    const match = openings[index];
    if (!match || match.index < cursor) continue;
    const start = match.index + match[0].length;
    if (end < start) end = lower.indexOf(closing, start);
    if (end < 0) break;
    if ((openings[index + 1]?.index ?? Number.POSITIVE_INFINITY) < end) continue;
    output.push(
      source.slice(cursor, match.index),
      replace(source.slice(match.index, end + closing.length), source.slice(start, end), match[0], match.index),
    );
    cursor = end + closing.length;
  }
  output.push(source.slice(cursor));
  return output.join('');
};

/** `<table data-view="cards">` is GitBook's card grid. Hidden columns carry the
 * link target (`data-card-target`) and cover (`data-card-cover`). */
const convertCardTable = (table: string, context: GitBookConversionContext): string => {
  const headers = [...table.matchAll(/<th\b([^<>]*)>/gi)].map((match) => match[1] ?? '');
  const targetIndex = headers.findIndex((header) => /\bdata-card-target\b/i.test(header));
  const coverIndex = headers.findIndex((header) => /\bdata-card-cover\b/i.test(header));
  const hidden = new Set(headers.flatMap((header, index) => (/\bdata-hidden\b/i.test(header) ? [index] : [])));
  let body = '';
  replaceHtmlBlocks(table, /<tbody\b[^<>]*>/gi, '</tbody>', (_whole, inner) => {
    body = inner;
    return '';
  });
  const cards: string[] = [];
  replaceHtmlBlocks(body, /<tr\b[^<>]*>/gi, '</tr>', (_whole, row) => {
    const cells: string[] = [];
    replaceHtmlBlocks(row, /<td\b[^<>]*>/gi, '</td>', (_cell, inner) => {
      cells.push(inner);
      return '';
    });
    const visible = cells.filter((_cell, index) => !hidden.has(index) && index !== targetIndex && index !== coverIndex).map(plainGitBookText);
    const [title = '', ...rest] = visible.filter(Boolean);
    const target = targetIndex >= 0 ? htmlAttribute(cells[targetIndex] ?? '', 'href') : undefined;
    const coverReference = coverIndex >= 0 ? htmlAttribute(cells[coverIndex] ?? '', 'href') : undefined;
    const cover = coverReference ? (context.resolveFile(coverReference) ?? coverReference) : undefined;
    const children = [cover ? imageMarkdown(title, cover) : '', rest.map(textChild).join('\n\n')].filter(Boolean).join('\n\n');
    cards.push(`<Card title="${attr(title || 'Untitled')}"${target ? ` href="${attr(target)}"` : ''}>\n\n${children}\n\n</Card>`);
    return '';
  });
  return cards.length > 0 ? `\n<CardGroup cols="${Math.min(3, cards.length)}">\n\n${cards.join('\n\n')}\n\n</CardGroup>\n` : '';
};

/** Block images are `<figure>` (optionally with `<picture>` light/dark sources
 * and a `<figcaption>`). The light `<img>` is kept; a caption becomes a Frame. */
const convertFigure = (figure: string): string => {
  const images = [...figure.matchAll(/<img\b[^<>]*>/gi)].flatMap((match) => {
    const src = htmlAttribute(match[0], 'src');
    return src ? [imageMarkdown(htmlAttribute(match[0], 'alt') ?? '', src)] : [];
  });
  if (images.length === 0) return figure;
  let caption = '';
  replaceHtmlBlocks(figure, /<figcaption\b[^<>]*>/gi, '</figcaption>', (_whole, inner) => {
    caption = plainGitBookText(inner);
    return '';
  });
  const markdown = images.join('\n\n');
  return caption ? `\n<Frame caption="${attr(caption)}">\n\n${markdown}\n\n</Frame>\n` : `\n${markdown}\n`;
};

const firstLinkLabel = (source: string): string => {
  const start = source.indexOf('[');
  const end = start < 0 ? -1 : source.indexOf(']', start + 1);
  return end < 0 ? '' : source.slice(start + 1, end);
};

/** First Markdown heading inside a step/update becomes its title attribute. */
const liftHeading = (body: string): { title?: string; body: string } => {
  const prefix = /^\s*#{1,6}[ \t]+/.exec(body);
  if (!prefix) return { body };
  const newline = body.indexOf('\n', prefix[0].length);
  const end = newline < 0 ? body.length : newline;
  return { title: plainGitBookText(stripHeadingEnd(body.slice(prefix[0].length, end))), body: body.slice(newline < 0 ? end : end + 1) };
};

/**
 * Convert one page body (frontmatter already removed, includes already
 * expanded). Code — fenced and inline — is protected from every rewrite.
 */
export const convertGitBookMarkdown = (source: string, context: GitBookConversionContext): GitBookConversionResult => {
  const warnings = new Set<string>();
  const issues: ImportFidelityIssue[] = [];
  const changes = new Map<string, GitBookBlockChange>();
  const changed = (change: GitBookBlockChange) => changes.set(`${change.kind}:${change.name ?? ''}`, change);
  const unmapped = (reference: string) => issues.push({ kind: 'embed', page: '', reference });
  const protectedCode = protectGitBookCode(applyCodeAnnotations(omitGitBookConditions(source, context.conditions)));
  for (const [tag] of protectedCode.content.matchAll(/<(?:code|img|source)\b[^<>]*>/gi)) {
    if (/^<code\b/i.test(tag) && htmlAttribute(tag, 'class')?.split(/\s+/).includes('expression')) changed({ kind: 'variables' });
    if (
      (/^<img\b/i.test(tag) && (/\s(?:width|height|data-size)\s*=/i.test(tag) || /(?:width|height)\s*:/i.test(htmlAttribute(tag, 'style') ?? ''))) ||
      (/^<source\b/i.test(tag) && /prefers-color-scheme\s*:\s*dark/i.test(htmlAttribute(tag, 'media') ?? ''))
    )
      changed({ kind: 'images' });
  }
  protectedCode.content = protectedCode.content.replace(/\r\n?/g, '\n');
  if (!protectedCode.content.includes('{%') && !protectedCode.content.includes('<')) {
    return { content: protectedCode.restore(normalizeImportFidelity(protectedCode.content, unmapped).trim()), warnings: [], changes: [], issues };
  }
  const tokens = liquidTokens(protectedCode.content);
  const pairs = liquidPairs(tokens);
  const output: string[] = [];
  const hints: string[] = [];
  const block = (jsx: string) => `\n\n${jsx}\n\n`;
  const simple: Record<string, string> = {
    tabs: '<Tabs>',
    endtabs: '</Tabs>',
    endtab: '</Tab>',
    columns: '<Columns>',
    endcolumns: '</Columns>',
    column: '<Column>',
    endcolumn: '</Column>',
    stepper: '<Steps>',
    endstepper: '</Steps>',
  };
  const openapi = new Set(['swagger', 'openapi', 'openapi-operation', 'openapi-webhook', 'openapi-schemas']);
  let cursor = 0;
  const nextLineEnd = forwardIndexOf(protectedCode.content, '\n');
  const nextMediaLineEnd = forwardIndexOf(protectedCode.content, '\n');
  let lineStart = 0;
  let lineNumber = 0;
  let previousLine = '';
  let lineEnd = nextLineEnd(0);
  let mediaPrefixLine = -1;
  let mediaPrefix = '';
  let mediaContentStart = 0;
  let mediaHasListMarker = false;
  let paragraphEnds: number[] | undefined;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (!token || token.start < cursor) continue;
    while (lineEnd >= 0 && lineEnd < token.start) {
      previousLine = protectedCode.content.slice(lineStart, lineEnd);
      lineStart = lineEnd + 1;
      lineNumber++;
      lineEnd = nextLineEnd(lineStart);
    }
    const copiedStart = cursor;
    output.push(protectedCode.content.slice(cursor, token.start));
    cursor = token.end;
    const attributes = tagAttributes(token.attributes);
    const pairIndex = pairs.get(index);
    const closing = pairIndex !== undefined && pairIndex > index ? tokens[pairIndex] : undefined;
    const inner = closing ? protectedCode.content.slice(token.end, closing.start) : '';
    if (token.name === 'hint') {
      const component = HINT_COMPONENT[attributes.style?.toLowerCase() ?? 'info'] ?? 'Info';
      hints.push(component);
      output.push(block(`<${component}>`));
    } else if (token.name === 'endhint') {
      if (hints.length) output.push(block(`</${hints.pop()}>`));
    } else if (simple[token.name]) output.push(block(simple[token.name] ?? ''));
    else if (token.name === 'tab') output.push(block(`<Tab title="${attr(attributes.title ?? 'Tab')}">`));
    else if ((token.name === 'step' || token.name === 'update') && closing) {
      const heading = liftHeading(inner);
      const label = attributes.date ?? heading.title ?? 'Update';
      const component =
        token.name === 'step'
          ? `<Step${heading.title ? ` title="${attr(heading.title)}"` : ''}>`
          : `<Update label="${attr(label)}"${heading.title && heading.title !== label ? ` description="${attr(heading.title)}"` : ''}>`;
      output.push(block(component));
      cursor += inner.length - heading.body.length;
    } else if ((token.name === 'endstep' || token.name === 'endupdate') && pairIndex !== undefined) {
      output.push(block(token.name === 'endstep' ? '</Step>' : '</Update>'));
    } else if (token.name === 'content-ref' && closing) {
      const url = attributes.url ?? '';
      const label = plainGitBookText(firstLinkLabel(inner)) || posix.basename(url).replace(/\.md$/i, '') || url;
      output.push(`\n<Card title="${attr(label)}" href="${attr(url)}"></Card>\n`);
      cursor = closing.end;
      index = pairIndex ?? index;
    } else if (token.name === 'embed' || token.name === 'video' || token.name === 'file') {
      // Optional captions contain prose only, ending at the immediately following closer.
      const caption = pairIndex === index + 1 ? inner.trim() : '';
      if (pairIndex === index + 1 && closing) {
        cursor = closing.end;
        index = pairIndex;
      }
      if (token.name === 'embed' || token.name === 'video') {
        const url = attributes.url ?? attributes.src ?? '';
        const before = protectedCode.content.slice(Math.max(0, token.start - 600), token.start).trimEnd();
        const preceding = before.slice(before.lastIndexOf('\n') + 1).slice(0, 300);
        const title =
          plainGitBookText(
            attributes.title || caption || (preceding.includes('\uE000') || preceding.includes('{%') || preceding.includes('<') ? '' : preceding),
          ) || 'Video';
        const frame = importEmbed(
          url,
          title,
          (reference) => {
            if (!isImportMediaUrl(reference)) unmapped(reference);
          },
          token.name === 'video' ? 'video' : undefined,
        );
        const media = caption ? `<Frame caption="${attr(plainGitBookText(caption))}">\n\n${frame}\n\n</Frame>` : frame;
        // Keep the copied item markers on the first line. Their continuation
        // uses spaces of the same width, including quotes inside a list item.
        if (mediaPrefixLine !== lineStart) {
          const line = protectedCode.content.slice(lineStart, lineEnd < 0 ? undefined : lineEnd);
          let offset = 0;
          mediaPrefix = '';
          mediaHasListMarker = false;
          while (true) {
            const prefix = importContainerPrefix(line.slice(offset));
            offset += prefix.length;
            mediaPrefix += prefix;
            const marker = /^(?:[-*+]|\d{1,9}[.)])(?=[ \t])/.exec(line.slice(offset))?.[0];
            if (!marker) break;
            mediaHasListMarker = true;
            offset += marker.length;
            mediaPrefix += ' '.repeat(marker.length);
          }
          mediaContentStart = lineStart + offset;
          mediaPrefixLine = lineStart;
        }
        const leadingText = protectedCode.content.slice(Math.max(copiedStart, mediaContentStart), token.start).trim();
        if (mediaPrefix) {
          // The first prefix is already copied. Keep HTML block separators
          // inside the container, reusing any blank lines the author supplied.
          const blank = (line: string) => !line.trim() || line.trim() === mediaPrefix.trim();
          if (leadingText) output.push(`\n${mediaPrefix.trimEnd()}\n${mediaPrefix}`);
          else if (!mediaHasListMarker && copiedStart <= lineStart && !blank(previousLine)) output.push(`\n${mediaPrefix}`);
          output.push(media.replaceAll('\n', `\n${mediaPrefix}`));
          const mediaLineEnd = nextMediaLineEnd(cursor);
          const remainderEnd = mediaLineEnd < 0 ? protectedCode.content.length : mediaLineEnd;
          while (cursor < remainderEnd && (protectedCode.content[cursor] === ' ' || protectedCode.content[cursor] === '\t')) cursor++;
          if (cursor < remainderEnd) output.push(`\n${mediaPrefix.trimEnd()}\n${mediaPrefix}`);
          else if (mediaLineEnd >= 0) {
            const afterEnd = nextMediaLineEnd(mediaLineEnd + 1);
            const after = protectedCode.content.slice(mediaLineEnd + 1, afterEnd < 0 ? undefined : afterEnd);
            if (!blank(after)) {
              output.push(`\n${mediaPrefix.trimEnd()}`);
              const afterPrefix = importContainerPrefix(after);
              const missingPrefix = afterPrefix.length < mediaPrefix.length || afterPrefix.split('>').length < mediaPrefix.split('>').length;
              if (
                missingPrefix &&
                mediaLineEnd === lineEnd &&
                (mediaHasListMarker || mediaPrefix.includes('>')) &&
                !protectedCode.blocks.has(after.slice(afterPrefix.length).trim())
              ) {
                paragraphEnds ??= importParagraphEnds(protectedCode.content);
                // Turning Liquid into an HTML block interrupts the original
                // paragraph, so give its lazy next line an explicit prefix.
                if ((paragraphEnds[lineNumber] ?? 0) > lineNumber + 1) {
                  output.push(`\n${mediaPrefix}`);
                  cursor = mediaLineEnd + 1 + afterPrefix.length;
                }
              }
            }
          }
        } else output.push(block(media));
      } else {
        const src = attributes.src ?? '';
        if (src) {
          const href = context.resolveFile(src);
          if (!href) warnings.add(`File "${src}" could not be found in the repository; the link was kept as-is.`);
          const name = safeDecodeUri(posix.basename(src.split(/[?#]/)[0] ?? src));
          output.push(`\n<Card title="${attr(name)}" href="${attr(href ?? src)}" icon="file">\n\n${caption}\n\n</Card>\n`);
        }
      }
    } else if (openapi.has(token.name) && closing) {
      warnings.add('OpenAPI blocks were converted to links — import the specification under API reference to render it.');
      const { src, spec, path = '', method = '' } = attributes;
      const operation = `${method.toUpperCase()} ${path}`.trim();
      changed({ kind: 'openapi', ...(operation ? { name: operation } : {}) });
      if (token.name !== 'openapi-schemas') {
        const title = operation || 'API reference';
        output.push(
          `\n<Card title="${attr(title)}"${src ? ` href="${attr(src)}"` : ''} icon="code">\n\n${spec ? `OpenAPI specification: ${spec}` : ''}\n\n</Card>\n`,
        );
      }
      cursor = closing.end;
      index = pairIndex ?? index;
    } else {
      const name = token.name.startsWith('end') ? token.name.slice(3) : token.name;
      if (!KNOWN_TAGS.has(name)) {
        changed({ kind: 'unsupported', name });
        warnings.add(`Unsupported GitBook block "{% ${name} %}" was removed; its content was kept.`);
      }
    }
  }
  output.push(protectedCode.content.slice(cursor));
  while (hints.length) output.push(block(`</${hints.pop()}>`));
  let content = output.join('');

  // HTML conventions.
  content = replaceHtmlBlocks(content, /<table\b[^<>]*>/gi, '</table>', (table, _inner, open) =>
    /\bdata-view\s*=\s*["']cards["']/i.test(open) ? convertCardTable(table, context) : table,
  );
  content = replaceHtmlBlocks(content, /<div\b[^<>]*>/gi, '</div>', (whole, inner) => (/^\s*<(?:figure|img)\b/i.test(inner) ? inner : whole));
  content = replaceHtmlBlocks(content, /<figure\b[^<>]*>/gi, '</figure>', convertFigure);
  content = replaceHtmlBlocks(content, /<picture\b[^<>]*>/gi, '</picture>', (picture) => {
    const image = picture.match(/<img\b[^<>]*>/i)?.[0];
    const src = image ? htmlAttribute(image, 'src') : undefined;
    return src && image ? imageMarkdown(htmlAttribute(image, 'alt') ?? '', src) : picture;
  });
  content = content.replace(/<img\b[^<>]*>/gi, (image) => {
    const src = htmlAttribute(image, 'src');
    return src ? imageMarkdown(htmlAttribute(image, 'alt') ?? '', src) : image;
  });
  content = replaceHtmlBlocks(content, /<details\b[^<>]*>/gi, '</details>', (whole, inner) => {
    let title: string | undefined;
    const body = replaceHtmlBlocks(inner, /<summary\b[^<>]*>/gi, '</summary>', (_whole, summary) => {
      title ??= plainGitBookText(summary) || 'Details';
      return '';
    });
    return title === undefined ? whole : `\n<Accordion title="${attr(title)}">\n\n${body.trim()}\n\n</Accordion>\n`;
  });
  content = content
    .split('\n')
    .map((line) => {
      const prefix = /^(#{1,6})[ \t]+/.exec(line);
      if (!prefix) return line;
      const end = line.trimEnd().length;
      let leading = false;
      let trailing = false;
      const result = replaceHtmlBlocks(line, /<a\b[^<>]*>/gi, '</a>', (whole, inner, open, start) => {
        if (htmlAttribute(open, 'id') === undefined || inner.trim()) return whole;
        if (start === prefix[0].length) {
          leading = true;
          return '';
        }
        if (start + whole.length === end) {
          trailing = true;
          return '';
        }
        return whole;
      });
      if (leading) return `${prefix[1]} ${result.slice(prefix[0].length).trimStart()}`;
      return trailing ? result.trimEnd() : result;
    })
    .join('\n');
  content = replaceHtmlBlocks(content, /<a\b[^<>]*>/gi, '</a>', (whole, label, open) => {
    const classes = htmlAttribute(open, 'class') ?? '';
    if (!/\bbutton\b/.test(classes)) return whole;
    const href = htmlAttribute(open, 'href') ?? '#';
    const variant = /\bsecondary\b/.test(classes) ? 'secondary' : 'primary';
    const child = textChild(plainGitBookText(label));
    return `<Button href="${attr(href)}" variant="${variant}">${child}</Button>`;
  });
  content = content
    // Inline icons: `<i class="fa-rocket">:rocket:</i>`.
    .replace(/<i\b[^<>]*>[^<]*<\/i>/gi, (match) => {
      const tag = match.slice(0, match.indexOf('>') + 1);
      const icon = /^(?:fa[a-z]?\s+)?fa-([\w-]+)/i.exec(htmlAttribute(tag, 'class') ?? '')?.[1];
      return icon ? `<Icon icon="${attr(icon)}" />` : match;
    });

  content = content.replace(/\n{3,}/g, '\n\n');
  return {
    content: protectedCode.restore(normalizeImportFidelity(content, unmapped).trim()),
    warnings: [...warnings],
    changes: [...changes.values()],
    issues,
  };
};

const GITBOOK_SPACE_LINK = /https?:\/\/app\.gitbook\.com\/(?:o\/[^/\s"'()<>]+\/)?s\/[A-Za-z0-9]+[^\s"'()<>]*/g;

/** Links into a GitBook space (`app.gitbook.com/s/<id>/…`), outside code. The
 * space id alone does not say which published site or page they mean. */
export const findGitBookSpaceLinks = (content: string): string[] => {
  const prose = protectImportCode(content).content;
  return [...new Set(prose.match(GITBOOK_SPACE_LINK) ?? [])];
};

const MAX_INCLUDE_DEPTH = 5;
const REFERENCE_ATTRIBUTE = /(\b(?:src|href|url)\s*=\s*)(["'])([^"'\n]*)\2/gi;

/** Re-point a relative reference written in `fromDirectory` so it resolves the same from `toDirectory`. */
const rebaseReference = (reference: string, fromDirectory: string, toDirectory: string): string => {
  if (/^(?:[a-z][a-z0-9+.-]*:|[#/])/i.test(reference)) return reference;
  const index = reference.search(/[?#]/);
  const path = index === -1 ? reference : reference.slice(0, index);
  if (!path) return reference;
  const rebased = posix.relative(toDirectory, posix.join(fromDirectory, path)) || '.';
  return index === -1 ? rebased : `${rebased}${reference.slice(index)}`;
};

/** Markdown destinations and `src`/`href`/`url` attributes outside code, rebased between directories. */
const rebaseGitBookReferences = (content: string, fromDirectory: string, toDirectory: string): string => {
  if (fromDirectory === toDirectory) return content;
  const rebase = (reference: string) => rebaseReference(reference, fromDirectory, toDirectory);
  const protectedCode = protectMarkdownCode(content, { maxFenceIndent: Number.POSITIVE_INFINITY });
  const rewritten = replaceImportReferences(protectedCode.content, markdownReferences(protectedCode.content), (reference) => rebase(reference.value));
  return protectedCode.restore(
    rewritten.replace(
      REFERENCE_ATTRIBUTE,
      (_match, before: string, quote: string, reference: string) => `${before}${quote}${rebase(reference)}${quote}`,
    ),
  );
};

/** The file an include asks for, and the page that holds it. Either can carry a
 *  token, so each is named only when it is a plain path. */
const missingInclude = (reference: string, sourceFile: string) => {
  const { path } = repositoryFileDetails(reference);
  const { path: holder } = repositoryFileDetails(sourceFile);
  if (path === undefined) return holder === undefined ? {} : { path: holder };
  return holder === undefined ? { path } : { path, sourceFile: holder };
};

/**
 * Inline GitBook reusable content (`{% include ".gitbook/includes/x.md" %}`).
 * Paths resolve relative to the including file; nested includes are expanded up
 * to a fixed depth and cycles (including back to the page itself) are cut.
 * Relative links and images inside included content are rebased onto the
 * including file. `resolve` maps a reference to a repo path. A missing file
 * stops the import, unless `notes.missing` takes note of it (a preview lists them
 * all); `notes.nested` hears of each include that was cut. A file that GitBook
 * shows only to some visitors, by its own condition or by `notes.isLimited`, is
 * left out, and `notes.limited` hears of it.
 */
export const expandGitBookIncludes = async (
  content: string,
  sourceFile: string,
  resolve: (reference: string, sourceFile: string) => string | undefined,
  load: (path: string) => Promise<string | null>,
  warnings: string[],
  stack: readonly string[] = [sourceFile],
  budget = new GitBookImportBudget(),
  notes: {
    missing?: (reference: string, sourceFile: string) => void;
    conditions?: (path: string) => ConditionNote;
    nested?: (path: string) => void;
    isLimited?: (path: string) => boolean;
    limited?: (path: string) => void;
  } = {},
): Promise<string> => {
  const protectedCode = protectGitBookCode(content);
  const matches = liquidTokens(protectedCode.content).filter((token) => token.name === 'include');
  if (matches.length === 0) return content;
  const replacements: string[] = [];
  for (const match of matches) {
    budget.include();
    const argument = match.attributes;
    const quote = argument[0];
    const end = quote === '"' || quote === "'" ? argument.indexOf(quote, 1) : argument.search(/\s/);
    const reference = argument.slice(quote === '"' || quote === "'" ? 1 : 0, end < 0 ? undefined : end);
    const path = resolve(reference, sourceFile);
    if (!path) {
      if (notes.missing) {
        notes.missing(reference.slice(0, 200), sourceFile);
        replacements.push('');
        continue;
      }
      throw new ImportError({
        code: 'import:incomplete',
        message: 'GitBook source content is missing; the draft was preserved.',
        details: missingInclude(reference, sourceFile),
      });
    }
    if (stack.includes(path)) {
      warnings.push(`Reusable content "${path}" includes itself or nests too deeply — the nested include was skipped.`);
      notes.nested?.(path);
      replacements.push('');
      continue;
    }
    if (stack.length > MAX_INCLUDE_DEPTH)
      throw new ImportError({ code: 'import:limit', message: 'GitBook import exceeded its include depth budget; the draft was preserved.' });
    const raw = await load(path);
    if (raw === null)
      throw new ImportError({
        code: 'import:incomplete',
        message: 'GitBook source content is missing; the draft was preserved.',
        details: missingInclude(reference, sourceFile),
      });
    const { meta, body } = parseGitBookFrontmatter(raw);
    if (meta.limited || notes.isLimited?.(path)) {
      notes.limited?.(path);
      replacements.push('');
      continue;
    }
    const expanded = await expandGitBookIncludes(
      omitGitBookConditions(body, notes.conditions?.(path)).trim(),
      path,
      resolve,
      load,
      warnings,
      [...stack, path],
      budget,
      notes,
    );
    const rebased = rebaseGitBookReferences(expanded, posix.dirname(path), posix.dirname(sourceFile));
    budget.expansion(rebased);
    replacements.push(rebased);
  }
  const output: string[] = [];
  let cursor = 0;
  for (const [index, match] of matches.entries()) {
    output.push(protectedCode.content.slice(cursor, match.start), replacements[index] ?? '');
    cursor = match.end;
  }
  output.push(protectedCode.content.slice(cursor));
  const expanded = protectedCode.restore(output.join(''));
  budget.expansion(expanded);
  return expanded;
};
