import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';
import { describe, expect, it } from 'vitest';
import { pageContentFacts } from './publish-checks';
import { readerHeadings } from './reader-headings';
import { normalizeMdxBlocks } from './reader-markdown';
import { readerSanitizeSchema } from './reader-sanitize';

/*
 * Raw HTML in Markdown goes through rehype-raw > hast-util-raw 9.1.0, which we run on
 * parse5 8.1.1 with patches/hast-util-raw@9.1.0.patch: 7.x is vulnerable to
 * GHSA-wp8c-jm64-5g84, and hast-util-raw 9.2.2 changes code blocks (#1061). Without
 * the patch, parse5 8 loses the text at the end of each raw HTML fragment.
 */

type Hast = { type: string; tagName?: string; value?: string; children?: Hast[] };

/** The reader's rich pipeline up to and including the sanitizer. What React shows of it is
 * tested in apps/app/src/components/markdown-foreign-html.test.ts. */
const reader = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeRaw)
  .use(rehypeSanitize, readerSanitizeSchema);
const outline = (node: Hast): string => {
  if (node.type === 'text') return node.value ?? '';
  const inner = (node.children ?? []).map(outline).join('');
  return node.tagName ? `<${node.tagName}>${inner}</${node.tagName}>` : inner;
};
const render = (content: string): string => outline(reader.runSync(reader.parse(normalizeMdxBlocks(content))) as unknown as Hast);

describe('raw HTML with unpaired surrogates (GHSA-wp8c-jm64-5g84)', () => {
  const LOW = '\udc00';

  it.each([
    ['two low', LOW.repeat(2)],
    ['many low', LOW.repeat(9)],
    ['a high alone', '\ud83d'],
    ['a pair and a low', `\u{1f600}${LOW}`],
  ])('reads the links and headings around %s', (_name, value) => {
    const content = `<p title="${value}">${value} <a href="/before">Before</a></p>\n\n<h2>Setup ${value}</h2>\n\n[After](/after)`;
    expect(pageContentFacts(content, false).links).toEqual(['/before', '/after']);
    expect(readerHeadings(content).map(({ depth, text }) => ({ depth, text }))).toEqual([{ depth: 2, text: `Setup ${value}` }]);
  });

  it('keeps ordinary surrogate pairs', () => {
    expect(render('<p>\u{1f600}\u{1f601}</p>')).toBe('<p>\u{1f600}\u{1f601}</p>');
  });
});

describe('raw HTML fragments on parse5 8', () => {
  it.each([
    ['text after the last tag', '<div>hi</div>\nlast words', '<div>hi</div>\nlast words'],
    ['text before generated content', '<div>before\n\n**bold**\n\n</div>', '<div>before\n<p><strong>bold</strong></p>\n</div>'],
    ['an ampersand in the last word', '<p>Q&foo', '<p>Q&foo</p>'],
    ['the start of a reference', '<p>Q&fo', '<p>Q&fo</p>'],
    ['a reference with no semicolon', '<p>A &amp', '<p>A &</p>'],
  ])('keeps %s', (_name, content, expected) => {
    expect(render(content)).toBe(expected);
  });

  it('reads what follows a reference in an unclosed title as HTML', () => {
    expect(render('<title>&#65\n\n<b>x</b> [Guide](/guide)')).toContain('A\nx <a>Guide</a>');
  });

  // CommonMark starts every raw HTML node at a `<` and ends an inline one at a `>`, so no
  // reference is split between two of them, however the page is written.
  it.each([
    '<p>a&am\n\np; b</p>',
    'x <b>a&am</b><i>p; b</i>',
    'a&am<b>p; b</b>',
    '- <b>a&am</b>\n- <i>p;</i>',
    '> <div>a&am\n\n<b>p; b</b>',
    '<!-- &am --><b>p;</b>',
  ])('starts every raw HTML node at a tag: %j', (content) => {
    const starts: string[] = [];
    const visit = (node: Hast) => {
      if (node.type === 'raw') starts.push((node.value ?? '').trimStart().charAt(0));
      for (const child of node.children ?? []) visit(child);
    };
    const markdown = unified().use(remarkParse).use(remarkGfm).use(remarkRehype, { allowDangerousHtml: true });
    visit(markdown.runSync(markdown.parse(normalizeMdxBlocks(content))) as unknown as Hast);
    expect(starts.length).toBeGreaterThan(0);
    expect(new Set(starts)).toEqual(new Set(['<']));
  });

  it('keeps the blank line at the start of a code block', () => {
    expect(render('<div>Before you start</div>\n\n```yaml\n\nkey: value\n```')).toContain('<pre><code>\nkey: value\n</code></pre>');
  });
});
