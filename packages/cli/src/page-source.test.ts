import { expect, it } from 'vitest';
import * as importer from '../../../apps/server/src/actions/importers/content';
import { deriveTitle, parseFrontmatter } from './page-source';

it.each([
  '---\ntitle: "Quoted \\"title\\""\ndescription: \'It\'\'s here\'\n---\n\n# Heading\n\nBody',
  '---\r\ntitle: صدّر توثيقك\r\nsidebarTitle: تصدير\r\n---\r\nنص',
  '---\nsidebarTitle: Short\n---\nBody',
  '---\ntitle: "C:\\docs"\n---\nBody',
  '---\ntitle:\n---\nBody',
  '# Only a heading\n\nBody',
  'No heading',
  '---\nnot closed',
  '',
])('reads a page like an import does: %j', (raw) => {
  const page = parseFrontmatter(raw);
  expect(page).toEqual(importer.parseFrontmatter(raw));
  for (const name of ['getting-started', 'untitled-2', 'دليل', '---']) {
    expect(deriveTitle(page.meta, page.body, name)).toBe(importer.deriveTitle(page.meta, page.body, name));
  }
});
