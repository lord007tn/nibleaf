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

it.each(['<svg><source>', '<svg><track>', '<svg><input value=x>text'])(
  'shows the heading and link that search and publishing find after %s',
  (start) => {
    const content = `${start}\n\n## Next\n\nRead [Guide](/guide).`;
    const document = render(content);
    expect(document.querySelector('.typeset > h2#next')?.textContent).toBe('Next');
    expect(readerHeadings(content)).toEqual([{ depth: 2, text: 'Next', id: 'next' }]);
    expect(document.querySelector('a[href="/guide"]')?.textContent).toBe('Guide');
    expect(pageContentFacts(content, false).links).toEqual(['/guide']);
  },
);

it.each(['<math><input>', '<svg><input>'])('assigns the explicit id after %s to both the page and its index', (start) => {
  const content = `## Intro ${start} rest {#custom}`;
  expect(render(content).querySelector('h2#custom')?.textContent).toBe('Intro  rest');
  expect(readerHeadings(content)).toEqual([{ depth: 2, text: 'Intro  rest', id: 'custom' }]);
});

it('checks a video source recovered from a foreign input', () => {
  const url = 'http://example.test/movie.mp4';
  const content = `<svg><video><input><source src="${url}"></video>`;
  expect(render(content).querySelector('video > source')).not.toBeNull();
  expect(pageContentFacts(content, false).insecureVideos).toEqual([url]);
});

it.each(['input value=x', 'source', 'track', 'br', 'hr', 'img'])('renders text after a foreign <%s>', (tag) => {
  const content = `<svg><${tag}>text`;
  const name = tag === 'input value=x' ? 'input' : tag;
  const document = parseHTML(renderToStaticMarkup(<RichMarkdown content={content} />)).document;
  expect(document.querySelector(name)?.nextSibling?.textContent).toBe('text');
  expect(render(content).querySelector(name)).not.toBeNull();
});
