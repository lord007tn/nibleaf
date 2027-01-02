import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { folderLinkFlags } from '@nibleaf/shared/git-folder-links';
import { findBrokenInternalLinks } from '@nibleaf/shared/publish-checks';
import { buildSnapshot } from '@nibleaf/shared/site';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * What a Docusaurus repository becomes in Nibleaf: the evidence for
 * docs/product/migrate-from-docusaurus.mdx. The fixture repository is served by
 * a fake GitHub API, and tables are kept in memory. Connecting, queueing, the
 * GitHub client and its file filter, reconciliation and the page writes are
 * the real ones. Change the guide when an expectation here changes.
 */

type Row = Record<string, unknown> & { id: string };

const fake = vi.hoisted(() => {
  process.env.GIT_CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32).toString('base64');
  let ids = 0;
  const matches = (row: Record<string, unknown>, where: Record<string, unknown> = {}): boolean =>
    Object.entries(where).every(([key, expected]) => {
      if (expected === undefined) return true;
      if (key === 'AND') return (expected as Array<Record<string, unknown>>).every((part) => matches(row, part));
      if (key === 'OR') return (expected as Array<Record<string, unknown>>).some((part) => matches(row, part));
      if (key === 'NOT') return !matches(row, expected as Record<string, unknown>);
      // A compound key such as `connectionId_path: { connectionId, path }`.
      if (key.includes('_')) return matches(row, expected as Record<string, unknown>);
      const actual = row[key] ?? null;
      if (expected instanceof Date) return actual instanceof Date && actual.getTime() === expected.getTime();
      if (expected && typeof expected === 'object') {
        if ('in' in expected) return (expected.in as unknown[]).includes(actual);
        if ('not' in expected) return actual !== expected.not;
        // A filter on one field of a JSON column.
        if ('path' in expected) {
          const value = (actual as Record<string, unknown> | null)?.[(expected.path as string[])[0] as string];
          return 'equals' in expected ? value === expected.equals : typeof value === 'string';
        }
        throw new Error(`The fake table has no filter for ${key}: ${JSON.stringify(expected)}`);
      }
      return actual === expected;
    });
  const table = (defaults: Record<string, unknown> = {}) => {
    let rows: Row[] = [];
    const insert = (data: Record<string, unknown>) => {
      ids += 1;
      const row: Row = { id: `row-${ids}`, updatedAt: new Date(ids), createdAt: new Date(ids), ...defaults, ...data };
      rows.push(row);
      return row;
    };
    const change = (where: Record<string, unknown>, data: Record<string, unknown>) => {
      const found = rows.filter((row) => matches(row, where));
      for (const row of found) {
        ids += 1;
        Object.assign(row, data, { updatedAt: new Date(ids) });
      }
      return found;
    };
    const find = async ({ where, orderBy }: { where?: Record<string, unknown>; orderBy?: Record<string, string> } = {}) => {
      const found = rows.filter((candidate) => matches(candidate, where));
      // Rows are kept oldest first.
      const row = Object.values(orderBy ?? {})[0] === 'desc' ? found.at(-1) : found[0];
      return row ? { ...row } : null;
    };
    return {
      all: () => rows,
      clear: () => {
        rows = [];
      },
      findMany: async ({ where }: { where?: Record<string, unknown> } = {}) => rows.filter((row) => matches(row, where)).map((row) => ({ ...row })),
      findFirst: find,
      findUnique: find,
      create: async ({ data }: { data: Record<string, unknown> }) => ({ ...insert(data) }),
      createMany: async ({ data }: { data: Array<Record<string, unknown>> }) => ({ count: data.map(insert).length }),
      update: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => ({ ...change(where, data)[0] }),
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => ({
        count: change(where, data).length,
      }),
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: Record<string, unknown>;
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      }) => change(where, update)[0] ?? insert(create),
      deleteMany: async ({ where }: { where: Record<string, unknown> }) => {
        const before = rows.length;
        rows = rows.filter((row) => !matches(row, where));
        return { count: before - rows.length };
      },
    };
  };
  const tables = {
    page: table(),
    gitConnection: table(),
    gitBranchAgreement: table(),
    gitFileState: table(),
    gitSyncOperation: table(),
    gitConflict: table({ status: 'OPEN' }),
    gitAuditEvent: table(),
    pageRevision: table(),
    user: table(),
  };
  const prisma = {
    ...tables,
    gitSyncOperation: {
      ...tables.gitSyncOperation,
      findUnique: async (query: { where: Record<string, unknown> }) => {
        const operation = await tables.gitSyncOperation.findUnique(query);
        if (!operation) return null;
        const connection = await tables.gitConnection.findUnique({ where: { id: operation.connectionId } });
        const conflicts = await tables.gitConflict.findMany({ where: { operationId: operation.id } });
        return { ...operation, connection, conflicts };
      },
    },
    $queryRaw: async (query: TemplateStringsArray) => {
      const sql = query.join('');
      if (sql.includes('gitSettingsRevisionFloor')) return [{ gitSettingsRevisionFloor: 0 }];
      if (sql.includes('FROM git_connection')) return tables.gitConnection.all();
      return sql.includes('xmin') ? tables.gitConnection.all().map((row) => ({ ...row, saveVersion: '1' })) : [];
    },
    $executeRaw: async (query: TemplateStringsArray, ...args: unknown[]) => {
      if (query.join('').includes('UPDATE git_file_state')) {
        const [, updates, connectionId] = args;
        let count = 0;
        for (const [path, ownership, pageId, baseContent, baseExists, baseBlobSha, remoteBlobSha] of updates as unknown[][]) {
          const result = await tables.gitFileState.updateMany({
            where: { connectionId, path },
            data: { ownership, pageId, baseContent, baseExists, baseBlobSha, remoteBlobSha },
          });
          count += result.count;
        }
        return count;
      }
      if (!query.join('').includes('INSERT INTO git_branch_agreement')) return 0; // History pruning.
      const rows = args[0] as unknown[][];
      for (const [connectionId, branch, path, content, deleted] of rows) {
        const where = { connectionId, branch, path };
        await tables.gitBranchAgreement.upsert({ where, create: { ...where, content, deleted }, update: { content, deleted } });
      }
      return rows.length;
    },
    $transaction: async (work: ((tx: unknown) => Promise<unknown>) | Array<Promise<unknown>>) =>
      typeof work === 'function' ? work(prisma) : Promise.all(work),
  };
  return { tables, prisma, languages: [] as Array<Record<string, unknown>> };
});

vi.mock('@nibleaf/bullmq', () => ({
  createJob: vi.fn(),
  QueueNames: { GIT: 'git' },
  QUEUE_CONFIGS: { git: { operationClaimTimeout: 12 * 60 * 1000 } },
}));
vi.mock('@nibleaf/database', () => ({
  prisma: fake.prisma,
  Prisma: { sql: (_query: TemplateStringsArray, ...values: unknown[]) => values, join: (values: unknown[]) => values, DbNull: null },
}));
// The real client without its one-second pauses between writes.
vi.mock('octokit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('octokit')>();
  return { ...actual, Octokit: actual.Octokit.defaults({ throttle: { enabled: false } }) };
});
vi.mock('../branches', () => ({ getDefaultBranch: async () => ({ id: 'main-version', name: 'Main' }) }));
vi.mock('../languages', () => ({ getDefaultLanguage: async () => ({ id: 'en-language', code: 'en' }) }));
vi.mock('../deployments', () => ({ getCurrentSnapshot: async () => draft() }));
vi.mock('../reader-access', () => ({ isSiteMemberRequest: vi.fn() }));

import { connectGitHub, processGitOperation, queueGitOperation } from '../git/workflow';

const ENGLISH = { id: 'en-language', code: 'en', label: 'English', direction: 'LTR', isDefault: true, enabled: true, position: 0 };
const FRENCH = { id: 'fr-language', code: 'fr', label: 'Français', direction: 'LTR', isDefault: false, enabled: true, position: 1 };

const draft = () => {
  const connection = fake.tables.gitConnection.all()[0];
  const rows = fake.tables.page.all() as unknown as Parameters<typeof folderLinkFlags>[1];
  const flags = folderLinkFlags(
    {
      branches: [{ id: 'main-version', name: 'Main', isDefault: true }],
      languages: fake.languages,
      gitConnection: connection && {
        ...connection,
        files: fake.tables.gitFileState.all().filter((row) => row.ownership === 'SHARED' && row.baseExists && row.pageId),
      },
    } as unknown as Parameters<typeof folderLinkFlags>[0],
    rows,
  );
  return buildSnapshot(
    {
      id: 'project-1',
      name: 'Acme Relay',
      slug: 'acme',
      description: null,
      icon: null,
      config: null,
      languages: fake.languages,
      branches: [{ id: 'main-version', name: 'Main', slug: 'main', isDefault: true }],
    } as unknown as Parameters<typeof buildSnapshot>[0],
    rows.map((page) => ({
      config: null,
      translationKey: null,
      hidden: false,
      ...page,
      ...flags(page),
      languageCode: 'en',
      createdAt: '2026-12-28T00:00:00.000Z',
      updatedAt: '2026-12-28T00:00:00.000Z',
    })) as unknown as Parameters<typeof buildSnapshot>[1],
    '2026-12-28T00:00:00.000Z',
  );
};
const FIXTURE = resolve(import.meta.dirname, 'fixtures/docusaurus-site');
const fixture = new Map(
  readdirSync(FIXTURE, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const file = resolve(entry.parentPath, entry.name);
      return [relative(FIXTURE, file).replaceAll('\\', '/'), readFileSync(file).toString('utf8').replaceAll('\r\n', '\n')] as const;
    }),
);

/** The repository's `main` branch as GitHub would serve it. */
let repository = new Map<string, string>();
let commits: Array<{ path: string; content: string | null }> = [];
/** Every commit and file GitHub has shown: `main` gets a new commit when its files change. */
const history = new Map<string, Map<string, string>>();
const blobs = new Map<string, string>();
const shaOf = (value: string) => createHash('sha1').update(value).digest('hex');
const headOfMain = () => {
  const sha = shaOf(JSON.stringify([...repository]));
  history.set(sha, new Map(repository));
  return sha;
};
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
const github = async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const path = decodeURIComponent(url.pathname).replace('/repos/acme/docs', '');
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
  if (path === '') return json({ permissions: { push: true } });
  if (path === '/git/ref/heads/main') return json({ object: { sha: headOfMain() } });
  if (path.startsWith('/git/ref/')) return json({ message: 'Not Found' }, 404);
  if (init?.method === 'POST') {
    if (path === '/git/blobs') return json({ sha: `new:${body.content}` }, 201);
    if (path === '/git/trees') {
      commits = (body.tree as Array<{ path: string; sha: string | null }>).map((entry) => ({
        path: entry.path,
        content: entry.sha === null ? null : entry.sha.slice('new:'.length),
      }));
      return json({ sha: 'tree-sha' }, 201);
    }
    return json({ sha: 'commit-sha' }, 201);
  }
  if (path.startsWith('/git/trees/')) {
    const files = history.get(path.slice('/git/trees/'.length));
    if (!files) return json({ message: 'Not Found' }, 404);
    const tree = [...files].map(([file, content]) => {
      const size = Buffer.byteLength(content);
      const sha = shaOf(`blob ${size}\0${content}`);
      blobs.set(sha, content);
      return { path: file, sha, type: 'blob', size };
    });
    return json({ tree, truncated: false });
  }
  if (path.startsWith('/git/blobs/')) {
    const content = blobs.get(path.slice('/git/blobs/'.length)) ?? '';
    return json({ encoding: 'base64', content: Buffer.from(content).toString('base64') });
  }
  if (path.startsWith('/git/commits/')) return json({ sha: 'main-sha', tree: { sha: 'tree-sha' } });
  throw new Error(`Unexpected GitHub request: ${init?.method} ${path}`);
};
vi.stubGlobal('fetch', github);

const connect = (contentPath = 'docs') =>
  connectGitHub('project-1', 'user-1', {
    repository: 'acme/docs',
    baseBranch: 'main',
    headBranch: 'nibleaf/docs',
    contentPath,
    token: 'fictional-token',
  });
let runs = 0;
const run = async (request: Partial<Parameters<typeof queueGitOperation>[2]>) => {
  runs += 1;
  // What "Import existing docs" and "Sync latest changes" send.
  const operation = await queueGitOperation('project-1', 'user-1', {
    kind: 'PULL',
    sourceRef: 'main',
    idempotencyKey: `press-${runs}-press`,
    ...request,
  });
  await processGitOperation(operation.id);
  return fake.tables.gitSyncOperation.all().find((row) => row.id === operation.id);
};
const sync = () => run({});

/** The guide's order: connect a new repository, push the docs, then import. */
const importSite = async () => {
  repository = new Map([['README.md', '# Docs\n']]);
  await connect();
  repository = new Map(fixture);
  return sync();
};

const importFiles = async (files: Array<[string, string]>) => {
  repository = new Map();
  await connect();
  repository = new Map(files);
  return sync();
};

const pages = () => fake.tables.page.all().filter((row) => row.kind === 'PAGE');
const groups = () => fake.tables.page.all().filter((row) => row.kind === 'GROUP');
const at = (path: string) => {
  const page = pages().find((row) => row.path === path);
  if (!page) throw new Error(`No page at ${path}. There are: ${pages().map((row) => row.path)}`);
  return page as Row & { content: string };
};
const outline = () => fake.tables.page.all().map((row) => `${row.kind} ${row.path}`);
const brokenLinks = () =>
  findBrokenInternalLinks(draft())
    .map((link) => `${link.page.path} -> ${link.href}`)
    .sort();
/** What "Commit and update draft PR" sends, without the pull request. */
const push = () => run({ kind: 'PUSH', sourceRef: undefined, commitMessage: 'Update docs', authorName: 'Author', authorEmail: 'author@example.com' });
const mergePullRequest = () => {
  for (const { path, content } of commits) {
    if (content === null) repository.delete(path);
    else repository.set(path, content);
  }
};
const deleted = () =>
  commits
    .filter((file) => file.content === null)
    .map((file) => file.path)
    .sort();

beforeEach(() => {
  for (const table of Object.values(fake.tables)) table.clear();
  fake.languages = [ENGLISH];
  commits = [];
});

describe('connecting a Docusaurus repository', () => {
  it('imports the same pages when the docs are in the repository before it is connected, and removes only files it renames', async () => {
    await importSite();
    const afterwards = outline();
    for (const table of Object.values(fake.tables)) table.clear();

    repository = new Map(fixture);
    await connect();
    expect(await sync()).toMatchObject({ status: 'SUCCEEDED' });
    expect(outline()).toEqual(afterwards);
    expect(await sync()).toMatchObject({ status: 'SUCCEEDED', changedFiles: [] });

    await push();
    // guides/webhooks.mdx and getting-started/configuration.mdx keep their names.
    expect(deleted()).toEqual([
      'docs/getting-started/01-installation.md',
      'docs/guides/_support.mdx',
      'docs/intro.md',
      'docs/reference/errors.md',
      'docs/reference/index.md',
    ]);
  });

  it('imports the docs when they arrive after connecting, and nothing outside the docs path', async () => {
    // Defect #1114 (versions and translations): update the guide when this is fixed.
    expect(await importSite()).toMatchObject({ status: 'SUCCEEDED' });

    // No blog post, no version 1.0, no French page.
    expect(outline()).toEqual([
      'GROUP getting-started',
      'PAGE getting-started/01-installation',
      'PAGE getting-started/configuration',
      'GROUP guides',
      'PAGE guides/support',
      'PAGE guides/webhooks',
      'PAGE intro',
      'PAGE reference',
      'PAGE reference/errors',
    ]);
    const everything = JSON.stringify(fake.tables.page.all());
    for (const text of ['Version 2.0 is out', 'documentation for version 1.0', 'Envoyez']) expect(everything).not.toContain(text);
  });

  it('gives a folder another address when an edited starter page already has its address', async () => {
    await fake.prisma.page.create({
      data: {
        projectId: 'project-1',
        branchId: 'main-version',
        languageId: 'en-language',
        parentId: null,
        kind: 'PAGE',
        title: 'Getting started',
        slug: 'getting-started',
        path: 'getting-started',
        content: 'Starter',
        position: 0,
        description: null,
        icon: null,
      },
    });
    await importSite();

    expect(at('getting-started').content).toBe('Starter');
    expect(at('getting-started-2/configuration').title).toBe('Configure Acme Relay');
  });

  it('refuses the whole import when a folder directly in the docs path is named like another language of the site', async () => {
    // Defect #1114: update the guide when this is fixed.
    fake.languages = [ENGLISH, FRENCH];
    repository = new Map();
    await connect();
    repository = new Map([
      ['docs/intro.md', 'Hello'],
      ['docs/fr/intro.md', 'Bonjour'],
    ]);

    await expect(sync()).rejects.toThrow('docs/fr/intro.md is outside the Main/en content folder this connection syncs.');
    expect(pages()).toEqual([]);

    // Deeper down, the same name is an ordinary folder.
    await importFiles([['docs/guides/fr/intro.md', 'Bonjour']]);
    expect(at('guides/fr/intro').content).toBe('Bonjour');
  });

  it('uses the index as the parent regardless of file order or folder depth', async () => {
    await importFiles([
      ['docs/early/index.md', 'Index'],
      ['docs/early/later.md', 'Later'],
      ['docs/late/earlier.md', 'Earlier'],
      ['docs/late/index.md', 'Index'],
      ['docs/late/nested/first.md', 'First'],
      ['docs/late/nested/index.mdx', 'Nested'],
      ['docs/only/index.md', 'Index'],
    ]);
    expect(outline()).toEqual([
      'PAGE early',
      'PAGE early/later',
      'PAGE late',
      'PAGE late/earlier',
      'PAGE late/nested',
      'PAGE late/nested/first',
      'PAGE only',
    ]);
    expect(at('late/nested').parentId).toBe(at('late').id);
    expect(at('late/nested/first').parentId).toBe(at('late/nested').id);
  });

  it('leaves a root index in file order', async () => {
    await importFiles([
      ['docs/first.md', 'First'],
      ['docs/index.md', 'Index'],
    ]);
    expect(outline()).toEqual(['PAGE first', 'PAGE index']);
  });

  it('reads only the first line of a title or description, and cuts long ones', async () => {
    await importFiles([
      ['docs/folded.md', '---\ntitle: >-\n  A folded title\ndescription: >\n  Sends events\n  to any service.\n---\nText'],
      ['docs/literal.md', '---\ntitle: Literal\ndescription: |\n  Sends events.\n---\nText'],
      ['docs/long.md', `---\ntitle: ${'t'.repeat(201)}\ndescription: ${'d'.repeat(501)}\n---\nText`],
    ]);
    expect(at('folded')).toMatchObject({ title: '>-', description: '>', content: 'Text' });
    expect(at('literal')).toMatchObject({ title: 'Literal', description: '|' });
    expect(at('long')).toMatchObject({ title: 't'.repeat(200), description: 'd'.repeat(500) });
  });

  it('turns an edit made in Git before the first pull request into a conflict, unless the file is written as Nibleaf writes it', async () => {
    const asNibleaf = '---\ntitle: "Same"\n---\n\nText';
    await importFiles([
      ['docs/markdown.md', asNibleaf],
      ['docs/same.mdx', asNibleaf],
      ['docs/unquoted.mdx', '---\ntitle: Unquoted\n---\n\nText'],
    ]);
    const edit = async (path: string) => {
      repository.set(path, `${repository.get(path)} edited`);
      return sync();
    };
    expect(await edit('docs/same.mdx')).toMatchObject({ status: 'SUCCEEDED' });
    expect(at('same').content).toBe('\nText edited');
    expect(await edit('docs/unquoted.mdx')).toMatchObject({ status: 'CONFLICT' });
    expect(await edit('docs/markdown.md')).toMatchObject({ status: 'CONFLICT' });
    expect([...new Set(fake.tables.gitConflict.all().map((row) => row.path))].sort()).toEqual(['docs/markdown.md', 'docs/unquoted.mdx']);
  });

  it('renames .md files to .mdx in the first pull request, keeps only front matter Nibleaf uses, and then syncs edits', async () => {
    await importSite();
    await push();

    expect(deleted()).toEqual([
      'docs/getting-started/01-installation.md',
      'docs/guides/_support.mdx',
      'docs/intro.md',
      'docs/reference/errors.md',
      'docs/reference/index.md',
    ]);
    // Each removed file has a replacement, which is how the guide tells readers to check the pull request.
    expect(commits.map((file) => file.path)).toEqual(
      expect.arrayContaining([
        'docs/getting-started/01-installation.mdx',
        'docs/guides/support.mdx',
        'docs/intro.mdx',
        'docs/reference/errors.mdx',
        'docs/reference.mdx',
      ]),
    );
    const intro = commits.find((file) => file.path === 'docs/intro.mdx')?.content;
    expect(intro).toMatch(/^---\ntitle: "Acme Relay"\ndescription: "Send events from your app to any service."\n---\n\n# Welcome/);
    // The files of a runnable Nibleaf site come with it; the repository's own files stay.
    expect(commits.map((file) => file.path)).toEqual(expect.arrayContaining(['docs.json', 'vite.config.ts', 'src/router.tsx']));
    expect(commits.map((file) => file.path)).not.toContain('package.json');

    mergePullRequest();
    expect(await sync()).toMatchObject({ status: 'SUCCEEDED' });
    repository.set('docs/intro.mdx', '---\ntitle: "Edited in Git"\n---\n\nEdited');
    expect(await sync()).toMatchObject({ status: 'SUCCEEDED' });
    expect(at('intro').title).toBe('Edited in Git');
  });

  it('asks before replacing a converted file if the merge was never observed', async () => {
    await importSite();
    await push();
    mergePullRequest();
    repository.set('docs/intro.mdx', '---\ntitle: "Edited in Git"\n---\n\nEdited');
    expect(await sync()).toMatchObject({ status: 'CONFLICT' });
    expect(fake.tables.gitConflict.all()).toMatchObject([{ path: 'docs/intro.mdx', status: 'OPEN' }]);
    expect(at('intro').title).toBe('Acme Relay');
  });
});

describe('what an imported Docusaurus page keeps', () => {
  beforeEach(importSite);

  it('takes the title and description from front matter, and nothing else', () => {
    // Defect #1110 (sidebar_label): update the guide when this is fixed.
    expect(at('intro')).toMatchObject({ title: 'Acme Relay', description: 'Send events from your app to any service.' });
    // sidebar_label is not read: without a title, the first heading is the title. The heading stays in the text.
    expect(at('getting-started/configuration')).toMatchObject({ title: 'Configure Acme Relay', description: null });
    expect(at('getting-started/configuration').content).toContain('\n# Configure Acme Relay\n');
    // id, slug, sidebar_label, sidebar_position and tags are gone.
    const imported = JSON.stringify(fake.tables.page.all());
    for (const text of ['sidebar_', 'introduction', 'receive-events', 'Overview', '"Settings"', '[start']) expect(imported).not.toContain(text);
  });

  it('names groups after their folder and orders everything by file name', () => {
    // Defect #1110: update the guide when this is fixed.
    expect(groups().map((row) => row.title)).toEqual(['Getting Started', 'Guides']);
    // sidebar_position says configuration comes first, sidebars.js that the introduction does.
    const inOrder = (parentId: unknown) =>
      fake.tables.page
        .all()
        .filter((row) => row.parentId === parentId)
        .sort((a, b) => Number(a.position) - Number(b.position))
        .map((row) => row.slug);
    expect(inOrder(null)).toEqual(['getting-started', 'guides', 'intro', 'reference']);
    expect(inOrder(groups()[0]?.id)).toEqual(['01-installation', 'configuration']);
    expect(JSON.stringify(fake.tables.page.all())).not.toMatch(/Start here|How-to guides|Status page/);
  });

  it('leaves the text of every page as written', () => {
    // Defect #1106, #1107, #1108, #1109 or #1112: update the guide when this is fixed.
    const source = (path: string) => fixture.get(path)?.replace(/^---\n[\s\S]*?\n---\n/, '');
    expect(at('getting-started/01-installation').content).toBe(source('docs/getting-started/01-installation.md'));
    expect(at('getting-started/configuration').content).toBe(source('docs/getting-started/configuration.mdx'));
    expect(at('guides/webhooks').content).toBe(source('docs/guides/webhooks.mdx'));
    expect(at('intro').content).toBe(source('docs/intro.md'));
    // A partial becomes a page of its own.
    expect(at('guides/support').content).toBe(source('docs/guides/_support.mdx'));
  });

  it('resolves links to and from a folder index without changing the source', () => {
    expect(brokenLinks()).toEqual(['intro -> ./getting-started/installation', 'intro -> /docs/reference/errors']);
  });
});

it('keeps /docs/ in the addresses when the docs are in a docs folder inside the docs path', async () => {
  repository = new Map();
  await connect('content');
  repository = new Map(
    [...fixture].map(([path, content]) => [`content/${path}`, content]).filter(([path]) => path?.startsWith('content/docs/')) as Array<
      [string, string]
    >,
  );
  await sync();

  expect(at('docs/guides/webhooks').title).toBe('Receive webhooks');
  expect(groups()[0]).toMatchObject({ title: 'Docs', path: 'docs' });
  expect(brokenLinks()).not.toContain('docs/intro -> /docs/reference/errors');
});

it('keeps hidden ReadMe pages hidden, nests subpages under their page, and leaves images on ReadMe', async () => {
  // The route docs/product/migrate-from-readme.mdx gives for docs that can't be in a public repository.
  // Defect #1109 (images): update the guide when this is fixed.
  const root = resolve(import.meta.dirname, 'fixtures/readme-export');
  await importFiles(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const file = resolve(entry.parentPath, entry.name);
        return [relative(root, file).replaceAll('\\', '/'), readFileSync(file, 'utf8').replaceAll('\r\n', '\n')];
      }),
  );
  expect(outline()).toEqual([
    'GROUP getting-started',
    'PAGE getting-started/install',
    'PAGE getting-started/webhooks',
    'PAGE getting-started/webhooks/retries',
    'GROUP guides',
    'PAGE guides/internal-notes',
    'PAGE guides/limits',
    'PAGE guides/status-page',
  ]);
  expect(at('getting-started/install')).toMatchObject({ title: 'Install the agent', description: null });
  expect(at('getting-started/webhooks/retries').parentId).toBe(at('getting-started/webhooks').id);
  expect(at('guides/internal-notes').hidden).toBe(true);
  expect(at('getting-started/install').content).toContain('https://files.readme.io/1a2b3c-dashboard.png');
});

it('lists omitted components in the sync result beside the original file and lines', async () => {
  const result = await importSite();
  expect(result?.changedFiles).toContainEqual(
    expect.objectContaining({
      path: 'docs/guides/webhooks.mdx',
      warnings: [
        { code: 'mdx-component', line: 11 },
        { code: 'mdx-partial', line: 21 },
      ],
    }),
  );
});
