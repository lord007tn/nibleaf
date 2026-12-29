import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { deriveTitle, MAX_IMPORT_FILES, parseFrontmatter, serializeGitPage } from './content';

describe('the import limits in the guides', () => {
  /** The introduction and the first two sections. */
  const topOf = (path: string) =>
    readFileSync(resolve(import.meta.dirname, '../../../../../docs', path), 'utf8')
      .split(/^## /m)
      .slice(0, 3)
      .join('')
      .replace(/\s+/g, ' ');

  it.each([
    ['product/migration.mdx', "Private repositories can't be imported yet.", 'new site'],
    ['product/migrate-from-gitbook.mdx', "Private repositories can't be imported yet.", 'new Nibleaf site'],
    ['ar/product/migration.mdx', 'لا يمكن استيراد المستودعات الخاصة بعد.', 'موقع جديد'],
    ['ar/product/migrate-from-gitbook.mdx', 'لا يمكن استيراد المستودعات الخاصة بعد.', 'موقع جديد'],
  ])('%s gives them near the top, with the number the importers enforce', (path, publicOnly, newSite) => {
    const top = topOf(path);
    expect([publicOnly, newSite, `${MAX_IMPORT_FILES} `].filter((fact) => !top.includes(fact))).toEqual([]);
  });
});

describe('what counts toward the limits in the guides', () => {
  it.each([
    ['product/migration.mdx', ['**GitBook:** 500 pages and groups', '**Ghost:** 500 published public posts and pages']],
    ['product/migrate-from-gitbook.mdx', ['500 pages and groups in one import', 'no `README.md` counts as a group']],
    ['ar/product/migration.mdx', ['**GitBook:** 500 من الصفحات والمجموعات', '**Ghost:** 500 من المنشورات والصفحات العامة المنشورة']],
    ['ar/product/migrate-from-gitbook.mdx', ['500 من الصفحات والمجموعات في الاستيراد الواحد', 'ليس فيه `README.md` مجموعةً']],
  ])('%s names what the importer counts', (path, facts) => {
    const guide = readFileSync(resolve(import.meta.dirname, '../../../../../docs', path), 'utf8').replace(/\s+/g, ' ');
    expect(facts.filter((fact) => !guide.includes(fact))).toEqual([]);
  });
});

describe('frontmatter round trip', () => {
  it('adds only active visibility flags in a stable order', () => {
    const page = { title: 'Intro', description: null, icon: null, content: 'Hello' };
    expect(serializeGitPage({ ...page, hidden: false, config: { seo: { noindex: false } } })).toBe('---\ntitle: "Intro"\n---\n\nHello');
    expect(serializeGitPage({ ...page, hidden: true, config: { seo: { noindex: true } } })).toBe(
      '---\ntitle: "Intro"\nhidden: true\nnoindex: true\n---\n\nHello',
    );
  });

  it('reads back exactly the title, description and icon it wrote', () => {
    const page = {
      title: 'Use "quotes", a \\ backslash: and colons',
      description: 'It\'s "fine" \\o/ — مرحبا',
      icon: 'book-open',
      content: '# Body\n',
    };
    const { meta, body } = parseFrontmatter(serializeGitPage(page));
    expect(meta).toMatchObject({ title: page.title, description: page.description, icon: page.icon });
    expect(body.trim()).toBe('# Body');
  });

  it('keeps a body that starts with an indented code block intact', () => {
    const content = '\n\n    npm install nibleaf\n\nThen run it.';
    const { body } = parseFrontmatter(serializeGitPage({ title: 'Install', description: null, icon: null, content }));
    expect(body).toBe('\n    npm install nibleaf\n\nThen run it.');
  });

  it('keeps reading frontmatter written by hand or by other tools', () => {
    const { meta } = parseFrontmatter(
      ['---', 'title: Plain title', "description: 'It''s single-quoted'", 'icon: "C:\\docs\\x"', 'sidebarTitle: "Not \\q JSON"', '---', 'Body'].join(
        '\n',
      ),
    );
    expect(meta).toEqual({ title: 'Plain title', description: "It's single-quoted", icon: 'C:\\docs\\x', sidebartitle: 'Not \\q JSON' });
  });
});

describe('deriveTitle', () => {
  it.each([
    ['an empty title', { title: '' }, 'Body.', 'untitled-2', ''],
    ['no title under an untitled-N file name', {}, 'Body.', 'untitled-3', ''],
    ['no title, but an H1', {}, '# Install\n\nBody.', 'untitled-3', 'Install'],
    ['an empty title, but an H1', { title: '' }, '# Install', 'untitled', 'Install'],
    ['no title under an ordinary file name', {}, 'Body.', 'getting-started', 'Getting Started'],
    ['a real title', { title: 'Setup' }, 'Body.', 'untitled', 'Setup'],
  ])('%s', (_case, meta: Record<string, string>, body, name, title) => {
    expect(deriveTitle(meta, body, name)).toBe(title);
  });
});
