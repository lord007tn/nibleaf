/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import RichMarkdown from './markdown-rich';

/*
 * What readers see of pages imported from GitBook and ReadMe. Evidence for
 * docs/product/migrate-from-gitbook.mdx and docs/product/migrate-from-readme.mdx:
 * change the guides when an expectation here changes. The GitBook pages are the
 * import's own output, and the import changes only image addresses and videos in
 * ReadMe pages (apps/server/src/actions/importers/migration-guides.test.ts proves both).
 */
const FIXTURES = resolve(import.meta.dirname, '../../../server/src/actions/importers/fixtures');

const render = (content: string) => {
  const root = document.createElement('div');
  root.innerHTML = renderToStaticMarkup(createElement(RichMarkdown, { content, site: { projectId: 'acme', path: 'page' } }));
  return root;
};
const page = (file: string) =>
  render(
    readFileSync(resolve(FIXTURES, file), 'utf8')
      .replaceAll('\r\n', '\n')
      .replace(/^---\n[\s\S]*?\n---\n/, ''),
  );
const texts = (root: ParentNode, selector: string) => [...root.querySelectorAll(selector)].map((element) => element.textContent?.trim());
/** The color each callout is drawn in. */
const callouts = (root: ParentNode) =>
  [...root.querySelectorAll('[data-theme-component=callout]')].map((element) => /--theme-(\w+)/.exec(element.getAttribute('style') ?? '')?.[1]);

describe('imported GitBook pages in the reader', () => {
  const imported = (name: string) => page(`gitbook-space.imported/${name}.mdx`);

  it('shows hints, tabs, steps, code titles and captions', () => {
    const root = imported('install');
    expect(callouts(root)).toEqual(['info', 'danger']);
    expect(texts(root, '[role=tab]')).toEqual(['npm', 'Docker']);
    expect(root.textContent).toContain('Download the agent');
    expect(root.querySelector('pre code')?.getAttribute('data-title')).toBe('relay.yaml');
    expect(root.querySelector('img')?.getAttribute('alt')).toBe('Agent dashboard');
    expect(root.textContent).toContain('The dashboard');
  });

  it('shows the name of a variable, not its value', () => {
    // Defect #1141: update the guide when this is fixed.
    expect(texts(imported('install'), 'p')).toContain('The current version is space.vars.version.');
  });

  it('shows cards, buttons, expandable text, columns and updates', () => {
    const welcome = imported('welcome');
    expect([...welcome.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual(expect.arrayContaining(['/install', '/webhooks']));
    expect(welcome.textContent).toContain('Get started');
    const configure = imported('configure');
    for (const text of ['Where is the file?', 'Left.', 'Right.', '2026-12-01', 'Faster retries']) expect(configure.textContent).toContain(text);
  });

  it('plays a YouTube video, and shows any other embed as a link', () => {
    const root = imported('configure');
    expect(root.querySelector('[data-provider=youtube]')).not.toBeNull();
    expect(root.querySelector('[data-theme-component=embed-link]')?.getAttribute('href')).toBe('https://www.figma.com/file/abc/relay');
  });

  it('shows an API block as a card, with a link only when the block has an address', () => {
    const cards = [...imported('webhooks').querySelectorAll('[data-theme-component=card]')];
    expect(cards.map((card) => card.getAttribute('href'))).toEqual(['https://api.example.com/openapi.json', null]);
  });
});

// Defect #1147, and #1146 for text shown as code: update the guide when these are fixed.
describe('ReadMe pages in the reader, before the changes the guide asks for', () => {
  const exported = (file: string) => page(`readme-export/docs/${file}`);

  it('gives every callout the same color, and shows an emoji callout as a quote', () => {
    const root = exported('Getting Started/install.md');
    expect(callouts(root)).toEqual(['info']);
    expect(callouts(render('<Callout icon="🚧" theme="warn">\n  Careful.\n</Callout>'))).toEqual(['info']);
    expect(texts(root, 'blockquote')[0]).toContain('🚧 Keep the key private');
  });

  it('loses the name of a <<variable>>, and shows {user.name} as text', () => {
    expect(texts(exported('Getting Started/install.md'), 'p')).toContain('Your key is <> and you are {user.name}.');
  });

  it('shows code tabs one under the other, with their names', () => {
    const root = exported('Getting Started/install.md');
    expect(root.querySelector('[role=tab]')).toBeNull();
    expect([...root.querySelectorAll('pre code')].map((code) => code.getAttribute('data-title'))).toEqual(['npm', 'pnpm']);
  });

  it('shows an Image without its caption, and a doc: link as text', () => {
    const root = exported('Getting Started/install.md');
    expect(root.querySelector('img')?.getAttribute('alt')).toBe('Agent dashboard');
    expect(root.textContent).not.toContain('The dashboard');
    const links = [...root.querySelectorAll('a')].filter((link) => ['retries', 'create an event'].includes(link.textContent ?? ''));
    expect(links.map((link) => link.getAttribute('href'))).toEqual([null, null]);
  });

  it('shows the text inside tabs, cards and columns as paragraphs', () => {
    const root = exported('Getting Started/webhooks/index.md');
    expect(texts(root, '[role=tab]')).toEqual(['Node.js', 'Python']);
    const columns = exported('Guides/limits.md');
    expect(texts(root, 'p')).toEqual(expect.arrayContaining(['Use the SDK.', 'Use the client.', 'What happens on failure.', 'See the status page.']));
    expect(texts(columns, 'p')).toEqual(expect.arrayContaining(['Free: 60.', 'Pro: 600.']));
    expect([...root.querySelectorAll('pre'), ...columns.querySelectorAll('pre')]).toHaveLength(0);
  });

  it('keeps extra indentation relative to the first child, and leaves page code alone', () => {
    const root = render('    page code\n\n<Note>\n\n  First\n\n    Later\n\n      child code\n</Note>');
    expect(texts(root, 'p')).toEqual(['First', 'Later']);
    expect(texts(root, 'pre code')).toEqual(['page code', 'child code']);
  });

  it('reads mixed tabs and spaces by column, including nested cards and one-line components', () => {
    const root = render(
      '<Tabs>\n  <Tab title="SDK">\n \t## Install\n\n    - Download\n\n    <Card title="Setup">\n      **Run**\n    </Card>\n    <Tip>Done</Tip>\n  </Tab>\n</Tabs>',
    );
    expect(texts(root, 'h2')).toEqual(['Install']);
    expect(texts(root, 'li')).toEqual(['Download']);
    expect(texts(root, 'strong')).toEqual(['Run']);
    expect(texts(root, 'p')).toContain('Done');
    expect(root.querySelector('pre')).toBeNull();
  });

  it('removes only the nesting spaces from a fenced example in a tab', () => {
    const root = render('<Tabs>\n  <Tab title="SDK">\n    ~~~txt\n    <Note>\n      nested\n\n    </Note>\n    ~~~\n  </Tab>\n</Tabs>');
    expect(root.querySelector('pre code')?.textContent).toBe('<Note>\n  nested\n\n</Note>\n');
  });

  it('breaks tables, and shows the wrapping of an HTML block', () => {
    const root = exported('Getting Started/webhooks/retries.md');
    expect(texts(root, 'th, td')).toEqual(['Try', '1']);
    expect(texts(root, 'pre code').join()).toContain('<th>');
    expect(root.textContent).toContain('{`');
  });

  it('shows old blocks as text, and nothing for reusable content or an Embed', () => {
    const limits = exported('Guides/limits.md');
    expect(limits.textContent).toContain('[block:callout]');
    expect(limits.innerHTML).not.toContain('youtube');
    expect(exported('Getting Started/webhooks/index.md').innerHTML.toLowerCase()).not.toContain('supportnote');
  });
});

describe('ReadMe pages in the reader, changed as the guide says', () => {
  const prepared = (file: string) => page(`readme-prepared/docs/${file}`);

  it('shows callouts, code tabs and links', () => {
    const root = prepared('Getting Started/install.md');
    expect(callouts(root)).toEqual(['info', 'warning', 'danger']);
    expect(texts(root, '[role=tab]')).toEqual(['npm', 'pnpm']);
    expect(root.querySelector('a[href="/webhooks/retries#back-off"]')?.textContent).toBe('retries');
  });

  it('leaves a video address as a link when no import has converted it', () => {
    const limits = prepared('Guides/limits.md');
    expect(limits.querySelector('[data-provider]')).toBeNull();
    expect(limits.querySelector('a[href="https://www.youtube.com/watch?v=dQw4w9WgXcQ"]')).not.toBeNull();
  });

  it('shows tabs, cards, columns and tables', () => {
    const webhooks = prepared('Getting Started/webhooks/README.md');
    expect(webhooks.querySelector('pre')).toBeNull();
    expect(webhooks.querySelector('[role=tabpanel] strong')?.textContent).toBe('SDK');
    expect(webhooks.querySelector('[data-theme-component=card]')?.getAttribute('href')).toBe('/webhooks/retries');
    expect(prepared('Guides/limits.md').querySelector('pre')).toBeNull();
    expect(texts(prepared('Getting Started/webhooks/retries.md'), 'th, td')).toEqual(['Try', 'Wait', '1', '5s']);
  });
});

it('applies the same reader sanitization to indented and ordinary HTML inside a component', () => {
  const sample = '<b onclick="bad()">Label</b> <img src="/icon.png" onerror="bad()" />';
  const ordinary = render(`<Note>\n${sample}\n</Note>`);
  const indented = render(`<Note>\n    ${sample}\n</Note>`);
  expect(indented.innerHTML).toBe(ordinary.innerHTML);
  expect(indented.querySelector('b')?.textContent).toBe('Label');
  expect(indented.querySelector('[onclick], [onerror]')).toBeNull();
});
