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
