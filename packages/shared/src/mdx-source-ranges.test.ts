import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { buildMdxTree, type MdxNode, parseMdxWithRanges, tokenizeMdx } from './mdx-tokens';
import { normalizePublicMarkdownContent, portablePublicMdxMarkdown } from './public-markdown-content';
import { MDX_BLOCK_TAGS, normalizeMdxBlocks } from './reader-markdown';
import { markdownCorpus } from './testing/markdown-corpus';

const names = new Set(MDX_BLOCK_TAGS.map((name) => name.toLowerCase()));

function check(source: string) {
  const bytes = Buffer.from(source);
  const { nodes, ranges } = parseMdxWithRanges(source, names);
  expect(nodes).toEqual(buildMdxTree(tokenizeMdx(source, names)));
  const visit = (node: MdxNode): string => {
    const range = ranges.get(node);
    if (!range) throw new Error('Missing child range');
    const raw = node.kind === 'element' ? node.raw + node.children.map(visit).join('') + node.closeRaw : node.value;
    expect(bytes.subarray(range.byteStart, range.byteEnd).toString()).toBe(raw);
    expect(source.slice(range.start, range.end)).toBe(raw);
    return source.slice(range.start, range.end);
  };
  return nodes.map(visit).join('');
}

it('locates repeated children, multiline tags, comments and code in the original UTF-8 page', () => {
  const source = 'عربي 🌱\r\n<Tabs>\r\n<Tab\n title="أ">x</Tab><Tab>x</Tab>{/* <Note/> */}\n~~~\n<Card/>\n~~~\n</Tabs>\r\n<Note/>🚀';
  expect(check(source)).toBe(source);
});

it('keeps reader and export output byte-identical when reading the Markdown corpus from source ranges', () => {
  for (const [name, source] of markdownCorpus(fileURLToPath(new URL('../../../', import.meta.url)))) {
    const restored = check(source);
    expect(restored, name).toBe(source);
    for (const render of [normalizeMdxBlocks, normalizePublicMarkdownContent, portablePublicMdxMarkdown]) {
      expect(render(restored), name).toBe(render(source));
    }
  }
}, 60_000);
