/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readerSections } from '@nibleaf/shared/reader-headings';
import { normalizeMdxBlocks } from '@nibleaf/shared/reader-markdown';
import { extractHeadings } from '@nibleaf/shared/site';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import RichMarkdown from './markdown-rich';

/*
 * What readers see of Docusaurus syntax, which an import leaves as written
 * (apps/server/src/actions/importers/docusaurus.test.ts proves that part, on
 * the same fixture). Evidence for docs/product/migrate-from-docusaurus.mdx:
 * change the guide when an expectation here changes.
 */
const FIXTURE = resolve(import.meta.dirname, '../../../server/src/actions/importers/fixtures/docusaurus-site/docs');

const render = (content: string, path = 'page') => {
  const root = document.createElement('div');
  root.innerHTML = renderToStaticMarkup(createElement(RichMarkdown, { content, site: { projectId: 'acme', path } }));
  return root;
};
const page = (file: string) =>
  render(
    readFileSync(resolve(FIXTURE, file), 'utf8')
      .replaceAll('\r\n', '\n')
      .replace(/^---\n[\s\S]*?\n---\n/, ''),
    file.replace(/\.mdx?$/, ''),
  );
const texts = (root: ParentNode, selector: string) => [...root.querySelectorAll(selector)].map((element) => element.textContent?.trim());

describe('Docusaurus pages in the reader', () => {
  it('shows titled callouts and keeps body formatting', () => {
    const root = page('getting-started/01-installation.md');
    expect(texts(root, '[role=note]')).toHaveLength(4);
    expect(root.textContent).not.toContain(':::');
    expect(texts(root, 'strong')).toEqual(['Use a lockfile', 'API key', 'Do not skip backups']);
  });

  it('nests info and caution and leaves unclosed markers alone', () => {
    const root = render('::::info Outer\n:::caution[Inside]\nBody\n:::\n::::\n\n:::note\nUnclosed');
    expect(texts(root, '[role=note] [role=note] strong')).toEqual(['Inside']);
    expect(root.querySelector('strong')?.textContent).toBe('Outer');
    expect(root.textContent).toContain(':::note');
  });

  it('keeps code, escaped ids and prose', () => {
    const code = ":::note\n## Code {#x}\nimport A from 'b'\n:::";
    const root = render(`~~~\n${code}\n~~~\n\n## Literal \\{#x}\n\n## Example \`{#x}\`\n\nimport a file from your computer.`);
    expect(texts(root, 'pre')).toEqual([code]);
    expect(texts(root, 'h2')).toEqual(['Literal {#x}', 'Example {#x}']);
    expect(root.textContent).toContain('import a file from your computer.');
  });

  it('hides module declarations', () => {
    expect(render("import {a} from './a'\nexport const x = 2;\n\nHello").textContent).toBe('Hello');
  });

  it.each([
    ['defaultValue="b"', ''],
    ['', 'default'],
  ])('uses static defaults and label fallbacks %s', (attribute, selected) => {
    const root = render(
      '<Tabs ' +
        attribute +
        '>\n<TabItem value="a" label="First">\nA\n</TabItem>\n<TabItem value="b" label={name} ' +
        selected +
        '>\nB\n</TabItem>\n<TabItem>\nC\n</TabItem>\n</Tabs>',
    );
    expect(texts(root, '[role=tab]')).toEqual(['First', 'b', 'Tab 3']);
    expect(texts(root, '[aria-selected=true]')).toEqual(['b']);
  });

  it('keeps compact tabs and quoted labels intact', () => {
    const root = render('<Tabs><TabItem value="x" label="A &amp; B">One</TabItem><TabItem value="y">Two</TabItem></Tabs>');
    expect(texts(root, '[role=tab]')).toEqual(['A & B', 'y']);
    expect(texts(root, '[role=tabpanel]')).toEqual(['One', 'Two']);
  });

  it('reads multiline tab attributes and ignores groupId', () => {
    const root = render(
      '<Tabs\n groupId="lang"\n defaultValue="js">\n<TabItem value="ts">TS</TabItem>\n<TabItem\n value="js"\n label="JavaScript">\nJS\n</TabItem>\n</Tabs>',
    );
    expect(texts(root, '[aria-selected=true]')).toEqual(['JavaScript']);
  });

  it('shows labelled tabs', () => {
    const root = page('getting-started/configuration.mdx');
    expect(texts(root, '[role=tab]')).toEqual(['npm', 'pnpm']);
    expect(texts(root, '[role=tabpanel]')).toEqual(['Run npm install.', 'Run pnpm install.']);
  });

  it('hides imports and never expands a custom component or a partial', () => {
    const root = page('guides/webhooks.mdx');
    expect(root.textContent).not.toContain('import');
    expect(root.querySelector('plantable, support')).toBeNull();
    expect(texts(root, 'p').join()).not.toContain('Your plan');
    expect(root.textContent).not.toContain('Write to support');
  });

  it('keeps a code title, and drops highlighting and line numbers', () => {
    const root = page('getting-started/configuration.mdx');
    const [first, second, third] = root.querySelectorAll('pre code');
    expect(first?.getAttribute('data-title')).toBe('relay.config.js');
    expect(first?.textContent).toBe('export default {\n  retries: 3,\n};\n');
    expect(second?.textContent).toContain('// highlight-next-line');
    // On its own, showLineNumbers is read as the title.
    expect(third?.getAttribute('data-title')).toBe('showLineNumbers');
  });

  it('uses the same ids in the article, outline, search sections and links', () => {
    expect(page('guides/webhooks.mdx').querySelector('#custom-id')?.textContent).toBe('Custom heading');
    const source = '## Set up {#install}\n\n## Again {#install}\n\n[Here](#install) [There](other#install)';
    const root = render(source);
    const ids = ['install', 'install-1'];
    expect([...root.querySelectorAll('h2')].map((h) => h.id)).toEqual(ids);
    expect(extractHeadings(source).map((h) => h.id)).toEqual(ids);
    expect(readerSections(source).map((h) => h.id)).toEqual(ids);
    expect(root.querySelector('p a[href="#install"]')).toBeTruthy();
    expect(root.querySelector('p a[href$="other#install"]')).toBeTruthy();
  });

  it('leaves image addresses as written', () => {
    // Defect #1109: update the guide when this is fixed.
    expect(page('intro.md').querySelector('img')?.getAttribute('src')).toBe('/img/architecture.png');
    expect(page('guides/webhooks.mdx').querySelector('img')?.getAttribute('src')).toBe('./images/delivery.png');
  });

  it('shows what the guide says to write instead', () => {
    const root = render(
      '<Warning>\n\n**Before you upgrade**\n\nBack up.\n\n</Warning>\n\n<Tabs>\n  <Tab title="npm">\n\n  Run it.\n\n  </Tab>\n  <Tab title="pnpm">\n\n  Run it.\n\n  </Tab>\n</Tabs>',
    );
    expect(texts(root, '[role=tab]')).toEqual(['npm', 'pnpm']);
    expect(root.textContent).toContain('Before you upgrade');
    expect(root.textContent).not.toContain('Warning>');
  });
});

it('scans a long page of unmatched colon markers in bounded time', () => {
  const source = ':::note X\n'.repeat(20_000);
  const start = performance.now();
  expect(normalizeMdxBlocks(source)).toBe(source);
  expect(performance.now() - start).toBeLessThan(3000);
});

it('keeps module-like prose after long runs of whitespace', () => {
  const gap = '\t'.repeat(50_000);
  const prose = ["import A from 'pkg'", 'export {A}'].map((line) => `${line + gap}is an example.`).join('\n\n');
  expect(normalizeMdxBlocks(prose)).toBe(prose);
});

it('reserves explicit anchors before generating any and keeps Svelte headings', () => {
  const source = '## Install\n\n## Windows {#install}\n\n## Arabic {#تَثبيت}\n\n## Using {#each}';
  const root = render(source);
  expect(texts(root, 'h2')).toEqual(['Install', 'Windows', 'Arabic', 'Using {#each}']);
  const ids = ['install-1', 'install', 'تَثبيت', 'using-each'];
  expect([...root.querySelectorAll('h2')].map((h) => h.id)).toEqual(ids);
  expect(extractHeadings(source).map((h) => h.id)).toEqual(ids);
  expect(readerSections(source).map((h) => h.id)).toEqual(ids);
});
it('reads static values without executing expressions', () => {
  const root = render(
    '<Tabs defaultValue="b" values={[{label: "A", value: "a"}, {value:"b",label:"B"}]}>\n<TabItem value="a">One</TabItem>\n<TabItem value="b">Two</TabItem>\n</Tabs>',
  );
  expect(texts(root, '[role=tab]')).toEqual(['A', 'B']);
  expect(texts(root, '[aria-selected=true]')).toEqual(['B']);
});
it('bounds dotted names on malformed lines', () => {
  const source = `<${'A.'.repeat(99_999)}<`;
  const start = performance.now();
  expect(normalizeMdxBlocks(source)).toBe(source);
  expect(performance.now() - start).toBeLessThan(3000);
}, 30_000);

it('keeps tab panels separate beside comments', () => {
  const root = render(
    '<Tabs>\n<TabItem value="npm" label="npm">\n\nnpm i\n\n</TabItem> {/* npm */}\n<TabItem value="pnpm" label="pnpm">\n\npnpm i\n\n</TabItem> {/* pnpm */}\n</Tabs>',
  );
  expect(texts(root, '[role=tab]')).toEqual(['npm', 'pnpm']);
  expect(texts(root, '[role=tabpanel]')).toEqual(['npm i', 'pnpm i']);
});
