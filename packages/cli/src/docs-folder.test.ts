import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DOCS_FOLDER_LIMITS, loadDocsFolder } from './docs-folder';
import { readNavigation } from './navigation';

let root: string;
let docs: string;

const write = (files: Record<string, string>, folder = docs) => {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), content);
  }
};
const navigation = (value: unknown) => JSON.stringify({ navigation: value });
const paths = async (...args: Parameters<typeof loadDocsFolder>) =>
  (await loadDocsFolder(...args)).languages.map(({ code, pages }) => [code, pages.map((page) => page.path).sort()]);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'nibleaf-cli-'));
  docs = join(root, 'docs');
  mkdirSync(docs);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('a folder without navigation', () => {
  it('reads every Markdown page and skips what is not a page', async () => {
    write({
      'index.md': '# Home',
      'guides/install.mdx': '---\ntitle: Install\ndescription: Set up\n---\nBody',
      'guides/install.md': 'older copy',
      'SUMMARY.md': '# Contents',
      'notes.txt': 'no',
      '.git/hidden.md': 'no',
      'node_modules/pkg/readme.md': 'no',
    });
    const { languages, warnings } = await loadDocsFolder(docs);
    expect(warnings).toEqual([]);
    expect(languages).toHaveLength(1);
    expect(languages[0]?.pages.find((page) => page.path === 'guides/install')).toMatchObject({
      title: 'Install',
      description: 'Set up',
      content: 'Body',
    });
    expect(languages[0]?.pages.map((page) => page.path).sort()).toEqual(['guides/install', 'index']);
  });

  it('keeps component tags, and orders pages by file path', async () => {
    const accordion = '<Accordion title="Reset">\n  Text\n</Accordion>';
    write({ 'b.md': accordion, 'a/z.md': '', 'a-1.md': '', 'a.md': '' });
    const pages = (await loadDocsFolder(docs)).languages[0]?.pages ?? [];
    expect(pages.map((page) => page.path)).toEqual(['a-1', 'a', 'a/z', 'b']);
    expect(pages.at(-1)?.content).toBe(accordion);
  });

  it('names an untitled index or README page after its folder', async () => {
    write({ 'index.md': 'Text', 'billing/index.md': 'Text', 'api-keys/README.md': 'Text' });
    const titles = async () => Object.fromEntries((await loadDocsFolder(docs)).languages[0]?.pages.map((page) => [page.path, page.title]) ?? []);
    expect(await titles()).toEqual({ index: 'Index', 'billing/index': 'Billing', 'api-keys/README': 'Api Keys' });
    // A Mintlify import uses the file name.
    write({ 'docs.json': navigation({ pages: ['billing/index'] }) });
    expect(await titles()).toEqual({ 'billing/index': 'Index' });
  });

  it('reads Windows line endings and a byte order mark like a checkout without them', async () => {
    write({ 'a.md': '\uFEFF---\r\ntitle: One\r\n---\r\n## Two\r\nText\r\n' });
    expect((await loadDocsFolder(docs)).languages[0]?.pages[0]).toMatchObject({ title: 'One', content: '## Two\nText\n' });
  });

  it('detects Arabic pages, and lets --lang decide', async () => {
    write({ 'a.md': '# التصدير\n\nنزّل نسخة من توثيقك باستخدام API.' });
    expect(await paths(docs)).toEqual([['ar', ['a']]]);
    expect(await paths(docs, 'fa')).toEqual([['fa', ['a']]]);
  });
});

describe('links', () => {
  it('never reads through a link to a folder outside', async () => {
    write({ 'secret.md': '# Secret' }, join(root, 'outside'));
    write({ 'a.md': '# A' });
    symlinkSync(join(root, 'outside'), join(docs, 'linked'), 'junction');
    const { languages, warnings } = await loadDocsFolder(docs);
    expect(languages[0]?.pages.map((page) => page.path)).toEqual(['a']);
    expect(warnings).toEqual(['Symbolic links skipped: linked']);
  });

  it('never reads a navigation path outside the folder', async () => {
    write({ 'secret.md': '# Secret' }, root);
    write({ 'a.md': '# A', 'docs.json': navigation({ pages: ['a', '../secret', 'x/../../secret'] }) });
    const { languages, warnings } = await loadDocsFolder(docs);
    expect(languages[0]?.pages.map((page) => page.path)).toEqual(['a']);
    expect(warnings).toEqual(['Pages in docs.json without a file, which would stop a Mintlify import: ../secret, x/../../secret']);
  });

  it('accepts a docs folder that is itself a link', async () => {
    write({ 'a.md': '# A' });
    symlinkSync(docs, join(root, 'link'), 'junction');
    expect(await paths(join(root, 'link'))).toEqual([['en', ['a']]]);
  });

  // Creating a link to a file needs extra rights on Windows.
  it.skipIf(process.platform === 'win32')('skips a linked page and refuses a linked docs.json', async () => {
    write({ 'secret.md': '# Secret', 'docs.json': navigation({ pages: ['a'] }) }, root);
    write({ 'a.md': '# A' });
    symlinkSync(join(root, 'secret.md'), join(docs, 'secret.md'));
    expect(await paths(docs)).toEqual([['en', ['a']]]);
    symlinkSync(join(root, 'docs.json'), join(docs, 'docs.json'));
    await expect(loadDocsFolder(docs)).rejects.toThrow('docs.json is a symbolic link');
  });
});

describe('limits', () => {
  it.each([
    [{ entries: 2 }, 'more than 2 files and folders'],
    [{ pages: 2 }, 'more than 2 Markdown files'],
    [{ totalBytes: 1024 * 1024 }, 'more than 1 MB'],
  ])('stops at %j', async (limit, message) => {
    write({ 'a.md': 'a'.repeat(600_000), 'b.md': 'b'.repeat(600_000), 'c.md': 'c' });
    await expect(loadDocsFolder(docs, undefined, { ...DOCS_FOLDER_LIMITS, ...limit })).rejects.toThrow(message);
  });

  it('skips a page that is too large and says so', async () => {
    write({ 'a.md': '# A', 'big.md': 'b'.repeat(1024 * 1024 + 1) });
    const { languages, warnings } = await loadDocsFolder(docs, undefined, { ...DOCS_FOLDER_LIMITS, pageBytes: 1024 * 1024 });
    expect(languages[0]?.pages.map((page) => page.path)).toEqual(['a']);
    expect(warnings).toEqual(['Pages skipped because they are larger than 1 MB: big.md']);
  });

  it.each([
    ['{', 'docs.json is not valid JSON'],
    ['[]', 'docs.json is not valid JSON'],
    ['{}', 'lists no pages'],
  ])('refuses docs.json with %s', async (config, message) => {
    write({ 'a.md': '# A', 'docs.json': config });
    await expect(loadDocsFolder(docs)).rejects.toThrow(message);
  });

  it('refuses a missing folder, an empty one and a file', async () => {
    write({ 'a.txt': '' });
    await expect(loadDocsFolder(join(root, 'none'))).rejects.toThrow('There is no folder');
    await expect(loadDocsFolder(join(docs, 'a.txt'))).rejects.toThrow('There is no folder');
    await expect(loadDocsFolder(docs)).rejects.toThrow('no Markdown pages');
  });
});

describe('navigation', () => {
  const read = (value: unknown) => readNavigation({ navigation: value }).languages.map(({ code, pages }) => [code, pages.map((page) => page.path)]);

  it('finds pages in every kind of container, and a group page', () => {
    expect(
      read({
        tabs: [{ tab: 'One', groups: [{ group: 'G', root: 'g/index', pages: ['./g/a.mdx', { group: 'H', pages: ['/g/b'] }] }] }],
        anchors: [{ anchor: 'Blog', href: 'https://example.com' }],
        dropdowns: [{ dropdown: 'D', pages: ['d'] }],
        products: [{ product: 'P', menu: [{ item: 'M', pages: ['m'] }] }],
        pages: [{ page: 'titled', title: 'My title' }, 'https://example.com/x', 'd'],
      }),
    ).toEqual([[undefined, ['g/index', 'g/a', 'g/b', 'm', 'd', 'titled']]]);
  });

  it('uses the default version, or the first one', () => {
    const versions = [
      { version: 'v1', pages: ['v1/a'] },
      { version: 'v2', default: true, pages: ['v2/a'] },
    ];
    expect(read({ versions, pages: ['shared'] })).toEqual([[undefined, ['shared', 'v2/a']]]);
    expect(read({ versions: versions.slice(0, 1) })).toEqual([[undefined, ['v1/a']]]);
    expect(
      read([
        { group: 'All', pages: ['a'] },
        { group: 'Old', version: 'v1', pages: ['v1/a'] },
        { group: 'New', version: 'v2', pages: ['v2/a'] },
      ]),
    ).toEqual([[undefined, ['a', 'v1/a']]]);
  });

  it('puts the default language first, and leaves out a hidden one and pages beside the languages', () => {
    expect(
      read({
        languages: [
          { language: 'en', pages: ['a'] },
          { language: 'fr', hidden: true, pages: ['fr/a'] },
          { language: 'ar', default: true, pages: ['ar/a'] },
        ],
        pages: ['shared'],
      }),
    ).toEqual([
      ['ar', ['ar/a']],
      ['en', ['a']],
    ]);
  });

  it('uses the title from navigation and warns about $ref', async () => {
    write({
      'a.md': '---\ntitle: File title\n---\nBody',
      'docs.json': navigation({ groups: [{ $ref: './nav.json' }], pages: [{ page: 'a', title: 'Nav title' }] }),
    });
    const { languages, warnings } = await loadDocsFolder(docs);
    expect(languages[0]?.pages[0]?.title).toBe('Nav title');
    expect(warnings).toEqual(['docs.json uses $ref. Pages listed in the referenced files are not included.']);
  });

  it('refuses --lang when docs.json sets the languages', async () => {
    write({ 'a.md': '# A', 'docs.json': navigation({ languages: [{ language: 'en', pages: ['a'] }] }) });
    await expect(loadDocsFolder(docs, 'ar')).rejects.toThrow('Remove --lang');
  });

  it('loads every page this repository publishes', async () => {
    const folder = resolve(import.meta.dirname, '../../../docs');
    const config = JSON.parse(readFileSync(join(folder, 'docs.json'), 'utf8')) as { navigation: { languages: Array<{ language: string }> } };
    // Any string in a `pages` list is a page.
    const count = (value: unknown, listed = false): number => {
      if (typeof value === 'string') return listed ? 1 : 0;
      if (Array.isArray(value)) return value.reduce((sum: number, item) => sum + count(item, listed), 0);
      if (typeof value !== 'object' || value === null) return 0;
      return Object.entries(value).reduce((sum, [key, item]) => sum + count(item, key === 'pages'), 0);
    };
    const { languages, warnings } = await loadDocsFolder(folder);
    expect(warnings).toEqual([]);
    expect(languages.map(({ code, pages }) => [code, pages.length])).toEqual(
      config.navigation.languages.map((entry) => [entry.language, count(entry)]),
    );
  });
});
