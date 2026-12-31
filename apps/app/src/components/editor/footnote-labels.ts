/*
 * A footnote's label can hold a backslash: `[^a\]b]`. The serializer writes the text the
 * editor has for it, `[^a]b]`, with backslashes of its own: `\[^a\]b\]`. So the two cannot
 * be matched as the labels they are, and nothing says how the author wrote it. While a save
 * is put together (source-splice.ts), each such label is one made-up label in both, with no
 * backslash in it. The page gets the author's back, or the serializer's where it is text.
 */

import { labelKey } from './footnote-source';

/** Unicode's private use characters: one the page does not have starts each made-up label. */
const PRIVATE = /[\uE000-\uF8FF]/g;
const [FIRST, LAST] = [0xe0_00, 0xf8_ff];
const MADE_UP = /\[\^([\uE000-\uF8FF])[\p{L}\p{N}]*(\\?)\]/gu;
/** A longer label is none to published readers (CommonMark). It also bounds how far one is looked for. */
const LONGEST = 999;

export interface FootnoteLabels {
  /** A text with the made-up labels in place of the author's and the serializer's. */
  hide(text: string): string;
  /** That text as it is saved. */
  show(text: string): string;
  /** Whether a text has a character a made-up label starts with, so that it cannot be told from one. */
  isTaken(text: string): boolean;
}

/** Every label as it is: a footnote whose label has a backslash is then not known in an edited block. */
export const LABELS_AS_WRITTEN: FootnoteLabels = { hide: (text) => text, show: (text) => text, isTaken: () => false };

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

/**
 * The footnote labels in a source, and whether each opens a footnote. One pass: where a
 * label has no end, neither has one that opens inside it, so reading goes on after both.
 */
function labelsIn(source: string): Array<{ label: string; isDefinition: boolean }> {
  const found: Array<{ label: string; isDefinition: boolean }> = [];
  let at = source.indexOf('[^');
  while (at >= 0) {
    let end = at + 2;
    while (end < source.length && !/[[\]\s]/.test(source[end] ?? '')) end += source[end] === '\\' ? 2 : 1;
    if (source[end] === ']' && end > at + 2 && end - at - 2 <= LONGEST) {
      const indent = source.slice(Math.max(0, at - 4), at);
      const isFirst = /(?:^|\n) {0,3}$/.test(at < 4 ? `\n${indent}` : indent);
      found.push({ label: source.slice(at + 2, end), isDefinition: isFirst && source[end + 1] === ':' });
    }
    at = source.indexOf('[^', end);
  }
  return found;
}

/** Labels by their characters, to find the longest one a text says at a place without reading past it. */
interface LabelTree {
  next: Map<string, LabelTree>;
  madeUp?: string;
}
function treeOf(labels: Iterable<readonly [label: string, madeUp: string]>): LabelTree {
  const root: LabelTree = { next: new Map() };
  for (const [label, madeUp] of labels) {
    let node = root;
    for (let at = 0; at < label.length; at++) {
      const character = label[at] ?? '';
      const next = node.next.get(character) ?? { next: new Map() };
      node.next.set(character, next);
      node = next;
    }
    node.madeUp = madeUp;
  }
  return root;
}
function findLabel(root: LabelTree, text: string, start: number, end: string): { madeUp: string; to: number } | undefined {
  let found: { madeUp: string; to: number } | undefined;
  let node = root.next.get(text[start] ?? '');
  for (let to = start + 1; node; to++) {
    if (node.madeUp !== undefined && text.startsWith(end, to)) found = { madeUp: node.madeUp, to };
    node = node.next.get(text[to] ?? '');
  }
  return found;
}

function hider(authored: LabelTree, written: LabelTree, onWritten?: (madeUp: string) => void): (text: string) => string {
  return (text) => {
    let hidden = '';
    let from = 0;
    let at = text.indexOf('[^');
    while (at >= 0) {
      const start = at + 2;
      const asText = text[at - 1] === '\\' ? findLabel(written, text, start, '\\]') : undefined;
      const label = asText ?? findLabel(authored, text, start, ']');
      if (asText) onWritten?.(asText.madeUp);
      if (label) {
        hidden += text.slice(from, start) + label.madeUp;
        from = label.to;
      }
      // What is in a label is no other one.
      at = text.indexOf('[^', label?.to ?? start);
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
  const all = labelsIn(source);
  const defined = new Set(all.flatMap(({ label, isDefinition }) => (isDefinition && label.includes('\\') ? [label] : [])));
  if (defined.size === 0) return LABELS_AS_WRITTEN;
  const sameText = new Map<string, Set<string>>();
  for (const { label } of all) {
    const text = labelKey(writtenLabel(label));
    const same = sameText.get(text);
    if (same) same.add(label);
    else sameText.set(text, new Set([label]));
  }
  const onPage = new Set(`${source}${serialized}`.match(PRIVATE));
  let code = FIRST;
  const candidates: Array<{ label: string; written: string; madeUp: string }> = [];
  for (const label of defined) {
    const written = writtenLabel(label);
    if (sameText.get(labelKey(written))?.size !== 1) continue;
    while (onPage.has(String.fromCharCode(code))) code++;
    if (code > LAST) break;
    // Its letters stay in it: lines are paired by what they say.
    candidates.push({ label, written, madeUp: `${String.fromCharCode(code++)}${label.replace(/[^\p{L}\p{N}]/gu, '')}` });
  }
  const found = new Set<string>();
  hider(treeOf([]), treeOf(candidates.map(({ written, madeUp }) => [written, madeUp])), (madeUp) => found.add(madeUp))(serialized);
  const labels = candidates.filter(({ madeUp }) => found.has(madeUp));
  if (labels.length === 0) return LABELS_AS_WRITTEN;
  const byStart = new Map(labels.map((one) => [one.madeUp[0], one]));
  return {
    hide: hider(treeOf(labels.map(({ label, madeUp }) => [label, madeUp])), treeOf(labels.map(({ written, madeUp }) => [written, madeUp]))),
    show: (text) =>
      text.replace(MADE_UP, (match, start: string, backslash: string) => {
        const one = byStart.get(start);
        return one ? `[^${backslash ? one.written : one.label}${backslash}]` : match;
      }),
    isTaken: (text) => (text.match(PRIVATE) ?? []).some((character) => byStart.has(character)),
  };
}
