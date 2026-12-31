import type { Root } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { normalizeMdxBlocks } from './reader-markdown';

/*
 * What the published reader's parser makes of a page: its own normalization, then
 * CommonMark and GFM, footnotes included.
 */

const reader = unified().use(remarkParse).use(remarkGfm).freeze();

/** Block positions in the original source, before reader normalization. */
export const authoredBlocks = (markdown: string) => reader.parse(markdown).children;

export const readerTree = (markdown: string): Root => reader.parse(normalizeMdxBlocks(markdown));

/** Each top-level block, without where it is on the page, to compare two pages. */
export const readerBlocks = (markdown: string): string[] =>
  readerTree(markdown).children.map((block) => JSON.stringify(block, (key, value) => (key === 'position' ? undefined : value)));
