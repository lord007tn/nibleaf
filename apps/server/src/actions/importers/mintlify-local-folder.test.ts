import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { MintlifyImportBody } from '@nibleaf/validators';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadDocsFolder } from '../../../../../packages/cli/src/docs-folder';
import type { ImportChanges } from '../branches';

// `nibleaf test` promises to search the pages an import would create. This runs
// one repository through the whole Mintlify importer, with only GitHub and the
// database replaced, and through the command's folder reader.

interface ImportedPage {
  id: string;
  branchId: string;
  languageId: string;
  title: string;
  description?: string;
  content?: string;
}

const mem = vi.hoisted(() => ({
  files: new Map<string, string>(),
  pages: [] as ImportedPage[],
  languages: [] as Array<{ id: string; code: string; isDefault: boolean; enabled: boolean }>,
  branches: [] as Array<{ id: string; name: string }>,
  versions: 0,
}));

vi.mock('@nibleaf/database', () => ({
  prisma: {
    page: {
      updateMany: async ({ where, data }: { where: { branchId: string }; data: { languageId: string; branchId: string } }) => {
        for (const page of mem.pages) if (page.branchId === where.branchId) Object.assign(page, data);
      },
      findMany: async () => [{ id: 'group', path: 'group', kind: 'GROUP' }, ...mem.pages.map(({ id }) => ({ id, path: id, kind: 'PAGE' }))],
    },
    branch: {
      delete: vi.fn(),
      deleteMany: async () => ({ count: 1 }),
      findFirst: async ({ where }: { where: { name: string } }) => mem.branches.find(({ name }) => name === where.name),
    },
    language: { findUniqueOrThrow: async () => ({ code: 'en' }), findFirst: async () => null },
  },
}));
vi.mock('../branches', () => ({
  getDefaultBranch: async () => ({ name: 'main' }),
  captureImportDraft: async () => 'draft',
  createImportReplacementBranch: async () => ({ id: 'default-version', name: 'import-mintlify-a' }),
  createImportVersionBranch: async () => ({ id: `version-${++mem.versions}` }),
  promoteImportReplacementBranch: vi.fn(async (...args: unknown[]) => {
    const changes = args[8] as ImportChanges;
    await changes.apply(prisma);
  }),
}));
vi.mock('../languages', () => ({
  createLanguage: async (_projectId: string, body: { code: string; isDefault: boolean; enabled: boolean }) => {
    const language = { id: `language-${body.code}`, code: body.code, isDefault: body.isDefault, enabled: body.enabled };
    mem.languages.push(language);
    return language;
  },
  updateLanguage: async (_projectId: string, id: string, body: { isDefault?: boolean; enabled: boolean }) => {
    const language = mem.languages.find((row) => row.id === id);
    if (language) Object.assign(language, body);
  },
}));
vi.mock('../projects', () => ({ assertProjectInOrg: async () => ({ id: 'project', config: null }) }));
vi.mock('../assets', () => ({ findImportedAsset: vi.fn(), storeAsset: vi.fn() }));
vi.mock('./github', () => ({
  getGitHubSnapshot: async () => ({ revision: 'sha', files: [...mem.files.keys()].map((path) => ({ path, type: 'blob' })) }),
  getGitHubTextFile: async (_owner: string, _name: string, _branch: string, path: string) => mem.files.get(path) ?? null,
  githubRawUrl: (_owner: string, _name: string, _branch: string, path: string) => path,
}));
vi.mock('./persistence', () => ({
  defaultImportTarget: async (projectId: string) => ({ projectId, branchId: 'branch', languageId: 'only-language' }),
  removeImportPlaceholders: async () => 0,
  ensureGroupPage: async () => 'group',
  reserveImportPage: async (target: { branchId: string; languageId: string }, page: { title: string; description?: string }) => {
    const id = `page-${mem.pages.length}`;
    mem.pages.push({ id, branchId: target.branchId, languageId: target.languageId, title: page.title, description: page.description });
    return { outcome: 'imported', id };
  },
  writeImportPageContent: async (_target: unknown, id: string, content: string) => {
    const page = mem.pages.find((candidate) => candidate.id === id);
    if (page) page.content = content;
  },
}));

import { prisma } from '@nibleaf/database';
import { mintlifyImporter } from './mintlify';

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'nibleaf-parity-'));
  mem.files.clear();
  mem.pages.length = 0;
  mem.languages.length = 0;
  mem.branches.splice(0, mem.branches.length, { id: 'default-version', name: 'main' });
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const write = (path: string, content: string) => {
  mem.files.set(path, content);
  mkdirSync(dirname(join(folder, path)), { recursive: true });
  writeFileSync(join(folder, path), content);
};

/** What a reader of the imported site can search, in the order the pages were created. */
const imported = async () => {
  await mintlifyImporter.run({
    organizationId: 'org',
    projectId: 'project',
    input: { repo: 'acme/docs', branch: 'main', replaceExisting: true } as MintlifyImportBody,
  });
  const languages = mem.languages.length > 0 ? mem.languages.filter(({ enabled }) => enabled) : [{ id: 'only-language', code: 'en' }];
  return languages.map(({ id, code }) => ({
    code,
    pages: mem.pages
      .filter((page) => page.languageId === id && page.branchId === 'default-version')
      .map(({ title, description, content }) => ({ title, description: description ?? null, content })),
  }));
};

const local = async () =>
  (await loadDocsFolder(folder)).languages.map(({ code, pages }) => ({
    code,
    pages: [...pages]
      .sort((left, right) => left.id.localeCompare(right.id))
      .map(({ title, description, content }) => ({ title, description, content })),
  }));

it.each([
  ['an accordion', '<Accordion title="How do I reset my password?">\n  Open your profile.\n</Accordion>', '### How do I reset my password?'],
  [
    'steps',
    '<Steps>\n  <Step title="Add a domain">\n    Open settings.\n\n    ```bash\n    dig example.com\n    ```\n  </Step>\n</Steps>',
    '### Add a domain',
  ],
  ['an expandable', '<Expandable title="More fields">\n  Text\n</Expandable>', '#### More fields'],
  ['tabs', '<Tabs>\n  <Tab title="Linux">\n    Run it.\n  </Tab>\n</Tabs>', '### Linux'],
  ['a component example in code', '```mdx\n<Accordion title="Example">\n  Text\n</Accordion>\n```', '<Accordion title="Example">'],
  ['a video', 'Watch:\n\nhttps://www.youtube.com/watch?v=dQw4w9WgXcQ', '<iframe'],
])('reads a page with %s as the import stores it', async (_name, body, expected) => {
  write('faq.mdx', `---\ntitle: FAQ\ndescription: Answers\n---\n\nStart here.\n\n${body}\n\nThe end.\n`);
  write('docs.json', JSON.stringify({ navigation: { pages: ['faq'] } }));
  const pages = await local();
  expect(pages).toEqual(await imported());
  expect(pages[0]?.pages[0]?.content).toContain(expected);
});

const group = (name: string, ...pages: unknown[]) => ({ group: name, pages });
it.each<[string, unknown]>([
  [
    'pages beside the languages',
    {
      languages: [
        { language: 'en', pages: ['a'] },
        { language: 'ar', default: true, pages: ['b'] },
      ],
      pages: ['c'],
      groups: [group('G', 'd')],
    },
  ],
  ['languages without pages', { languages: [{ language: 'en', pages: [] }], pages: ['c'] }],
  [
    'a hidden default language',
    {
      languages: [
        { language: 'en', pages: ['a'] },
        { language: 'ar', default: true, hidden: true, pages: ['b'] },
      ],
    },
  ],
  [
    'a hidden first language',
    {
      languages: [
        { language: 'en', hidden: true, pages: ['a'] },
        { language: 'ar', pages: ['b'] },
        { language: 'fr', hidden: true, pages: ['c'] },
      ],
    },
  ],
  [
    'a repeated language',
    {
      languages: [
        { language: 'en', pages: ['a'] },
        { language: 'EN', default: true, pages: ['b'] },
        { language: 'ar', pages: ['c'] },
      ],
    },
  ],
  [
    'top-level versions',
    {
      versions: [
        { version: 'v1', pages: ['a'] },
        { version: 'v2', default: true, pages: ['b'] },
      ],
      pages: ['c'],
    },
  ],
  [
    'a default version without pages',
    {
      versions: [
        { version: 'v1', pages: ['a'] },
        { version: 'v2', default: true },
      ],
      pages: ['c'],
    },
  ],
  [
    'a repeated version',
    {
      versions: [
        { version: 'v1', pages: ['a'] },
        { version: 'v2', pages: ['b'] },
        { version: 'v1', pages: ['c'] },
      ],
    },
  ],
  [
    'versions in a language',
    {
      languages: [
        {
          language: 'en',
          versions: [
            { version: 'v1', pages: ['a'] },
            { version: 'v2', default: true, pages: ['b'] },
          ],
        },
      ],
    },
  ],
  [
    'versions in a product, a tab and a dropdown',
    {
      products: [
        {
          product: 'P',
          versions: [
            { version: 'v1', pages: ['a'] },
            { version: 'v2', default: true, pages: ['b'] },
          ],
        },
      ],
      tabs: [
        {
          tab: 'T',
          versions: [
            { version: 'v1', pages: ['c'] },
            { version: 'v2', pages: ['d'] },
          ],
        },
      ],
      dropdowns: [
        {
          dropdown: 'D',
          versions: [
            { version: 'v1', pages: ['e'] },
            { version: 'v2', pages: ['f'] },
          ],
        },
      ],
    },
  ],
  [
    'versions in a page list',
    {
      pages: [
        'a',
        {
          versions: [
            { version: 'v1', pages: ['b'] },
            { version: 'v2', pages: ['c'] },
          ],
        },
      ],
    },
  ],
  [
    'every container',
    {
      pages: ['a', { page: 'b', label: 'Label', title: 'Title' }, 'https://example.com', { ...group('G', 'd'), root: 'c' }],
      groups: [{ ...group('H', '/e.mdx'), root: 'e' }],
      anchors: [{ anchor: 'A', href: 'https://example.com' }],
      tabs: [{ tab: 'T', page: 'not-read', menu: [{ item: 'M', pages: ['f'] }] }],
    },
  ],
  ['a versioned mint.json list', [{ ...group('New', 'b'), version: 'v2' }, group('All', 'a'), { ...group('Old', 'c'), version: 'v1' }]],
])('finds the pages the import creates, in its order: %s', async (_name, navigation) => {
  for (const path of ['f', 'e', 'd', 'c', 'b', 'a']) write(`${path}.mdx`, `# Page ${path}\n\nText`);
  write('docs.json', JSON.stringify({ navigation }));
  const pages = await local();
  expect(pages.flatMap((language) => language.pages)).not.toEqual([]);
  expect(pages).toEqual(await imported());
});
