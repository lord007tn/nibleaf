import { STARTER_GETTING_STARTED_CONTENT, STARTER_GETTING_STARTED_ICON, STARTER_GETTING_STARTED_TITLE } from '@nibleaf/auth/starter-content';
import { IMPORT_REHEARSAL_LIST_LIMIT, type ImportRehearsal } from '@nibleaf/shared/import-rehearsal';
import type { GitbookImportBody } from '@nibleaf/validators';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { rehearsalMarkdown, rehearsalSections } from '../../../../app/src/features/site-import/model/rehearsal-report';

/**
 * A GitBook preview against the import itself: both run on the same in-memory
 * site, through the real conversion, page creation and overwrite rules. Only
 * the database driver, GitHub and the branch copy are replaced. The PostgreSQL
 * versions of the parity cases are in import-safety.postgres.test.ts.
 */

interface Row {
  id: string;
  projectId: string;
  branchId: string;
  languageId: string;
  parentId: string | null;
  kind: 'PAGE' | 'GROUP';
  slug: string;
  path: string;
  title: string;
  description: string | null;
  icon: string | null;
  hidden: boolean;
  config: unknown;
  translationKey: string | null;
  position: number;
  content: string;
}
const REVISION = 'a'.repeat(40);
const DRAFT = 'd'.repeat(64);

const mem = vi.hoisted(() => ({
  rows: [] as Row[],
  next: 0,
  frozen: false,
  head: '',
  commits: new Map<string, Map<string, string>>(),
  config: null as unknown,
  draft: '',
  language: 'lang-en',
  languages: [] as Array<{ id: string; code: string; enabled: boolean }>,
  saves: [] as Array<{ pageId: string; lastSavedAt: Date }>,
  comments: new Map<string, number>(),
  baseline: {} as Record<string, unknown>,
  assets: new Map<string, string>(),
  requestedRefs: [] as string[],
}));

vi.mock('@nibleaf/database', () => {
  const matches = (row: Record<string, unknown>, where: Record<string, unknown> = {}): boolean =>
    Object.entries(where).every(([key, value]) => {
      if (value === null || typeof value !== 'object') return row[key] === value;
      if ('in' in value) return (value.in as unknown[]).includes(row[key]);
      if ('not' in value) return row[key] !== value.not;
      if ('none' in value) return true;
      throw new Error(`Unsupported filter ${key}`);
    });
  // The one OR filter asks for pages with something on them; here that is a comment.
  const find = ({ OR: attached, ...where }: Record<string, unknown> = {}) =>
    mem.rows.filter((row) => matches(row as unknown as Record<string, unknown>, where) && (!attached || mem.comments.has(row.id)));
  const write = <T>(run: () => T) => {
    if (mem.frozen) throw new Error('A preview must not write.');
    return run();
  };
  const reads = {
    page: {
      findMany: async ({ where }: { where: Record<string, unknown> }) =>
        find(where).map((row) => ({ ...row, _count: { comments: mem.comments.get(row.id) ?? 0, audienceGrants: 0 } })),
      findFirst: async ({ where }: { where: Record<string, unknown> }) => find(where)[0] ?? null,
      aggregate: async ({ where }: { where: Record<string, unknown> }) => ({
        _max: { position: Math.max(-1, ...find(where).map((row) => row.position)) },
      }),
      create: async ({ data }: { data: Omit<Row, 'id'> }) =>
        write(() => {
          const row = { ...data, hidden: false, config: data.config ?? null, id: `row-${mem.next++}` };
          mem.rows.push(row);
          return row;
        }),
      update: async ({ where, data }: { where: Record<string, unknown>; data: Partial<Row> }) =>
        write(() => {
          const row = find(where)[0];
          if (!row) throw new Error('Page missing');
          return Object.assign(row, structuredClone(data));
        }),
      deleteMany: async ({ where }: { where: Record<string, unknown> }) =>
        write(() => {
          const gone = new Set(find(where));
          mem.rows = mem.rows.filter((row) => !gone.has(row));
          return { count: gone.size };
        }),
    },
    branch: {
      deleteMany: async () => write(() => ({ count: 0 })),
      findFirst: async () => ({ forkedAt: new Date(0), forkBaseline: { version: 2, provenance: 'three-way', pages: mem.baseline } }),
    },
    language: {
      findUniqueOrThrow: async () => ({ code: mem.languages.find(({ id }) => id === mem.language)?.code }),
      findMany: async () => mem.languages,
    },
    pageRevisionState: { findMany: async () => mem.saves },
    asset: { findUnique: async () => null },
    $queryRaw: async () => write(() => []),
    $executeRaw: async () => write(() => 0),
  };
  const prisma = { ...reads, $transaction: async (run: (tx: typeof reads) => unknown) => write(() => run(reads)) };
  return { prisma, Prisma: { join: (items: unknown[]) => items, sql: () => ({}), DbNull: null, JsonNull: null } };
});
vi.mock('../branches', () => ({
  getDefaultBranch: async () => ({ id: 'main' }),
  assertBranchInProject: async (_project: string, id: string) => ({ id }),
  captureImportDraft: async () => mem.draft,
  createImportReplacementBranch: async (_project: string, _source: string, preserve: boolean) => {
    if (mem.frozen) throw new Error('A preview must not write.');
    const ids = new Map(mem.rows.filter(({ branchId }) => branchId === 'main').map(({ id }) => [id, `copy-${id}`]));
    if (preserve) {
      mem.baseline = Object.fromEntries(
        [...ids].map(([id, copyId]) => [
          id,
          {
            copyId,
            hash: '',
            copyHash: '',
            parentId: null,
            position: 0,
            updatedAt: new Date(0).toISOString(),
            title: '',
            path: '',
            languageId: 'lang-en',
            kind: 'PAGE',
          },
        ]),
      );
      mem.rows.push(
        ...mem.rows
          .filter(({ branchId }) => branchId === 'main')
          .map((row) => ({ ...row, id: ids.get(row.id) ?? '', parentId: row.parentId && (ids.get(row.parentId) ?? null), branchId: 'staging' })),
      );
    }
    return { id: 'staging' };
  },
  promoteImportReplacementBranch: async (_project: string, _id: string, config?: unknown) => {
    if (config) mem.config = config;
    const original = (id: string | null) => id?.replace(/^copy-/, '') ?? null;
    mem.rows = mem.rows
      .filter(({ branchId }) => branchId === 'staging')
      .map((row) => ({ ...row, id: original(row.id) ?? '', parentId: original(row.parentId), branchId: 'main' }));
  },
}));
vi.mock('../languages', () => ({
  getDefaultLanguage: async () => ({ id: mem.language }),
  assertLanguageInProject: async (_project: string, id: string) => ({ id }),
}));
vi.mock('../projects', () => ({ assertProjectInOrg: async () => ({ id: 'project', config: mem.config }) }));
vi.mock('../assets', () => ({
  findImportedAsset: async (_project: string, _id: string, filename: string) => {
    const url = mem.assets.get(filename);
    return url ? { url } : null;
  },
  storeAsset: async () => {
    throw new Error('No image is stored in these tests.');
  },
}));
vi.mock('./github', async () => {
  const { MAX_PAGE_CONTENT_BYTES } = await import('@nibleaf/shared/page-limits');
  const { ImportError } = await import('@/errors');
  return {
    getGitHubDefaultBranch: async () => 'main',
    getGitHubSnapshot: async (_owner: string, _name: string, ref: string) => {
      mem.requestedRefs.push(ref);
      const revision = mem.commits.has(ref) ? ref : mem.head;
      return { revision, files: [...(mem.commits.get(revision)?.keys() ?? [])].map((path) => ({ path, type: 'blob' })) };
    },
    getGitHubTextFile: async (_owner: string, _name: string, revision: string, path: string) => {
      const text = mem.commits.get(revision)?.get(path) ?? null;
      // As the real one: it stops reading, and does not say which file it was.
      if (text !== null && Buffer.byteLength(text) > MAX_PAGE_CONTENT_BYTES)
        throw new ImportError({ code: 'import:limit', message: 'File too large.' });
      return text;
    },
    githubRawUrl: (owner: string, name: string, revision: string, path: string) =>
      `https://raw.githubusercontent.com/${owner}/${name}/${revision}/${path.split('/').map(encodeURIComponent).join('/')}`,
  };
});

import { gitbookImporter } from './gitbook';
import { rehearseGitBookImport } from './gitbook-rehearsal';

const commit = (files: Record<string, string>, revision = REVISION) => {
  mem.commits.set(revision, new Map(Object.entries(files)));
  mem.head = revision;
};
const seed = (page: Partial<Row> & Pick<Row, 'slug' | 'title'>, parent?: Row): Row => {
  const row: Row = {
    id: `row-${mem.next++}`,
    projectId: 'project',
    branchId: 'main',
    languageId: 'lang-en',
    parentId: parent?.id ?? null,
    kind: 'PAGE',
    path: `${parent ? `${parent.path}/` : ''}${page.slug}`,
    description: null,
    icon: null,
    hidden: false,
    config: null,
    translationKey: null,
    position: 0,
    content: 'Existing text.',
    ...page,
  };
  mem.rows.push(row);
  return row;
};
const seedStarter = () =>
  seed({
    slug: 'getting-started',
    title: STARTER_GETTING_STARTED_TITLE,
    icon: STARTER_GETTING_STARTED_ICON,
    content: STARTER_GETTING_STARTED_CONTENT,
  });
const input = (fields: Partial<GitbookImportBody> = {}): GitbookImportBody => ({ repo: 'acme/docs', branch: 'main', ...fields });
const preview = async (fields: Partial<GitbookImportBody> = {}): Promise<ImportRehearsal> => {
  const before = structuredClone(mem.rows);
  mem.frozen = true;
  try {
    return await rehearseGitBookImport({ organizationId: 'org', projectId: 'project', input: input(fields) });
  } finally {
    mem.frozen = false;
    expect(mem.rows).toEqual(before);
  }
};
const runImport = (fields: Partial<GitbookImportBody> = {}) =>
  gitbookImporter.run({ organizationId: 'org', projectId: 'project', input: input(fields) });
const pageOf = (report: ImportRehearsal, source: string) => report.pages.find((page) => page.source === source);

const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No network in these tests.'));
beforeEach(() => {
  Object.assign(mem, {
    rows: [],
    baseline: {},
    next: 0,
    frozen: false,
    config: null,
    draft: DRAFT,
    language: 'lang-en',
    saves: [],
    requestedRefs: [],
  });
  mem.languages = [{ id: 'lang-en', code: 'en', enabled: true }];
  for (const map of [mem.commits, mem.comments, mem.assets]) map.clear();
});
afterEach(() => expect(fetchSpy).not.toHaveBeenCalled());

const GUIDE = {
  'SUMMARY.md': '* [Home](README.md)\n\n## Guides\n\n* [Setup](setup/README.md "Set up")\n  * [Install](setup/install.md)\n',
  'README.md': '---\ndescription: Start here\n---\n\n# Home\n\nSee [install](setup/install.md#steps).\n',
  'setup/README.md': '# Setup\n\n{% include "../parts/note.md" %}\n',
  'setup/install.md': '---\nicon: rocket\nhidden: true\n---\n\n# Install\n\n## Steps\n\nRun it.\n',
  'parts/note.md': 'Shared note.',
};

for (const [label, block, options = {}] of [
  ['an image description', '<figure><img src="https://images.example/a.png" alt="A&#xDC00;&#xDC00;B"><figcaption></figcaption></figure>'],
  // The caption preview and import exceeded the default 5 s on CI once (#1292).
  ['a caption', '<figure><img src="https://images.example/a.png" alt=""><figcaption>A&#56320;&#56320;B</figcaption></figure>', { timeout: 15_000 }],
  ['a summary', '<details>\n\n<summary>A&#xDC00;&#xDC00;B</summary>\n\nText.\n\n</details>'],
  ['an embed caption', '{% embed url="https://youtu.be/abcdefghijk" %}\nA&#xDC00;&#xDC00;B\n{% endembed %}'],
] as const) {
  it(`previews a page with surrogate character references in ${label}`, options, async () => {
    commit({
      'SUMMARY.md': '* [Home](README.md)\n',
      'README.md': `# Home\n\nSee [steps](#steps) and [nothing](#nothing).\n\n## Steps\n\nBefore é.\n\n${block}\n\nAfter é.\n`,
    });
    const report = await preview();
    // The page was parsed for its headings, which is where the preview used to fail.
    expect(report.anchors.map(({ fragment }) => fragment)).toEqual(['nothing']);
    await runImport({ expected: report.guard });
    const content = mem.rows.find(({ slug }) => slug === 'home')?.content ?? '';
    expect(content).toContain('A\uFFFD\uFFFDB');
    expect(content).toContain('Before é.');
    expect(content).toContain('After é.');
  });
}

describe('a preview predicts what the import does', () => {
  it.each<[string, () => void, Partial<GitbookImportBody>]>([
    ['a first import', () => undefined, {}],
    [
      'a starter page it removes',
      () => {
        seedStarter();
      },
      {},
    ],
    [
      'a starter page it keeps for its comment',
      () => {
        mem.comments.set(seedStarter().id, 1);
      },
      {},
    ],
    [
      'another import after an edit',
      () => {
        const setup = seed({ slug: 'setup', title: 'Setup', content: 'Edited here.', config: { sidebarTitle: 'Mine', noindex: true } });
        seed({ slug: 'install', title: 'Install', icon: 'my-icon', position: 4 }, setup);
      },
      {},
    ],
    [
      'addresses that are taken',
      () => {
        const setup = seed({ slug: 'setup', title: 'Setup group', kind: 'GROUP' });
        seed({ slug: 'setup-2', title: 'Another page' });
        seed({ slug: 'install', title: 'Existing install' }, setup);
      },
      {},
    ],
    [
      'a draft it replaces',
      () => {
        seed({ slug: 'home', title: 'Home', content: 'Old home.' });
        seed({ slug: 'old', title: 'Old page' });
      },
      { replaceExisting: true },
    ],
  ])('%s', async (_case, prepare, fields) => {
    commit(GUIDE);
    prepare();
    const before = new Map(mem.rows.map((row) => [row.path, structuredClone(row)]));
    const report = await preview(fields);
    const summary = await runImport({ ...fields, expected: report.guard });

    const after = new Map(mem.rows.map((row) => [`/${row.path}`, row]));
    expect(report.pages.map(({ path, title }) => ({ path, title }))).toEqual(
      report.pages.map(({ path }) => ({ path, title: after.get(path)?.title })),
    );
    expect(report.pages).toHaveLength(3);
    expect(summary.imported + summary.updated).toBe(3);
    if (!fields.replaceExisting) expect(report.pages.filter(({ status }) => status === 'new')).toHaveLength(summary.imported);
    for (const page of report.pages.filter(({ status }) => status === 'identical')) {
      const stored = before.get(page.path.slice(1));
      expect(after.get(page.path)).toMatchObject({ title: stored?.title, content: stored?.content });
    }
    const gone = [...before.values()].filter((row) => row.kind === 'PAGE' && !after.has(`/${row.path}`)).map((row) => `/${row.path}`);
    expect(report.removed.map(({ path }) => path)).toEqual(gone);

    const again = await preview();
    // A page that had to take another address is not matched by the next import, which adds it once more. The preview says so.
    const moved = report.pages.some(({ path, plannedPath }) => path !== plannedPath);
    if (moved) {
      expect((await runImport({ expected: again.guard })).imported).toBe(again.pages.filter(({ status }) => status === 'new').length);
      return;
    }
    // Otherwise the same commit changes nothing more: the import wrote every field the preview compares.
    expect(again.pages.map(({ status, changes }) => ({ status, changes }))).toEqual(
      again.pages.map(() => ({ status: 'identical', changes: undefined })),
    );
  });

  it('Arabic titles and file names', async () => {
    commit({ 'SUMMARY.md': '* [البداية](README.md)\n* [دليل التثبيت](التثبيت.md)\n', 'README.md': '# البداية\n', 'التثبيت.md': '# دليل التثبيت\n' });
    const report = await preview();
    await runImport({ expected: report.guard });
    expect(report.pages.map(({ path }) => path)).toEqual(mem.rows.map(({ path }) => `/${path}`));
  });
});

describe('what a preview reports', () => {
  it('tells new, unchanged, reworded and image-only pages apart, and which edits would be lost', async () => {
    commit({ ...GUIDE, 'setup/install.md': '# Install\n\n![Screen](../.gitbook/assets/screen.png)\n', '.gitbook/assets/screen.png': '' });
    mem.assets.set('screen.png', 'https://cdn.example/one.png');
    await runImport();
    const id = (slug: string) => mem.rows.find((row) => row.slug === slug)?.id ?? '';
    mem.assets.set('screen.png', 'https://cdn.example/two.png');
    const home = mem.rows.find((row) => row.slug === 'home');
    if (home) home.content = 'Reworded in the editor.';
    mem.saves = [
      { pageId: id('home'), lastSavedAt: new Date('2026-12-01T10:00:00Z') },
      { pageId: id('home'), lastSavedAt: new Date('2026-12-02T10:00:00Z') },
      { pageId: id('install'), lastSavedAt: new Date('2026-12-02T10:00:00Z') },
    ];
    const report = await preview();
    expect(pageOf(report, 'README.md')).toMatchObject({ status: 'changed', changes: ['text'], editedAt: '2026-12-02T10:00:00.000Z' });
    expect(pageOf(report, 'setup/README.md')?.status).toBe('identical');
    const install = pageOf(report, 'setup/install.md');
    // An image put in from the dashboard is an edit like any other.
    expect(install).toMatchObject({ status: 'changed', changes: ['images'], editedAt: '2026-12-02T10:00:00.000Z' });
    expect(report.importable).toBe(true);
  });

  it('shows the address a page really gets', async () => {
    commit(GUIDE);
    seed({ slug: 'setup', title: 'Something else', kind: 'GROUP' });
    const report = await preview();
    expect(pageOf(report, 'setup/README.md')).toMatchObject({ plannedPath: '/setup', path: '/setup-2' });
    expect(pageOf(report, 'setup/install.md')).toMatchObject({ plannedPath: '/setup/install', path: '/setup-2/install' });
  });

  it('shows the address a page would have had when two pages in the repository share one', async () => {
    commit({
      'SUMMARY.md': '* [Setup](guides/setup.md)\n* [Setup](api/setup.md)\n  * [Keys](api/keys.md)\n',
      'guides/setup.md': '# Setup\n',
      'api/setup.md': '# API setup\n',
      'api/keys.md': '# Keys\n',
    });
    const report = await preview();
    expect(report.pages.map(({ source, plannedPath, path }) => [source, plannedPath, path])).toEqual([
      ['guides/setup.md', '/setup', '/setup'],
      ['api/setup.md', '/setup', '/api-setup'],
      ['api/keys.md', '/setup/keys', '/api-setup/keys'],
    ]);
    await runImport({ expected: report.guard });
    expect(mem.rows.map(({ path }) => `/${path}`)).toEqual(report.pages.map(({ path }) => path));
  });

  it('reports reusable content that includes itself, and settings it cannot follow', async () => {
    commit({
      '.gitbook.yaml': 'root: [docs\nredirects:\n  old: README.md\n',
      'SUMMARY.md': '* [Home](README.md)\n',
      'README.md': '# Home\n\n{% include "loop.md" %}\n',
      'loop.md': 'Before. {% include "loop.md" %} After.',
    });
    const report = await preview();
    expect(report.blocks).toEqual([{ page: 'README.md', kind: 'nested_include', name: 'loop.md' }]);
    expect(report.skipped).toContainEqual({ path: '.gitbook.yaml', reason: 'invalid_settings' });
    expect(report.redirects).toEqual([]);
    expect(report.importable).toBe(true);
    await runImport({ expected: report.guard });
    expect(mem.rows.find(({ slug }) => slug === 'home')?.content).toBe('Before.  After.');
  });

  it('lists every missing page and include instead of stopping at the first', async () => {
    commit({
      'SUMMARY.md': '* [Home](README.md)\n* [One](one.md)\n  * [Two](two.md)\n',
      'README.md': '# Home\n\n{% include "gone.md" %}\n\n{% include "lost.md" %}\n',
    });
    const report = await preview();
    expect(report.importable).toBe(false);
    expect(report.blockers).toEqual(
      expect.arrayContaining([
        { kind: 'page', path: 'one.md', from: 'SUMMARY.md' },
        { kind: 'page', path: 'two.md', from: 'SUMMARY.md' },
        { kind: 'include', path: 'gone.md', from: 'README.md' },
        { kind: 'include', path: 'lost.md', from: 'README.md' },
      ]),
    );
    expect(report.blockers).toHaveLength(4);
    expect(report.pages.map(({ source }) => source)).toEqual(['README.md']);
    await expect(runImport({ expected: report.guard })).rejects.toMatchObject({ code: 'import:incomplete' });
  });

  it('names a page that is too large to save', async () => {
    commit({ 'README.md': '# Home\n\n{% include "part.md" %}{% include "part.md" %}', 'part.md': 'x'.repeat(1024 * 1024 + 1) });
    expect((await preview()).blockers).toEqual([{ kind: 'too_large', path: 'README.md' }]);
    await expect(runImport()).rejects.toMatchObject({ code: 'import:limit' });
  });

  it('names each repository file that is too large, and reports the other pages', async () => {
    const huge = 'x'.repeat(2 * 1024 * 1024 + 1);
    commit({
      'SUMMARY.md': '* [Home](README.md)\n* [Huge](huge.md)\n',
      'README.md': '# Home\n\n{% include "part.md" %}\n\n[Lost](absent.md)\n',
      'huge.md': huge,
      'part.md': huge,
    });
    const report = await preview();
    expect(report.importable).toBe(false);
    expect(report.blockers).toEqual([
      { kind: 'too_large', path: 'huge.md' },
      { kind: 'too_large', path: 'part.md' },
    ]);
    expect(report.pages.map(({ source }) => source)).toEqual(['README.md']);
    expect(report.links).toEqual([{ page: 'README.md', reference: 'absent.md' }]);
    await expect(runImport({ expected: report.guard })).rejects.toMatchObject({ code: 'import:limit' });
    expect(mem.rows).toEqual([]);
  });

  it('counts the comments on removed pages, and covers every language when it replaces the draft', async () => {
    commit(GUIDE);
    mem.languages = [
      { id: 'lang-en', code: 'en', enabled: true },
      { id: 'lang-ar', code: 'ar', enabled: true },
      { id: 'lang-fr', code: 'fr', enabled: false },
    ];
    seed({ slug: 'home', title: 'Home' });
    const old = seed({ slug: 'old', title: 'Old' });
    seed({ slug: 'home', title: 'الرئيسية', languageId: 'lang-ar' });
    mem.comments.set(old.id, 2);
    const kept = await preview();
    expect(kept.removed).toEqual([]);
    expect(kept.untranslated).toEqual([
      { path: '/setup', languages: ['ar'] },
      { path: '/setup/install', languages: ['ar'] },
    ]);
    expect((await preview({ replaceExisting: true })).removed).toEqual([
      { title: 'Old', path: '/old', comments: 2, audienceGrants: 0 },
      { title: 'الرئيسية', path: '/home', language: 'ar', comments: 0, audienceGrants: 0 },
    ]);
  });

  it('reports redirects, images, links, headings, blocks and files left out', async () => {
    commit({
      '.gitbook.yaml': 'redirects:\n  old: setup.md\n  gone: missing.md\n',
      'SUMMARY.md': '* [Home](README.md)\n* [Set up](setup.md)\n* [Status](https://status.example.com)\n* [Again](setup.md)\n',
      'README.md': [
        '# Home',
        '[ok](setup.md#steps) [moved](setup.md#custom-anchor) [here](#nowhere) [missing](absent.md)',
        '![Lost](lost.png) ![Elsewhere](https://images.example.com/a.png) ![Mine](.gitbook/assets/mine.png)',
        '{% if visitor.beta %}Beta{% endif %}',
        '{% swagger src="api.yaml" path="/pets" method="get" %}{% endswagger %}',
        '{% mystery %}Text{% endmystery %}',
        '```\n[not a link](#nope)\n```',
      ].join('\n\n'),
      'setup.md': '# Set up\n\n## Steps <a href="#custom-anchor" id="custom-anchor"></a>\n\nGo.\n',
      'draft.md': '# Draft\n',
      '.gitbook/assets/mine.png': '',
    });
    const report = await preview();
    expect(report.redirects).toEqual([
      { from: 'gone', to: 'missing.md', status: 'no_destination' },
      { from: '/old', to: '/setup', status: 'applied' },
    ]);
    expect(report.images).toEqual([
      { page: 'README.md', reference: 'lost.png', status: 'missing' },
      { page: 'README.md', reference: 'https://images.example.com/a.png', status: 'external' },
    ]);
    expect(report.links).toEqual([{ page: 'README.md', reference: 'absent.md' }]);
    expect(report.anchors).toEqual([
      { page: 'README.md', target: 'setup', fragment: 'custom-anchor' },
      { page: 'README.md', target: 'home', fragment: 'nowhere' },
    ]);
    expect(report.blocks).toEqual([
      { page: 'README.md', kind: 'condition', count: 1 },
      { page: 'README.md', kind: 'openapi', name: 'GET /pets' },
      { page: 'README.md', kind: 'unsupported', name: 'mystery' },
    ]);
    expect(report.skipped).toEqual([
      { path: 'https://status.example.com', reason: 'external' },
      { path: 'setup.md', reason: 'duplicate' },
      { path: 'draft.md', reason: 'not_in_summary' },
    ]);
  });

  it('cuts a very long list and keeps its full count', async () => {
    const links = Array.from({ length: IMPORT_REHEARSAL_LIST_LIMIT + 5 }, (_, index) => `[x](absent-${index}.md)`).join('\n');
    commit({ 'README.md': `# Home\n\n${links}\n` });
    const report = await preview();
    expect(report.links).toHaveLength(IMPORT_REHEARSAL_LIST_LIMIT);
    expect(report.truncated).toEqual({ links: IMPORT_REHEARSAL_LIST_LIMIT + 5 });
  });
});

describe('an import from a preview', () => {
  it('imports the previewed commit after a newer one lands', async () => {
    commit(GUIDE);
    const { guard } = await preview();
    commit({ 'README.md': '# Newer\n' }, 'b'.repeat(40));
    mem.requestedRefs = [];
    await runImport({ expected: guard });
    expect(mem.requestedRefs).toEqual([REVISION]);
    expect(mem.rows.map(({ slug }) => slug)).toEqual(['home', 'setup', 'install']);
  });

  it.each([
    ['the draft changed', () => Object.assign(mem, { draft: 'e'.repeat(64) })],
    ['the default language changed', () => Object.assign(mem, { language: 'lang-ar' })],
  ])('refuses before reading the repository once %s', async (_case, change) => {
    commit(GUIDE);
    const { guard } = await preview();
    change();
    mem.requestedRefs = [];
    await expect(runImport({ expected: guard })).rejects.toMatchObject({ code: 'import:rehearsal_outdated', status: 409 });
    expect(mem.requestedRefs).toEqual([]);
    expect(mem.rows).toEqual([]);
  });

  // Each is one field the import would read differently from the preview.
  it.each<[string, Partial<GitbookImportBody>, Partial<GitbookImportBody>]>([
    ['replacing instead of keeping the draft', {}, { replaceExisting: true }],
    ['keeping instead of replacing the draft', { replaceExisting: true }, { replaceExisting: false }],
    ['another repository', {}, { repo: 'acme/other' }],
    ['another branch', {}, { branch: 'next' }],
    ['another folder', { path: 'guides' }, { path: 'reference' }],
    ['no folder', { path: 'guides' }, { path: undefined }],
    ['another site address', {}, { sourceUrl: 'https://help.example.com' }],
  ])('refuses %s, before reading the repository', async (_case, previewed, sent) => {
    commit({ ...GUIDE, 'guides/README.md': '# Guides\n', 'reference/README.md': '# Reference\n' });
    const { guard } = await preview(previewed);
    mem.requestedRefs = [];
    await expect(runImport({ ...previewed, ...sent, expected: guard })).rejects.toMatchObject({
      code: 'import:rehearsal_outdated',
      status: 409,
      details: { reason: 'preview_mismatch' },
    });
    expect(mem.requestedRefs).toEqual([]);
    expect(mem.rows).toEqual([]);
  });

  it('asks for a new preview when the one sent back was made before previews named their options', async () => {
    commit(GUIDE);
    const { options: _, ...guard } = (await preview()).guard;
    await expect(runImport({ expected: guard })).rejects.toMatchObject({ status: 409, details: { reason: 'preview_mismatch' } });
    expect(mem.rows).toEqual([]);
  });

  it('accepts the previewed options written another way', async () => {
    commit({ 'guides/README.md': '# Guides\n' });
    const { guard } = await preview({ path: 'guides', branch: 'main' });
    await runImport({ path: '/guides/', branch: ' main ', replaceExisting: false, expected: guard });
    expect(mem.rows.map(({ title }) => title)).toEqual(['Guides']);
  });
});

it('keeps source queries, fragments and include arguments out of the preview, its rows and its download', async () => {
  const url = 'https://example.invalid/nav.json?token=fixture';
  commit({
    'SUMMARY.md': `* [Home](README.md)\n* [Other](${url})`,
    'README.md': [
      '# Home',
      JSON.stringify({ $ref: url }),
      `{% include "${url}" %}`,
      `{% include "${'a'.repeat(210)}?token=fixture" %}`,
      `![Image](${url}#private)`,
      '[Lost](missing.md?token=fixture#private)',
      '[Heading](#private=value)',
    ].join('\n\n'),
    'extra#private.md': '# Extra',
    [`${'b'.repeat(240)}.md`]: '# Long',
  });
  const report = await preview();
  expect(report.importable).toBe(false);
  expect(report.blockers).toHaveLength(2);
  expect(report.anchors.map(({ fragment }) => fragment)).toEqual(['…']);
  expect(report.skipped).toContainEqual({ path: 'b'.repeat(200), reason: 'not_in_summary' });
  for (const block of report.blockers) expect(block).toMatchObject({ kind: 'include', path: '{% include %}', from: 'README.md' });
  const wording = { t: (key: string) => key, number: String, dateTime: String, language: String };
  for (const text of [JSON.stringify(report), JSON.stringify(rehearsalSections(report, wording)), rehearsalMarkdown(report, wording)]) {
    expect(text).toContain('README.md');
    expect(text).not.toMatch(/fixture|private|\?|a{200}|b{201}/);
  }
});

it('names missing files relative to the page in a nested folder', async () => {
  commit({
    'SUMMARY.md': '* [FAQ](guides/start.md)',
    'guides/start.md':
      '# FAQ: billing\n\n{% include "../intro%20one.md" %}\n\n[More](../more.md)\n\n![Lost](../art.png)\n\n[Top](#عنوان-2)\n\n{% swagger path="/items/{id}:cancel" method="post" %}{% endswagger %}',
  });
  const report = await preview();
  expect(report.pages[0]?.title).toBe('FAQ: billing');
  expect(report.blockers).toContainEqual({ kind: 'include', path: '../intro%20one.md', from: 'guides/start.md' });
  expect(report.images).toContainEqual({ page: 'guides/start.md', reference: '../art.png', status: 'missing' });
  expect(report.links).toContainEqual({ page: 'guides/start.md', reference: '../more.md' });
  expect(report.anchors.map(({ fragment }) => fragment)).toEqual(['عنوان-2']);
  expect(report.blocks).toContainEqual({ kind: 'openapi', page: 'guides/start.md', name: 'POST /items/{id}:cancel' });
});
