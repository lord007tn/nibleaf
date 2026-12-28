/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
  it('shows the ::: markers of an admonition as text', () => {
    // Defect #1106: update the guide when this is fixed.
    const shown = texts(page('getting-started/01-installation.md'), 'p');
    for (const marker of [':::note', ':::tip[Use a lockfile]', ':::warning', ':::danger[Do not skip backups]', ':::'])
      expect(shown).toContain(marker);
    expect(shown).toContain('Keep your API key private.');
  });

  it('shows tabs without their labels', () => {
    // Defect #1107: update the guide when this is fixed.
    const root = page('getting-started/configuration.mdx');
    expect(texts(root, '[role=tab]')).toEqual(['Tab 1', 'Tab 2']);
    expect(texts(root, '[role=tabpanel]')).toEqual(['Run npm install.', 'Run pnpm install.']);
  });

  it('shows imports as text, and nothing for a custom component or a partial', () => {
    // Defect #1108: update the guide when this is fixed.
    const root = page('guides/webhooks.mdx');
    expect(root.textContent).toContain("import PlanTable from '@site/src/components/PlanTable';");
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

  it('shows a custom heading id as text and makes the id from the whole heading', () => {
    // Defect #1112: update the guide when this is fixed.
    const heading = page('guides/webhooks.mdx').querySelector('#custom-heading-custom-id');
    expect(heading?.textContent).toBe('Custom heading {#custom-id}');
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
