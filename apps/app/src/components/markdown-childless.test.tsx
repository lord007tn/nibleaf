import { pageContentFacts } from '@nibleaf/shared/publish-checks';
import { readerHeadings } from '@nibleaf/shared/reader-headings';
import { parseHTML } from 'linkedom';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, expect, it } from 'vitest';
import { loadArticleRenderer } from '@/lib/reader-hydration-modules';
import { Markdown } from './markdown';
import RichMarkdown from './markdown-rich';

beforeAll(async () => {
  await loadArticleRenderer('<div>raw</div>\n\n$x$');
});

const render = (content: string) => parseHTML(renderToStaticMarkup(<Markdown content={content} />)).document;
const next = '\n\n## Next\n\nRead [Guide](/guide).';
const later = '<iframe src="https://example.com"></iframe>';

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

it('shows both files in order', () => {
  const tree = render('<FileTree>\n<File name="a.ts">\n<File name="b.ts">\n</FileTree>');
  expect([...tree.querySelectorAll('li')].map((item) => item.textContent)).toEqual(['a.ts', 'b.ts']);
});

it('shows the heading and link that search and publishing find after an isolated file', () => {
  const source = '<File name="a.ts">\n\n## Next\n\nRead [Guide](/guide).';
  const document = render(source);
  expect(document.querySelector('h2#next')?.textContent).toBe('Next');
  expect(readerHeadings(source)).toEqual([{ depth: 2, text: 'Next', id: 'next' }]);
  expect(document.querySelector('a[href="/guide"]')?.textContent).toBe('Guide');
  expect(pageContentFacts(source, false).links).toEqual(['/guide']);
});

it.each(['Icon', 'File'])('keeps the paragraph after a footnote and a %s', (tag) => {
  expect(render(`[^1]: fn\n<${tag} name="g">\n**b** more`).querySelector('strong')?.textContent).toBe('b');
});

it.each(['- n', '1. n', '> q'])('keeps the table after %s', (start) => {
  for (const tag of ['Icon', 'File']) {
    const source = `${start}\n<${tag} name="g">\n| a |\n|---|\n| c |`;
    expect(render(source).querySelector('td')?.textContent).toBe('c');
  }
});

it.each([
  ['w <File name="g">\n<Note>N</Note>', 'w g N'],
  ['w <File name="g">\n<Steps><Step>N</Step></Steps>', 'w g N'],
  ['w <File name="g">\n<FileTree><File name="f" /></FileTree>', 'w g f'],
  ['<Icon name="n">\n\ntext\n\n<File name="g">\n</Icon>\n\n## End\n\nTAIL [L](/l)', 'End TAIL L'],
  ['costs $5\n<File name="g">\nand $6', 'costs $5 g and $6'],
  ['costs $5 \n<File name="g">\n$x$', 'costs $5 g x'],
  ['> text\n<File name="g">', 'text g'],
  ['<File name="x"> rest', 'x'],
  ['a <Icon name="x"><File name="q"> b', 'a'],
  ['<Note>\n<File name="g">\n\n<Icon name="n">\n## End', 'g'],
  ['<iframe src="…" title="v"><Icon name="x"> rest', '<Icon name="x"> rest'],
  ['<iframe src="…" title="v">\n\n<Icon name="x"> rest', '<Icon name="x"> rest'],
  ['<iframe src="…" title="v"><File name="x"> rest', '<File name="x"> rest'],
  ['<iframe src="…" title="v">\n\n<File name="x"> rest', '<File name="x"> rest'],
  [`<iframe>\n\n<Icon name="note">${next}\n\n${later}`, '<Icon name="note"> Next Read Guide. example.com'],
  [`<iframe>\n\n<File name="a.ts">${next}\n\n${later}`, '<File name="a.ts"> Next Read Guide. example.com'],
  [
    '<video src="/v.mp4"><source src="/v.webm"></video>\n</File>\n<Icon name="n">\n\n```js\na\n```\n\n\n<File name="g">\n</Icon>\n\n\n\n| a | b |\n|--|--|\n| <iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe><Icon name="n">',
    'abVideoYouTube · Loads when you press play',
  ],
  [
    '<File name="f"><p></p><Icon name="n">\n\n<File name="f"></File>\n<File name="g">\n</Icon>\n</Step>\n</Steps>\n\n\n<File name="g">\n[L](/l)\n</Step>\n</Steps>\n\n\n\n- i ',
    'f g',
  ],
  [
    '$x$\n<File name="g">\n\n\n```js\na\n```\n\n\n<File name="g">\n</File>\n- j <Badge>z</Badge>`c`<Badge>z</Badge></Icon>\n</Step>\n</Steps>\n\n\n<File name="g">\n<Icon name="n">\n- j </File>\n\n<Note>N</Note>\n\n</File>',
    'x g jsa g - j z`c`z g N',
  ],
  [
    '<img src="/a.png"></Icon><b>x</b><File name="f"><Icon name="n">\n<File name="g">\n**b**<File name="f">\n</Step>\n</Steps>\n\n&amp</Icon></Icon><File name="f"><File name="f">\n<File name="g">\n',
    'xf bf &ampf',
  ],
])('preserves the visible text and headings in %s', (source, expected) => {
  const document = render(source);
  // KaTeX includes several copies of each formula for accessibility.
  for (const math of document.querySelectorAll('.katex')) math.replaceWith(math.querySelector('annotation')?.textContent ?? '');
  expect(document.querySelector('.typeset')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(expected);
  for (const heading of readerHeadings(source)) expect(document.getElementById(heading.id)?.textContent).toBe(heading.text);
});
