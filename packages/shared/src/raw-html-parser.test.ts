import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';
import { describe, expect, it } from 'vitest';
import { pageContentFacts } from './publish-checks';
import { readerRenderedCallouts } from './reader-callouts';
import { readerHeadings } from './reader-headings';
import { normalizeMdxBlocks } from './reader-markdown';
import { readerSanitizeSchema } from './reader-sanitize';

/*
 * Raw HTML in Markdown goes through rehype-raw > hast-util-raw 9.1.0, which we run on
 * parse5 8.1.1 with patches/hast-util-raw@9.1.0.patch: 7.x is vulnerable to
 * GHSA-wp8c-jm64-5g84, and hast-util-raw 9.2.2 changes code blocks (#1061). Without
 * the patch, parse5 8 loses the text at the end of each raw HTML fragment.
 * patches/entities@9.0.0.patch keeps parse5 7's answer to where a character reference ends.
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

describe('the patched raw HTML parser', () => {
  /** The name and version of the package that `from` loads as `name`. */
  const resolve = (name: string, from: string) => {
    const file = createRequire(from).resolve(name);
    for (let folder = dirname(file); folder !== dirname(folder); folder = dirname(folder)) {
      try {
        const manifest = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as { name?: string; version: string };
        if (manifest.name === name.split('/')[0]) return { file, version: manifest.version };
      } catch {
        // No manifest here: look one folder up.
      }
    }
    throw new Error(`no package.json for ${name}`);
  };

  // Both patches use private parts of these packages. For another version, compare the
  // rendered pages with the version before, then change the patches and these numbers.
  it('runs on the versions its patches were written for', () => {
    const raw = resolve('hast-util-raw', resolve('rehype-raw', import.meta.url).file);
    const parser = resolve('parse5', raw.file);
    const entities = resolve('entities/decode', parser.file);
    expect({ raw: raw.version, parser: parser.version, entities: entities.version }).toEqual({ raw: '9.1.0', parser: '8.1.1', entities: '9.0.0' });
  });
});

describe('raw HTML fragments on parse5 8', () => {
  it.each([
    ['text after the last tag', '<div>hi</div>\nlast words', '<div>hi</div>\nlast words'],
    ['text before generated content', '<div>before\n\n**bold**\n\n</div>', '<div>before\n<p><strong>bold</strong></p>\n</div>'],
    ['an ampersand in the last word', '<p>Q&foo', '<p>Q&foo</p>'],
    ['a reference inside the last word', '<p>Q&amptext', '<p>Q&text</p>'],
    ['a reference with a semicolon', '<p>A &amp;', '<p>A &</p>'],
  ])('keeps %s', (_name, content, expected) => {
    expect(render(content)).toBe(expected);
  });

  it.each([
    ['<p>Q&', '<p>Q&</p>'],
    ['<p>&noti', '<p>¬i</p>'],
    ['<p>&#x41', '<p>A</p>'],
    ['<p>Q&fo', '<p>Q&fo</p>'],
    ['<p>A &amp', '<p>A &</p>'],
    ['<p>A &#65\n\nB', '<p>A A\n</p><p>B</p>'],
  ])('resolves a reference at the end of a fragment: %j', (content, expected) => {
    expect(render(content)).toBe(expected);
  });

  it.each(['<span title="AT&T', '<span title=AT&T', '<!-- AT&T', '<script>AT&T'])('keeps %s out of visible text', (tail) => {
    expect(readerHeadings(`<h2>Before ${tail}`)[0]?.text).toBe('Before');
  });

  it('keeps the following callout at its original offset', () => {
    const lines = ['<div>AT&T', '', '</div>', '', '<Note>Read this</Note>'];
    expect(readerRenderedCallouts(lines.join('\n'), lines, [{ line: 4, name: 'Note' }])).toEqual(new Set([4]));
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
