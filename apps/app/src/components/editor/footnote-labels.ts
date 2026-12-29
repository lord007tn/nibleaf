/*
 * A footnote's label can hold a backslash: `[^a\]b]`. The serializer writes the text the
 * editor has for it, `[^a]b]`, with backslashes of its own: `\[^a\]b\]`. So the two cannot
 * be matched as the labels they are, and nothing says how the author wrote it. While a save
 * is put together (source-splice.ts), each such label is one made-up label in both, with no
 * backslash in it. The page gets the author's back, or the serializer's where it is text.
 */

const CALL = /\[\^((?:\\.|[^\\[\]\s])+)\]/g;
const DEFINITION = /^ {0,3}\[\^((?:\\.|[^\\[\]\s])+)\]:/gm;
/** Unicode's private use characters: one starts each made-up label. */
const FIRST = 0xe0_00;
const MOST = 0xf8_ff - FIRST + 1;
const PRIVATE = /[\uE000-\uF8FF]/;
const MADE_UP = /\[\^([\uE000-\uF8FF])[\p{L}\p{N}]*(\\?)\]/gu;

export interface FootnoteLabels {
  /** A text with the made-up labels in place of the author's and the serializer's. */
  hide(text: string): string;
  /** That text as it is saved. */
  show(text: string): string;
  /** Whether a text has characters the made-up labels start with, and cannot be told from one. */
  isTaken(text: string): boolean;
}

const AS_WRITTEN: FootnoteLabels = { hide: (text) => text, show: (text) => text, isTaken: () => false };

/** A label as the serializer writes the text the editor has for it. */
const writtenLabel = (label: string): string =>
  label
    .replace(/\\([!-/:-@[-`{-~])/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[`*\\~[\]_]/g, (character, at: number, text: string) =>
      character === '_' && /\w/.test(text[at - 1] ?? '') && /\w/.test(text[at + 1] ?? '') ? character : `\\${character}`,
    );

/** Finds the longest of these labels that a text says at a place, before `end`. */
function finder(labels: ReadonlyMap<string, string>, end: string): (text: string, at: number) => string | undefined {
  const lengths = [...new Set([...labels.keys()].map(({ length }) => length))].sort((left, right) => right - left);
  return (text, at) => {
    const length = lengths.find((one) => text.startsWith(end, at + one) && labels.has(text.slice(at, at + one)));
    return length === undefined ? undefined : text.slice(at, at + length);
  };
}

function hider(authored: ReadonlyMap<string, string>, written: ReadonlyMap<string, string>, onWritten?: (madeUp: string) => void) {
  const findAuthored = finder(authored, ']');
  const findWritten = finder(written, '\\]');
  return (text: string): string => {
    let hidden = '';
    let from = 0;
    for (let at = text.indexOf('[^'); at >= 0; at = text.indexOf('[^', at + 2)) {
      const start = at + 2;
      const asText = text[at - 1] === '\\' ? findWritten(text, start) : undefined;
      const label = asText ?? findAuthored(text, start);
      if (label === undefined) continue;
      const madeUp = (asText === undefined ? authored : written).get(label) ?? '';
      if (asText !== undefined) onWritten?.(madeUp);
      hidden += text.slice(from, start) + madeUp;
      from = start + label.length;
    }
    return hidden + text.slice(from);
  };
}

/**
 * The labels with a backslash that the footnotes of `source` have, of which `serialized` is
 * the text. One that cannot be told from another, or that the serializer does not write as
 * expected, is left as it is.
 */
export function footnoteLabels(source: string, serialized: string): FootnoteLabels {
  const defined = new Set([...source.matchAll(DEFINITION)].flatMap(([, label = '']) => (label.includes('\\') ? [label] : [])));
  if (defined.size === 0 || PRIVATE.test(source)) return AS_WRITTEN;
  const sameText = new Map<string, Set<string>>();
  for (const [, label = ''] of source.matchAll(CALL)) {
    const text = writtenLabel(label).toLowerCase();
    const same = sameText.get(text);
    if (same) same.add(label);
    else sameText.set(text, new Set([label]));
  }
  const alone = [...defined].filter((label) => sameText.get(writtenLabel(label).toLowerCase())?.size === 1).slice(0, MOST);
  /** Its letters stay in it: lines are paired by what they say. */
  const candidates = alone.map((label, index) => ({
    label,
    written: writtenLabel(label),
    madeUp: `${String.fromCharCode(FIRST + index)}${label.replace(/[^\p{L}\p{N}]/gu, '')}`,
  }));
  const found = new Set<string>();
  hider(new Map(), new Map(candidates.map(({ written, madeUp }) => [written, madeUp])), (madeUp) => found.add(madeUp))(serialized);
  const labels = candidates.filter(({ madeUp }) => found.has(madeUp));
  if (labels.length === 0) return AS_WRITTEN;
  const byStart = new Map(labels.map((one) => [one.madeUp[0], one]));
  return {
    hide: hider(new Map(labels.map(({ label, madeUp }) => [label, madeUp])), new Map(labels.map(({ written, madeUp }) => [written, madeUp]))),
    show: (text) =>
      text.replace(MADE_UP, (match, start: string, backslash: string) => {
        const one = byStart.get(start);
        return one ? `[^${backslash ? one.written : one.label}${backslash}]` : match;
      }),
    isTaken: (text) => PRIVATE.test(text),
  };
}
