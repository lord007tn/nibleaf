import { pageContentFacts } from '@nibleaf/shared/publish-checks';
import { readerHeadings } from '@nibleaf/shared/reader-headings';
import { parseHTML } from 'linkedom';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, expect, it } from 'vitest';
import { loadArticleRenderer } from '@/lib/reader-hydration-modules';
import { Markdown } from './markdown';
import RichMarkdown from './markdown-rich';

beforeAll(async () => {
  await loadArticleRenderer('<div>raw</div>');
});

const render = (content: string) => parseHTML(renderToStaticMarkup(<Markdown content={content} />)).document;

it.each([
  ['<div>AT&T\n\nNext\n\n</div>', 'AT&T\nNext'],
  ['<div>R&D\n\nNext\n\n</div>', 'R&D\nNext'],
  ['<p>A &amp', 'A &'],
  ['<p>&copy\n\nNext', '©\nNext'],
])('keeps the last word or character of %j', (content, expected) => {
  expect(render(content).querySelector('.typeset')?.textContent?.trim()).toBe(expected);
});

it.each([
  ['AT&T', 'AT&T'],
  ['R&D', 'R&D'],
  ['A &amp', 'A &'],
  ['&copy', '©'],
])('indexes the displayed heading and following link after %s', (source, text) => {
  const content = `<h2>${source}\n\n</h2>\n\n[Guide](/guide)`;
  const document = render(content);
  const heading = document.querySelector('h2');
  expect(heading?.textContent?.trim()).toBe(text);
  expect(readerHeadings(content)).toEqual([{ depth: 2, text, id: heading?.id }]);
  expect(document.querySelector('a[href="/guide"]')?.textContent).toBe('Guide');
  expect(pageContentFacts(content, false).links).toEqual(['/guide']);
});

// Render directly so a Suspense fallback cannot hide a failure in the rich renderer.
it.each(['<svg><input>', '<math><input>', '<svg><source>', '<math><track>'])('keeps rendering %s at the fragment boundary', (tags) => {
  expect(renderToStaticMarkup(<RichMarkdown content={`<div>Before${tags}&amp`} />)).toContain('Before');
});
