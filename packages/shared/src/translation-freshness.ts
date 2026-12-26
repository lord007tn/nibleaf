import { markdownFenceLines } from './markdown-code';
import { forwardIndexOf, markdownCodeSpans } from './markup-scan';
import type { SnapshotPage } from './site';

/**
 * Whether a translated page still matches its source page (the same page in the
 * site's default language), and what changed in the source since it was last
 * checked.
 *
 * - `source`: the page is in the default language.
 * - `unlinked`: no page in the default language pairs with it.
 * - `unreviewed`: paired, never checked.
 * - `current`: the source still has the text it was checked against.
 * - `outdated`: the source changed since.
 */
export type TranslationState = 'source' | 'unlinked' | 'unreviewed' | 'current' | 'outdated';

/** `baseline`: tracking started from the source's text on that day; nobody reviewed the page. */
export type TranslationDecision = 'reviewed' | 'intentional' | 'baseline';

export interface PageTranslationStatus {
  state: TranslationState;
  source: { id: string; label: string; direction: 'LTR' | 'RTL' } | null;
  review: { decision: TranslationDecision; reviewedAt: string; reviewedBy: string | null } | null;
}

export interface TranslationOverview {
  languages: Array<{ languageId: string; outdated: number; unreviewed: number }>;
  /** Out of date first, then not reviewed; only the first ones of a long list. */
  items: Array<{ pageId: string; languageId: string; title: string; state: 'outdated' | 'unreviewed' }>;
  /** How many there are in all. */
  total: number;
}

export type SourceDiffLine = { kind: 'same' | 'removed' | 'added'; text: string };

export interface TranslationChanges {
  /** The source page and the version of its text that this comparison shows: a review names both. */
  sourcePageId: string;
  sourceHash: string;
  /** Null when unchanged. */
  title: { before: string; after: string } | null;
  description: { before: string; after: string } | null;
  diff: { status: 'equal' | 'too-large' | 'no-baseline' } | { status: 'changed'; hunks: Array<{ heading: string | null; lines: SourceDiffLine[] }> };
  highlights: SourceHighlights | null;
}

type PairPage = Pick<SnapshotPage, 'id' | 'path' | 'translationKey'>;

/**
 * Candidate id → its source page. In source order, each source takes the first
 * unused candidate that `isPageTranslation` accepts: the one with its
 * translation key when it has one, otherwise the one at its path. Candidates
 * are indexed, so the pairing is linear.
 */
export const pairTranslations = <S extends PairPage, C extends PairPage>(sources: readonly S[], candidates: readonly C[]): Map<string, S> => {
  const byKey = new Map<string, C[]>();
  const byPath = new Map<string, C[]>();
  const add = (index: Map<string, C[]>, key: string, candidate: C) => {
    const list = index.get(key);
    if (list) list.push(candidate);
    else index.set(key, [candidate]);
  };
  // Last first, so the first candidate is popped first.
  for (const candidate of [...candidates].reverse()) {
    if (candidate.translationKey) add(byKey, candidate.translationKey, candidate);
    add(byPath, candidate.path, candidate);
  }
  const pairs = new Map<string, S>();
  for (const source of sources) {
    const matches = source.translationKey ? byKey.get(source.translationKey) : byPath.get(source.path);
    let match = matches?.pop();
    // Already taken through the other index.
    while (match && pairs.has(match.id)) match = matches?.pop();
    if (match) pairs.set(match.id, source);
  }
  return pairs;
};

export type ChangeGroup = 'numbers' | 'labels' | 'code' | 'links';
/** Values only the old text has, values only the new text has, and how many more were left out. */
export type SourceHighlights = Record<ChangeGroup, { removed: string[]; added: string[]; more: number }>;

const MAX_ITEMS = 12;
const MAX_ITEM_LENGTH = 160;

type Found = Record<ChangeGroup, Array<{ key: string; text: string }>>;

/** The first digit of each decimal digit set the interface languages use besides 0–9. */
const DIGIT_ZEROS = [0x06_60, 0x06_f0, 0x09_66, 0x09_e6];
const digitValue = (digit: string): string => {
  const code = digit.codePointAt(0) as number;
  const zero = DIGIT_ZEROS.find((start) => code >= start && code < start + 10);
  return zero === undefined ? digit : String(code - zero);
};
/** A number by value: "٧" and "7" are the same, and so are "50%" and "50 ٪". */
const numberKey = (text: string): string =>
  text
    .replace(/\s/g, '')
    .replace(/\p{Nd}/gu, digitValue)
    .replace(/٪/g, '%')
    .replace(/٫/g, '.')
    .replace(/٬/g, ',');

const URL_END = new Set(['.', ',', ';', ':', '!', '?']);

/** Move every link destination of `text` into `found`, and return the text without them. */
const takeLinks = (text: string, found: Found): string => {
  const push = (url: string) => {
    let end = url.length;
    while (end > 0 && URL_END.has(url[end - 1] as string)) end -= 1;
    if (end > 0) found.links.push({ key: url.slice(0, end), text: url.slice(0, end) });
  };
  const nextAngle = forwardIndexOf(text, '>');
  let out = '';
  let from = 0;
  while (true) {
    const open = text.indexOf('](', from);
    if (open === -1) break;
    const start = open + 2;
    let end = start;
    const angle = text[start] === '<' ? nextAngle(start) : -1;
    if (angle !== -1) {
      push(text.slice(start + 1, angle));
      end = angle + 1;
    } else {
      let depth = 0;
      for (; end < text.length; end += 1) {
        const character = text[end] as string;
        if (character.charCodeAt(0) <= 32) break;
        if (character === '(') depth += 1;
        else if (character === ')' && depth-- === 0) break;
      }
      push(text.slice(start, end));
    }
    out += text.slice(from, start);
    // The destination is read once: the scan goes on after it.
    from = end;
  }
  out += text.slice(from);
  return out
    .replace(/\b(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)')/g, (_match, double: string | undefined, single: string | undefined) => {
      push(double ?? single ?? '');
      return ' ';
    })
    .replace(/^ {0,3}\[[^\]\n]+\]:[ \t]*(\S+)/gm, (_match, url: string) => {
      push(url);
      return ' ';
    })
    .replace(/https?:\/\/[^\s<>"')\]]+/g, (url) => {
      push(url);
      return ' ';
    });
};

const isWordCharacter = (character: string | undefined) => character !== undefined && /[\p{L}\p{N}]/u.test(character);

/** Bold text between two `marker`s, without its own markup. */
const takeLabels = (text: string, marker: '**' | '__', found: Found) => {
  const next = forwardIndexOf(text, marker);
  let from = 0;
  while (true) {
    const open = next(from);
    if (open === -1) return;
    const start = open + 2;
    const close = next(start);
    if (close === -1) return;
    const inner = text.slice(start, close);
    // `my__own__name` is a name, not bold.
    const inWord = marker === '__' && isWordCharacter(text[open - 1]);
    if (inner === '' || inWord || inner.trim() !== inner) {
      from = close;
      continue;
    }
    // A bold link reads as its label; bold italics lose the marker left over from the italics.
    const label = (inner.includes(']()') ? inner.replaceAll(']()', '').replaceAll('[', '') : inner).replace(/^[*_]/, '').replace(/[*_]$/, '').trim();
    if (label) found.labels.push({ key: label, text: label });
    from = close + 2;
  }
};

/** What a reviewer checks in one page's text, in the order it is written. */
const highlightsIn = (source: string): Found => {
  const found: Found = { numbers: [], labels: [], code: [], links: [] };
  const lines = source.replaceAll('\r\n', '\n').split('\n');
  const { kinds, closers } = markdownFenceLines(lines);

  const readParagraph = (paragraph: string) => {
    let prose = '';
    let from = 0;
    for (const [start, end] of markdownCodeSpans(paragraph)) {
      let open = start;
      let close = end;
      while (open < close && paragraph[open] === '`') open += 1;
      while (close > open && paragraph[close - 1] === '`') close -= 1;
      const code = paragraph.slice(open, close).trim();
      if (code) found.code.push({ key: code, text: code });
      prose += `${paragraph.slice(from, start)} `;
      from = end;
    }
    prose = takeLinks(prose + paragraph.slice(from), found);
    takeLabels(prose, '**', found);
    takeLabels(prose, '__', found);
    // A list's own numbering is not content: adding a step would report every number after it.
    const unnumbered = prose.replace(/^[ \t]*\d+[.)][ \t]/gm, '');
    for (const [number] of unnumbered.matchAll(/\p{Nd}+(?:[.,:٫٬/-]\p{Nd}+)*(?:[ \u00a0]?[%٪])?/gu)) {
      found.numbers.push({ key: numberKey(number), text: number });
    }
  };

  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length > 0) readParagraph(paragraph.join('\n'));
    paragraph = [];
  };
  for (const [index, line] of lines.entries()) {
    if (kinds[index] === 'code') {
      flush();
      const opensFence = kinds[index - 1] !== 'code' || closers.has(index - 1);
      const code = line.trim();
      if (code && !opensFence && !closers.has(index)) found.code.push({ key: code, text: code });
    } else if (line.trim() === '') flush();
    else paragraph.push(line);
  }
  flush();
  return found;
};

const shorten = (text: string): string => {
  if (text.length <= MAX_ITEM_LENGTH) return text;
  const cut = text.slice(0, MAX_ITEM_LENGTH - 1);
  // Never half of a surrogate pair.
  return `${/[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut}…`;
};

/** The distinct values `items` has more of than `others`, in order. */
const surplus = (items: Found[ChangeGroup], others: Found[ChangeGroup]): string[] => {
  const left = new Map<string, number>();
  for (const { key } of others) left.set(key, (left.get(key) ?? 0) + 1);
  const extra = new Map<string, string>();
  for (const { key, text } of items) {
    const available = left.get(key) ?? 0;
    if (available > 0) left.set(key, available - 1);
    else if (!extra.has(key)) extra.set(key, text);
  }
  return [...extra.values()];
};

/**
 * The numbers, bold labels, code and links that differ between two versions of
 * a page. Each group is compared over the whole text, so text that only moved
 * is not reported. Page content is untrusted: every scan is linear.
 */
export const sourceHighlights = (before: string, after: string): SourceHighlights => {
  const old = highlightsIn(before);
  const current = highlightsIn(after);
  const compare = (group: ChangeGroup) => {
    const removed = surplus(old[group], current[group]);
    const added = surplus(current[group], old[group]);
    return {
      removed: removed.slice(0, MAX_ITEMS).map(shorten),
      added: added.slice(0, MAX_ITEMS).map(shorten),
      more: Math.max(0, removed.length - MAX_ITEMS) + Math.max(0, added.length - MAX_ITEMS),
    };
  };
  return { numbers: compare('numbers'), labels: compare('labels'), code: compare('code'), links: compare('links') };
};
