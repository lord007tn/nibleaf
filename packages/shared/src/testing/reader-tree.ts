import type { Nodes, Root } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { normalizeMdxBlocks } from '../reader-markdown';

/*
 * What the published reader's parser makes of a page: its own normalization, then
 * CommonMark and GFM, footnotes included. For tests that change how a page is written
 * and must not change what readers see. Test-only.
 */

const reader = unified().use(remarkParse).use(remarkGfm).freeze();

export const readerTree = (markdown: string): Root => reader.parse(normalizeMdxBlocks(markdown));

/** Every node of a tree, in document order. */
export function* readerNodes(node: Nodes): Generator<Nodes> {
  yield node;
  if ('children' in node) for (const child of node.children) yield* readerNodes(child);
}

/** Each top-level block, without where it is on the page, to compare two pages. */
export const readerBlocks = (markdown: string): string[] =>
  readerTree(markdown).children.map((block) => JSON.stringify(block, (key, value) => (key === 'position' ? undefined : value)));

const FOOTNOTE_MARKER = /\[?\^[^\]\s]+\]?:?/g;

/** How often each word is shown to readers, single letters aside. A footnote is shown only when text that is itself shown calls it. */
const readerWords = (markdown: string): Map<string, number> => {
  const { children } = readerTree(markdown);
  const footnotes = new Map<string, Nodes>();
  for (const node of children.flatMap((block) => [...readerNodes(block)]))
    if (node.type === 'footnoteDefinition' && !footnotes.has(node.identifier)) footnotes.set(node.identifier, node);
  const words = new Map<string, number>();
  const shown: Nodes[] = [...children].filter(({ type }) => type !== 'footnoteDefinition');
  const show = (node: Nodes) => {
    if (node.type === 'footnoteReference') {
      const footnote = footnotes.get(node.identifier);
      footnotes.delete(node.identifier);
      if (footnote) shown.push(footnote);
    } else if ('value' in node || node.type === 'image' || node.type === 'imageReference') {
      const text = 'value' in node ? (node.type === 'html' ? node.value.replace(/<[^>]*>/g, ' ') : node.value) : (node.alt ?? '');
      for (const [word] of text.replace(FOOTNOTE_MARKER, ' ').matchAll(/[\p{L}\p{N}]{2,}/gu)) words.set(word, (words.get(word) ?? 0) + 1);
    }
    if ('children' in node) for (const child of node.children) if (child.type !== 'footnoteDefinition') show(child);
  };
  for (const node of shown) show(node);
  return words;
};

/** The words readers are shown on every page of `before`, and less often on `after`. */
export const lostReaderWords = (before: readonly string[], after: string): string[] => {
  const left = readerWords(after);
  const [first, ...rest] = before.map(readerWords);
  return [...(first ?? [])]
    .filter(([word, count]) => Math.min(count, ...rest.map((words) => words.get(word) ?? 0)) > (left.get(word) ?? 0))
    .map(([word]) => word);
};
