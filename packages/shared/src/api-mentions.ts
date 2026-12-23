/**
 * Where a page mentions a name or endpoint its API spec removed or retyped.
 *
 * Browser-safe: the publish checks list the mentions, and the editor finds the
 * same places again with `findTargetRanges`. Exact matching only, with no
 * expression built from a spec's text. Each page is read a fixed number of
 * times, and names are looked up in a map, so the work grows with the page and
 * not with the page times the names.
 *
 * What counts, in short:
 * - A name must stand alone. Only Latin letters, digits, `_` and `$` continue
 *   one, so Arabic, Chinese or Hindi text may touch it (`الـcharge_id`).
 * - A name that can only come from an API (`charge_id`) counts anywhere. A
 *   plain word (`source`) counts only in code, and only on a page that also
 *   shows an endpoint that used it. A word that was only ever a value (`csv`)
 *   counts only where it is written as one: `"csv"`, `format=csv`.
 * - A path ends at the first character no address holds unencoded: any
 *   punctuation, symbol or direction mark outside ASCII, and text in another
 *   script that touches it (`/refunds،`, `/refunds接口`).
 * - A path counts in code or right after an HTTP method, when it is complete
 *   and no current path fits it better.
 * - Comments and the addresses of links and images are never read.
 */
import { markdownLineKinds } from './markdown-code';
import { forwardIndexOf, markdownCodeSpans, removeMdxCommentsOutsideCode } from './markup-scan';
import type { ApiChange, StoredApiChanges } from './openapi-changes';

/** A part of a text that is read: `span` is the inside of inline code. */
export interface TextZone {
  start: number;
  end: number;
  kind: 'prose' | 'span' | 'code';
}

interface ApiMention {
  change: ApiChange;
  /** What to look for on the page: the name as written, a value in quotes, or the path, after its method when the page names one. */
  text: string;
}

/** Invisible characters that text may hold inside a word: joiners, break hints and direction marks. */
const INVISIBLE = '\\u00ad\\u061c\\u200b-\\u200f\\u2060\\ufeff';
/** Embeddings and isolates, which open and close around text. */
const DIRECTION = '\\u202a-\\u202e\\u2066-\\u2069';
/** Accented Latin letters go on with a Latin word; other scripts don't. */
const LATIN = '\\p{Script=Latin}\\u0300-\\u036f';
const WORD = new RegExp(`[A-Za-z0-9_$${LATIN}]`, 'u');
const INVISIBLE_TEXT = new RegExp(`[${INVISIBLE}]`, 'g');
const BREAK_IN_WORD = new RegExp(`^[${INVISIBLE}]$`);
const MAX_PATH_LENGTH = 2000;
const MAX_SEGMENTS = 30;

/** A name nobody writes by accident: `charge_id`, `lineItems`, `Idempotency-Key`. */
export const isDistinctiveName = (name: string): boolean =>
  name.length >= 3 &&
  /[A-Za-z]/.test(name) &&
  !/\s/.test(name) &&
  (/[_$]/.test(name) || /^[a-z][a-z0-9]*[A-Z]/.test(name) || /^[A-Z][A-Za-z0-9]*(?:-[A-Z0-9][A-Za-z0-9]*)+$/.test(name));

export const pathSegments = (path: string): string[] => path.split('/').filter(Boolean);
export const isPathParameter = (segment: string): boolean => /^\{[^{}]*\}$/.test(segment);

/* ------------------------------------------------------------------------ */
/* What is read                                                              */
/* ------------------------------------------------------------------------ */

const LINK_ATTRIBUTE = /\b(?:href|src)[ \t]{0,4}=[ \t]{0,4}(?:"[^"\n]{0,2000}"|'[^'\n]{0,2000}'|\{[^}\n]{0,2000}\})/g;
const LINK_DEFINITION = /^ {0,3}\[[^\]\n]{1,999}\]:[ \t]*\S+/gm;

/** Addresses of the links and images in a piece of prose. */
function addLinkAddresses(prose: string, offset: number, hidden: Array<[number, number]>): void {
  for (let at = prose.indexOf(']('); at !== -1; ) {
    let depth = 1;
    let end = at + 2;
    while (end < prose.length && depth > 0 && prose[end] !== '\n') {
      if (prose[end] === '(') depth += 1;
      else if (prose[end] === ')') depth -= 1;
      end += 1;
    }
    // Unclosed: nothing later on this line closes either, so go on after it.
    if (depth === 0) hidden.push([offset + at + 2, offset + end]);
    at = prose.indexOf('](', end);
  }
  for (const pattern of [LINK_ATTRIBUTE, LINK_DEFINITION])
    for (const match of prose.matchAll(pattern)) hidden.push([offset + match.index, offset + match.index + match[0].length]);
}

const withoutHidden = (zones: readonly TextZone[], hidden: Array<[number, number]>): TextZone[] => {
  const ranges = hidden.sort((a, b) => a[0] - b[0]);
  const read: TextZone[] = [];
  let next = 0;
  let hiddenUntil = 0;
  for (const zone of zones) {
    let start = Math.max(zone.start, hiddenUntil);
    for (let range = ranges[next]; range && range[0] < zone.end; range = ranges[next]) {
      if (range[0] > start) read.push({ ...zone, start, end: range[0] });
      hiddenUntil = Math.max(hiddenUntil, range[1]);
      start = Math.max(start, hiddenUntil);
      next += 1;
    }
    if (start < zone.end) read.push({ ...zone, start });
  }
  return read;
};

/** The parts of a page's Markdown that are read, in order. */
export function readZones(markdown: string): TextZone[] {
  const lines = markdown.split('\n');
  const kinds = markdownLineKinds(lines);
  const zones: TextZone[] = [];
  const hidden: Array<[number, number]> = [];
  removeMdxCommentsOutsideCode(markdown, hidden);
  const commentEnd = forwardIndexOf(markdown, '-->');
  let commentUntil = 0;

  const prose = (start: number, end: number) => {
    if (start >= end) return;
    zones.push({ start, end, kind: 'prose' });
    const text = markdown.slice(start, end);
    addLinkAddresses(text, start, hidden);
    for (let at = text.indexOf('<!--'); at !== -1; at = text.indexOf('<!--', at + 4)) {
      if (start + at < commentUntil) continue;
      const close = commentEnd(start + at + 4);
      commentUntil = close === -1 ? markdown.length : close + 3;
      hidden.push([start + at, commentUntil]);
    }
  };
  // Inline code never crosses a blank line, so each paragraph is read alone.
  const paragraph = (start: number, end: number) => {
    const text = markdown.slice(start, end);
    let from = start;
    for (const [open, close] of markdownCodeSpans(text)) {
      let ticks = 1;
      while (text[open + ticks] === '`') ticks += 1;
      prose(from, start + open);
      if (close - open > 2 * ticks) zones.push({ start: start + open + ticks, end: start + close - ticks, kind: 'span' });
      from = start + close;
    }
    prose(from, end);
  };

  let offset = 0;
  let open: { start: number; code: boolean } | undefined;
  const close = (end: number) => {
    if (open?.code) zones.push({ start: open.start, end, kind: 'code' });
    else if (open) paragraph(open.start, end);
    open = undefined;
  };
  lines.forEach((line, index) => {
    const code = kinds[index] === 'code';
    if (open && (open.code !== code || !(code || line.trim()))) close(offset);
    if (!open && (code || line.trim())) open = { start: offset, code };
    offset += line.length + 1;
  });
  close(markdown.length);
  return withoutHidden(zones, hidden);
}

/* ------------------------------------------------------------------------ */
/* Names                                                                     */
/* ------------------------------------------------------------------------ */

/** Where a name counts: anywhere, only as a name in code, or only as a value in code. */
type NameUse = 'anywhere' | 'name' | 'value';

interface NameEntry<T> {
  value: T;
  /** The text to find, and where its first run of word characters starts in it. */
  text: string;
  offset: number;
  anyCase: boolean;
  use: NameUse;
  /** Written with Markdown escapes (`charge\_id`), which only prose has. */
  escaped: boolean;
}

/** Names by their first run of word characters, which is how the text is read. */
class NameIndex<T> {
  private readonly byRun = new Map<string, Array<NameEntry<T>>>();

  add(name: string, value: T, options: { anyCase: boolean; use: NameUse }): void {
    this.put({ text: name, value, offset: 0, escaped: false, ...options });
    if (name.includes('_')) this.put({ text: name.replaceAll('_', '\\_'), value, offset: 0, escaped: true, ...options });
  }

  private put(entry: NameEntry<T>): void {
    const run = /[A-Za-z0-9_$]+/.exec(entry.text);
    if (!run) return;
    // One map for both: header names are filed, and looked up, in lower case.
    const key = entry.anyCase ? `~${run[0].toLowerCase()}` : run[0];
    const list = this.byRun.get(key) ?? [];
    list.push({ ...entry, offset: run.index });
    this.byRun.set(key, list);
  }

  /** Every place a name stands alone in the zones, in order. */
  *find(text: string, zones: readonly TextZone[]): Generator<{ value: T; start: number; end: number }> {
    if (this.byRun.size === 0) return;
    for (const zone of zones) {
      const part = text.slice(zone.start, zone.end);
      for (const run of part.matchAll(/[A-Za-z0-9_$]+/g)) {
        for (const key of [run[0], `~${run[0].toLowerCase()}`]) {
          for (const entry of this.byRun.get(key) ?? []) {
            if (entry.escaped && zone.kind !== 'prose') continue;
            const start = zone.start + run.index - entry.offset;
            const end = start + entry.text.length;
            if (start < zone.start || end > zone.end) continue;
            const written = text.slice(start, end);
            if (entry.anyCase ? written.toLowerCase() !== entry.text.toLowerCase() : written !== entry.text) continue;
            if (!standsAlone(text, start, end, entry.text.includes('-'))) continue;
            if (entry.use === 'name' && !isNameInCode(text, start, end, zone)) continue;
            if (entry.use === 'value' && !isValueInCode(text, start, end, zone)) continue;
            yield { value: entry.value, start, end };
          }
        }
      }
    }
  }
}

/** Not part of a longer name. A hyphen continues only a name that has one
 *  (`X-Idempotency-Key` is not `Idempotency-Key`). */
const standsAlone = (text: string, start: number, end: number, hyphenated: boolean): boolean => {
  const continues = (at: number, step: 1 | -1) => {
    let next = at;
    for (let skipped = 0; skipped < 4 && BREAK_IN_WORD.test(text.charAt(next)); skipped += 1) next += step;
    const char = text.charAt(next);
    return WORD.test(char) || (hyphenated && char === '-');
  };
  return !continues(start - 1, -1) && !continues(end, 1);
};

const SPAN_START = new RegExp(`^[\\s"'${INVISIBLE}${DIRECTION}]*$`);
const SPAN_END = new RegExp(`^[\\s"':=${INVISIBLE}${DIRECTION}]*$`);
const isWholeSpan = (text: string, start: number, end: number, zone: TextZone): boolean =>
  zone.kind === 'span' &&
  start - zone.start <= 3 &&
  zone.end - end <= 4 &&
  SPAN_START.test(text.slice(zone.start, start)) &&
  SPAN_END.test(text.slice(end, zone.end));

/** Whether a plain word is used as a name in code: all of an inline code span,
 *  a quoted string, a key, or a part of a path or query (`.source`, `&source`). */
function isNameInCode(text: string, start: number, end: number, zone: TextZone): boolean {
  if (zone.kind === 'prose') return false;
  if (zone.kind === 'span') return isWholeSpan(text, start, end, zone);
  const before = start > zone.start ? text.charAt(start - 1) : '';
  const after = text.slice(end, Math.min(end + 4, zone.end));
  if ((before === '"' || before === "'") && after.startsWith(before)) return true;
  // `https://` is an address, not a key.
  return before === '.' || before === '?' || before === '&' || /^[ \t]*[:=](?!\/\/)/.test(after);
}

/** Whether a word is written as a value: all of an inline code span, a quoted
 *  string that isn't a key, or what is assigned (`format=csv`). Never a file
 *  extension (`report.csv`) or the scheme of an address (`https://`). */
function isValueInCode(text: string, start: number, end: number, zone: TextZone): boolean {
  if (zone.kind === 'prose') return false;
  if (isWholeSpan(text, start, end, zone)) return true;
  const before = text.slice(Math.max(zone.start, start - 10), start);
  const after = text.slice(end, Math.min(end + 6, zone.end));
  const quote = before.at(-1);
  if (quote === '"' || quote === "'") {
    return after.startsWith(quote) && (!/^.[ \t]*:/.test(after) || /\bcase[ \t]{1,4}.$/.test(before));
  }
  return /[:=][ \t]{0,4}$/.test(before) && !/^(?:[.:]?[\w/\\-]|[ \t]*[:=])/.test(after);
}

/* ------------------------------------------------------------------------ */
/* Paths                                                                     */
/* ------------------------------------------------------------------------ */

interface PathRun {
  start: number;
  end: number;
  /** The path as written, without its host, query, closing punctuation or Markdown escapes. */
  text: string;
  segments: string[];
  host?: string;
  method: string | undefined;
}

/** What a path may be part of. Outside ASCII only letters, digits and invisible characters: the rest ends it. */
const CHUNK_PART = `[^\\s"'\`,;|()\\\\\\u0080-\\u{10ffff}]|[\\p{L}\\p{M}\\p{N}${INVISIBLE}]`;
const CODE_CHUNK = new RegExp(`(?:${CHUNK_PART})+`, 'gu');
/** Prose writes `_`, `{` and others after a backslash. */
const PROSE_CHUNK = new RegExp(`(?:${CHUNK_PART}|\\\\[!-/:-@\\[-\`{-~])+`, 'gu');
/** Parameters may be named in any script. */
const PARAMETER = '\\{[^{}/]{0,200}\\}|<[^<>/]{0,200}>|\\[[^\\[\\]/]{0,200}\\]';
/** Segments in Latin letters end where another script starts; one that starts in another script is read whole. */
const PATH_START = new RegExp(
  `^(?:/(?:(?![!-~${LATIN}])[\\p{L}\\p{N}](?:${PARAMETER}|[!-.0-~\\p{L}\\p{M}\\p{N}])*|(?:${PARAMETER}|[!-.0-~${LATIN}])*))+`,
  'u',
);
/** Something invisible, and then more of the same path. */
const BROKEN_PATH = new RegExp(`^[${INVISIBLE}]+[\\w/{$:%-]`);
const METHOD_NAMES = 'GET|PUT|POST|DELETE|OPTIONS|HEAD|PATCH|TRACE|QUERY';
const METHOD_BEFORE_PATH = new RegExp(`\\b(?:${METHOD_NAMES})[ \\t\\u00a0\\u202f${INVISIBLE}${DIRECTION}]{1,8}(?=[/“„«‘「『《（]|https?://)`, 'g');
const SCHEME = /https?:\/\//gi;
const METHOD_WORD = new RegExp(`\\b(?:${METHOD_NAMES})\\b`, 'g');
const CLIENT_CALL = /\.(get|put|post|delete|options|head|patch|trace)\s{0,4}\(\s{0,40}[a-z]?["'`]?$/i;
/** What may stand right before a path: nothing, a placeholder, a key, or a variable for the server. */
const BEFORE_PATH = /^$|[}>=:\]@]$|^\$?[A-Z][A-Z0-9_]*$|\$\w+$/;
const BARE_HOST = /^(?:localhost|[\w-]+(?:\.[\w-]+)+)(?::\d+)?$/;

/** The HTTP method written for the path at `at`: on its line, on the lines a
 *  command or call continues from, or as a client call (`client.delete('/…')`). */
function methodBefore(text: string, zone: TextZone, at: number): string | undefined {
  const window = text.slice(Math.max(zone.kind === 'code' ? zone.start : 0, at - 600), at);
  const call = CLIENT_CALL.exec(window)?.[1];
  if (call) return call.toUpperCase();
  const lines = window.split('\n').slice(zone.kind === 'code' ? -3 : -1);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index] as string;
    if (index < lines.length - 1 && !/[\\`(,{]\s*$/.test(line)) return undefined;
    const method = [...line.matchAll(METHOD_WORD)].at(-1)?.[0];
    if (method) return method;
  }
  return undefined;
}

/** The path in a chunk of text, given where its `https://` ends (0 without one) and the character after the chunk.
 *  Null when there is none, or only a part of one can be read. */
function readPath(chunk: string, schemeEnd: number, next: string): Omit<PathRun, 'method'> | null {
  let start = schemeEnd;
  const slash = chunk.indexOf('/', start);
  if (slash === -1) return null;
  const before = chunk.slice(start, slash).replace(INVISIBLE_TEXT, '');
  let host: string | undefined;
  if (schemeEnd || BARE_HOST.test(before)) host = before;
  else if (!BEFORE_PATH.test(before)) return null;
  start = slash;
  const rest = chunk.slice(start, start + MAX_PATH_LENGTH);
  let text = PATH_START.exec(rest)?.[0] ?? '';
  if (BROKEN_PATH.test(rest.slice(text.length))) return null;
  text = text.slice(0, text.search(/\\?[?#]|<\/|$/));
  // `/charges/…` is a longer path with its end left out.
  if (/\/(?:\\?\.){2,}$/.test(text) || (next === '…' && rest.endsWith('/'))) return null;
  text = text.replace(/(?:\\?[.,:!*]){1,20}$/, '');
  // A closing bracket that nothing in its segment opens belongs to the text around the path.
  for (const [open, close] of ['{}', '[]', '<>'] as const) {
    if (text.endsWith(close as string) && !text.slice(text.lastIndexOf('/')).includes(open as string)) text = text.slice(0, -1);
  }
  text = text.replace(/\/$/, '');
  const end = start + text.length;
  text = text.replaceAll(/\\(?=[!-/:-@[-`{-~])/g, '');
  const segments = text.slice(1).split('/');
  if (!text || segments.length > MAX_SEGMENTS || segments.includes('')) return null;
  return { start, end, text, segments, ...(host ? { host } : {}) };
}

/** Finds the first `https://` at or after a position. Positions only grow, so the text is searched once. */
function schemesOf(text: string): (from: number) => { start: number; end: number } {
  let found = { start: -1, end: -1 };
  return (from) => {
    if (found.start < from) {
      SCHEME.lastIndex = from;
      const match = SCHEME.exec(text);
      found = match ? { start: match.index, end: SCHEME.lastIndex } : { start: Number.POSITIVE_INFINITY, end: 0 };
    }
    return found;
  };
}

/** Every path in the zones, in order. */
function* pathRuns(text: string, zones: readonly TextZone[]): Generator<PathRun> {
  for (const zone of zones) {
    const part = text.slice(zone.start, zone.end);
    const prose = zone.kind === 'prose';
    const starts = prose ? [...part.matchAll(METHOD_BEFORE_PATH)].map((match) => match.index + match[0].length) : [0];
    const chunks = prose ? PROSE_CHUNK : CODE_CHUNK;
    const schemeFrom = schemesOf(part);
    let chunkEnd = 0;
    for (const start of starts) {
      for (let from = start; ; from = chunkEnd) {
        // An invisible character may stand before a path and inside a chunk, so
        // a chunk can hold many starts. They share its end: it is read once.
        if (from >= chunkEnd) {
          chunks.lastIndex = from;
          const match = chunks.exec(part);
          if (!match) break;
          from = match.index;
          chunkEnd = chunks.lastIndex;
        }
        const chunk = part.slice(from, chunkEnd);
        const scheme = schemeFrom(from);
        const path = chunk.includes('/') ? readPath(chunk, scheme.start < chunkEnd ? scheme.end - from : 0, part.charAt(chunkEnd)) : null;
        // `'/charges/' + id` is a longer path than what is written.
        const continued = chunk.endsWith('/') && /^["'`][ \t]{0,4}\+/.test(part.slice(chunkEnd, chunkEnd + 8));
        if (path && !continued) {
          const at = zone.start + from;
          yield { ...path, start: at + path.start, end: at + path.end, method: methodBefore(text, zone, at) };
        }
        if (prose) break;
      }
    }
  }
}

/** One path of the old or the current document. */
interface PathTemplate {
  shape: string;
  literals: number;
  live: boolean;
  removed: ApiChange[];
}

interface TemplateNode {
  literal: Map<string, TemplateNode>;
  pattern: Map<string, { prefix: string; suffix: string; node: TemplateNode }>;
  template?: PathTemplate;
}

const templateNode = (): TemplateNode => ({ literal: new Map(), pattern: new Map() });

/** `{id}` and `{id}.json`: the fixed text around a parameter, or null for a literal segment. */
const segmentPattern = (segment: string): { prefix: string; suffix: string } | null => {
  const open = segment.indexOf('{');
  const close = segment.lastIndexOf('}');
  return open !== -1 && close > open ? { prefix: segment.slice(0, open), suffix: segment.slice(close + 1) } : null;
};

/** Add a path once, whatever its parameters are called. */
function addTemplate(root: TemplateNode, path: string): PathTemplate {
  let node = root;
  let literals = 0;
  const shape: string[] = [];
  for (const segment of pathSegments(path)) {
    const pattern = segmentPattern(segment);
    if (pattern) {
      const key = `${pattern.prefix}{}${pattern.suffix}`;
      const next = node.pattern.get(key) ?? { ...pattern, node: templateNode() };
      node.pattern.set(key, next);
      node = next.node;
      shape.push(key);
    } else {
      const next = node.literal.get(segment) ?? templateNode();
      node.literal.set(segment, next);
      node = next;
      literals += 1;
      shape.push(segment);
    }
  }
  node.template ??= { shape: `/${shape.join('/')}`, literals, live: false, removed: [] };
  return node.template;
}

function matchTemplates(node: TemplateNode, segments: readonly string[], at: number, found: Set<PathTemplate>): void {
  const segment = segments[at];
  if (segment === undefined) {
    if (node.template && at > 0) found.add(node.template);
    return;
  }
  const literal = node.literal.get(segment);
  if (literal) matchTemplates(literal, segments, at + 1, found);
  for (const { prefix, suffix, node: next } of node.pattern.values()) {
    if (segment.length > prefix.length + suffix.length && segment.startsWith(prefix) && segment.endsWith(suffix)) {
      matchTemplates(next, segments, at + 1, found);
    }
  }
}

/** The last two labels of a host, or null when it names no fixed host. */
const hostFamily = (host: string): string | null => {
  const labels = host
    .toLowerCase()
    .replace(/:[^:]*$/, '')
    .split('.');
  const family = labels.slice(-2).join('.');
  return labels.length < 2 || /[{}<>$%]/.test(family) ? null : family;
};

/* ------------------------------------------------------------------------ */
/* Mentions                                                                  */
/* ------------------------------------------------------------------------ */

interface CompiledChanges {
  names: NameIndex<ApiChange>;
  templates: TemplateNode;
  /** For a plain word's change: the shapes of the paths that used it. */
  anchors: Map<ApiChange, Set<string>>;
  bases: string[][];
  /** Host families of the servers; null when any host may be the API's. */
  hosts: Set<string> | null;
}

const compiled = new WeakMap<StoredApiChanges, CompiledChanges>();

function compile(stored: StoredApiChanges): CompiledChanges {
  const known = compiled.get(stored);
  if (known) return known;
  const names = new NameIndex<ApiChange>();
  const templates = templateNode();
  const anchors = new Map<ApiChange, Set<string>>();
  for (const path of stored.livePaths) addTemplate(templates, path).live = true;
  for (const change of stored.changes) {
    if (change.kind === 'operation') {
      if (change.path) addTemplate(templates, change.path).removed.push(change);
      continue;
    }
    names.add(change.name, change, { anyCase: change.header === true, use: change.plain ? (change.value ? 'value' : 'name') : 'anywhere' });
    if (change.plain) anchors.set(change, new Set((change.anchors ?? []).map((path) => addTemplate(templates, path).shape)));
  }
  const families = stored.hosts.map(hostFamily);
  const result = {
    names,
    templates,
    anchors,
    bases: stored.basePaths.map(pathSegments),
    hosts: families.length === 0 || families.includes(null) ? null : new Set(families as string[]),
  };
  compiled.set(stored, result);
  return result;
}

/** The paths of the API a written path is, leaving out those a current path fits better. */
function templatesFor(run: PathRun, { templates, bases, hosts }: CompiledChanges): PathTemplate[] {
  const family = run.host ? hostFamily(run.host) : null;
  // Another service's address: its paths say nothing about this API.
  if (hosts && family && !hosts.has(family)) return [];
  const found = new Set<PathTemplate>();
  matchTemplates(templates, run.segments, 0, found);
  for (const base of bases) {
    if (base.length < run.segments.length && base.every((segment, index) => segment.includes('{') || segment === run.segments[index])) {
      matchTemplates(templates, run.segments.slice(base.length), 0, found);
    }
  }
  const current = [...found].filter(({ live }) => live);
  return [...found].filter((template) => !current.some((other) => other !== template && other.literals >= template.literals));
}

/** Each change the page mentions, once, in the list's order. */
export function findApiMentions(markdown: string, stored: StoredApiChanges): ApiMention[] {
  if (stored.changes.length === 0) return [];
  const index = compile(stored);
  const zones = readZones(markdown);
  const mentions = new Map<ApiChange, string>();
  const shown = new Set<string>();
  for (const run of pathRuns(markdown, zones)) {
    for (const { shape, removed } of templatesFor(run, index)) {
      shown.add(shape);
      // With no method written, a path that is gone altogether is one mention, not one per method.
      const change = run.method ? removed.find(({ method }) => method === run.method) : removed.find(({ pathLives }) => !pathLives);
      if (change && !mentions.has(change)) mentions.set(change, run.method ? `${run.method} ${run.text}` : run.text);
    }
  }
  for (const { value: change, start, end } of index.names.find(markdown, zones)) {
    if (mentions.has(change)) continue;
    if (change.plain && ![...(index.anchors.get(change) ?? [])].some((shape) => shown.has(shape))) continue;
    const written = markdown.slice(start, end).replaceAll('\\_', '_');
    mentions.set(change, change.value ? `"${written}"` : written);
  }
  return stored.changes.flatMap((change) => {
    const text = mentions.get(change);
    return text === undefined ? [] : [{ change, text }];
  });
}

/**
 * Every place a mention's text is written, by the same rules. The editor passes
 * the zones of one block, whose text has no Markdown around it.
 */
export function findTargetRanges(text: string, target: string, zones: readonly TextZone[] = readZones(text)): Array<[start: number, end: number]> {
  const operation = /^(?:([A-Z]+) )?(\/.*)$/.exec(target);
  if (operation) {
    const [, method, path] = operation;
    return [...pathRuns(text, zones)].filter((run) => run.text === path && (!method || run.method === method)).map((run) => [run.start, run.end]);
  }
  const value = /^"(.+)"$/.exec(target)?.[1];
  const names = new NameIndex<null>();
  names.add(value ?? target, null, { anyCase: false, use: value ? 'value' : isDistinctiveName(target) ? 'anywhere' : 'name' });
  return [...names.find(text, zones)].map(({ start, end }) => [start, end]);
}
