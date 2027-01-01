import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { MintlifyImportBody } from '@nibleaf/validators';
import { unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImportChanges } from '../branches';
import { MAX_IMPORT_FILES, parseFrontmatter } from './content';
import { type ImportSummary, startImportProgress } from './types';

/**
 * Importer-level tests for the Mintlify nav walk (slug collisions, hash
 * fallbacks, the created-node cap). GitHub access and page persistence are
 * replaced with in-memory fakes, so these run without a database or network —
 * the fakes mirror the real persistence matching rules (upsert leaves by
 * (parent, slug, PAGE); groups by exact slug first, then title).
 */

const mem = vi.hoisted(() => ({
  rows: [] as Array<{
    id: string;
    branchId: string;
    kind: 'GROUP' | 'PAGE';
    languageId: string;
    parentId: string | null;
    slug: string;
    title: string;
    content?: string;
    translationKey?: string;
    description?: string;
    icon?: string;
    hidden?: boolean;
    noindex?: true;
    config?: unknown;
    position?: number;
  }>,
  languages: new Map([['en', { id: 'lang-en', code: 'en' }]]),
  languageOperations: [] as Array<{ kind: 'create' | 'update'; code: string; position?: number; isDefault?: boolean; enabled?: boolean }>,
  nextId: 1,
  repoFiles: new Map<string, string>(),
  /** What the next write of a page's text fails with. */
  writeError: undefined as unknown,
  reset() {
    this.writeError = undefined;
    this.rows.length = 0;
    this.nextId = 1;
    this.repoFiles.clear();
    this.languageOperations.length = 0;
    this.languages.clear();
    this.languages.set('en', { id: 'lang-en', code: 'en' });
  },
}));

const log = vi.hoisted(() => vi.fn());
vi.mock('@nibleaf/logger', async (original) => ({
  ...(await original<typeof import('@nibleaf/logger')>()),
  createLogger: () => ({ error: log, warn: log }),
}));
vi.mock('@nibleaf/database', () => ({
  prisma: {
    page: {
      updateMany: async ({ where, data }: { where: { branchId: string }; data: { languageId: string; branchId: string } }) => {
        for (const page of mem.rows) if (page.branchId === where.branchId) Object.assign(page, data);
      },

      findMany: async ({ where }: { where: { id?: { in: string[] } } }) => {
        const path = (id: string): string => {
          const row = mem.rows.find((page) => page.id === id);
          if (!row) throw new Error('Page missing from fixture');
          return `${row.parentId ? `${path(row.parentId)}/` : ''}${row.slug}`;
        };
        return mem.rows.filter((row) => !where.id || where.id.in.includes(row.id)).map((row) => ({ id: row.id, path: path(row.id), kind: row.kind }));
      },
    },
    branch: { delete: vi.fn(), findFirst: vi.fn(async () => null), deleteMany: vi.fn(async () => ({ count: 1 })) },
    project: { update: vi.fn(async () => ({})) },
    language: {
      findUniqueOrThrow: vi.fn(async () => ({ code: 'en' })),
      findMany: async () =>
        [...mem.languages.values()].map((language) => ({
          ...language,
          isDefault: language.code === 'en',
          updatedAt: new Date(0),
          projectTranslations: [],
        })),
    },
  },
}));
vi.mock('../branches', () => ({
  mergeBranch: vi.fn(),
  captureImportDraft: vi.fn(async () => 'draft-before-source-read'),
  createImportVersionBranch: vi.fn(async () => ({ id: `other-version-${mem.nextId++}`, name: 'import-mintlify-0b1c2d3e' })),
  createImportReplacementBranch: vi.fn(async () => ({ id: 'import-branch', name: 'import-mintlify-9f8e7d6c' })),
  getDefaultBranch: vi.fn(async () => ({ id: 'main-version', name: 'main' })),
  promoteImportReplacementBranch: vi.fn(async (...args: unknown[]) => {
    const changes = args[8] as ImportChanges;
    await changes.apply(prisma);
  }),
}));
vi.mock('../languages', () => ({
  createLanguage: vi.fn(async (_projectId: string, body: { code: string }) => {
    const language = { id: `lang-${body.code}`, code: body.code };
    mem.languageOperations.push({ kind: 'create', code: body.code });
    mem.languages.set(body.code, language);
    return language;
  }),
  updateLanguage: vi.fn(async (_projectId: string, id: string, body: { position?: number; isDefault?: boolean; enabled?: boolean }) => {
    const language = [...mem.languages.values()].find((candidate) => candidate.id === id);
    if (!language) return;
    mem.languageOperations.push({ kind: 'update', code: language.code, ...body });
    return language;
  }),
}));
vi.mock('../projects', () => ({ assertProjectInOrg: vi.fn(async () => ({ id: 'project', config: null })) }));
vi.mock('../assets', () => ({ findImportedAsset: vi.fn(), storeAsset: vi.fn() }));
vi.mock('./github', () => ({
  getGitHubSnapshot: async () => ({ revision: 'pinned-sha', files: [...mem.repoFiles.keys()].map((path) => ({ path, type: 'blob' as const })) }),
  getGitHubDefaultBranch: async () => 'main',
  listGitHubFiles: async () => [...mem.repoFiles.keys()].map((path) => ({ path, type: 'blob' as const })),
  getGitHubTextFile: async (_owner: string, _name: string, _branch: string, path: string) => mem.repoFiles.get(path) ?? null,
  githubRawUrl: (_owner: string, _name: string, _branch: string, path: string) => path,
  fetchRawText: async (path: string) => mem.repoFiles.get(path) ?? null,
}));
vi.mock('./persistence', () => ({
  writeImportPageContent: async (_target: unknown, id: string, content: string) => {
    if (mem.writeError) throw mem.writeError;
    const row = mem.rows.find((page) => page.id === id);
    if (!row) throw new Error('Page missing from fixture');
    row.content = content;
  },
  defaultImportTarget: async (projectId: string) => ({ projectId, branchId: 'branch', languageId: 'lang-en' }),
  removeImportPlaceholders: async () => 0,
  ensureGroupPage: async (
    target: { languageId: string; branchId: string },
    group: { parentId: string | null; title: string; slug: string; icon?: string; position?: number },
  ) => {
    const found =
      mem.rows.find(
        (row) =>
          row.branchId === target.branchId &&
          row.languageId === target.languageId &&
          row.kind === 'GROUP' &&
          row.parentId === group.parentId &&
          row.slug === group.slug,
      ) ??
      mem.rows.find(
        (row) =>
          row.branchId === target.branchId &&
          row.languageId === target.languageId &&
          row.kind === 'GROUP' &&
          row.parentId === group.parentId &&
          row.title === group.title,
      );
    if (found) {
      found.position = group.position;
      return found.id;
    }
    const row = {
      id: `row-${mem.nextId++}`,
      kind: 'GROUP' as const,
      branchId: target.branchId,
      languageId: target.languageId,
      parentId: group.parentId,
      slug: group.slug,
      title: group.title,
      icon: group.icon,
      position: group.position,
    };
    mem.rows.push(row);
    return row.id;
  },
  reserveImportPage: async (
    target: { languageId: string; branchId: string },
    page: {
      parentId: string | null;
      slug: string;
      title: string;
      content?: string;
      translationKey?: string;
      description?: string;
      icon?: string;
      hidden?: boolean;
      noindex?: true;
      config?: unknown;
      position?: number;
    },
  ) => {
    const found = mem.rows.find(
      (row) =>
        row.branchId === target.branchId &&
        row.languageId === target.languageId &&
        row.kind === 'PAGE' &&
        row.parentId === page.parentId &&
        row.slug === page.slug,
    );
    if (found) {
      if (page.hidden !== undefined) found.hidden = page.hidden;
      if (page.noindex !== undefined) found.noindex = page.noindex;
      found.title = page.title;
      found.content = page.content;
      found.translationKey = page.translationKey;
      found.description = page.description;
      found.icon = page.icon;
      found.config = page.config;
      found.position = page.position;
      return { outcome: 'updated' as const, id: found.id };
    }
    const id = `row-${mem.nextId++}`;
    mem.rows.push({
      id,
      kind: 'PAGE' as const,
      branchId: target.branchId,
      languageId: target.languageId,
      parentId: page.parentId,
      slug: page.slug,
      title: page.title,
      content: page.content,
      translationKey: page.translationKey,
      description: page.description,
      icon: page.icon,
      hidden: page.hidden,
      noindex: page.noindex,
      config: page.config,
      position: page.position,
    });
    return { outcome: 'imported' as const, id };
  },
}));

import { prisma } from '@nibleaf/database';
import { AppError } from '@/errors';
import { findImportedAsset, storeAsset } from '../assets';
import { getDefaultBranch, promoteImportReplacementBranch } from '../branches';
import * as github from './github';
import { importFailure } from './import-failure';
import { mintlifyImporter } from './mintlify';
import { MintlifyAccess } from './mintlify-access';

// Some tests here work through large generated case sets or whole documentation
// corpora. On a loaded CI runner such tests have taken ~28x as long as on a laptop
// (5.5 s against 0.19 s), past Vitest's 5 s default, so the file gets an explicit
// timeout. Their cost stays linear; the *.growth.test.ts files pin that.
vi.setConfig({ testTimeout: 60_000 });

const runImport = (input: Partial<MintlifyImportBody> = {}): Promise<ImportSummary> =>
  mintlifyImporter.run({
    organizationId: 'org',
    projectId: 'project',
    input: { repo: 'acme/docs', branch: 'main', ...input } as MintlifyImportBody,
  });

const setNavigation = (navigation: unknown): void => {
  mem.repoFiles.set('docs.json', JSON.stringify({ navigation }));
};

beforeEach(() => {
  vi.clearAllMocks();
  mem.reset();
});

describe('unlisted Mintlify files', () => {
  it.each([false, true])('applies .mintignore beside docs.json before reading any page (replace=%s)', async (replaceExisting) => {
    mem.repoFiles.set('docs/docs.json', JSON.stringify({ navigation: { pages: ['intro'] } }));
    mem.repoFiles.set('docs/.mintignore', '# Drafts\r\nprivate/\r\n*.mdx\r\n!intro.mdx\r\n!allowed.mdx');
    mem.repoFiles.set('docs/intro.mdx', '[One](/private/one) [Two](/two) [Allowed](/allowed)');
    mem.repoFiles.set('docs/private/one.md', 'Private');
    mem.repoFiles.set('docs/two.mdx', '---\npublic: false\n---\nHidden');
    mem.repoFiles.set('docs/allowed.mdx', '[Two](/two)');
    const reads = vi.spyOn(mem.repoFiles, 'get');
    try {
      await runImport({ replaceExisting });
      expect(reads).not.toHaveBeenCalledWith('docs/private/one.md');
      expect(reads).not.toHaveBeenCalledWith('docs/two.mdx');
      expect(mem.rows.filter((row) => row.kind === 'PAGE').map((row) => row.slug)).toEqual(replaceExisting ? ['intro'] : ['intro', 'allowed']);
    } finally {
      reads.mockRestore();
    }
  });

  it('matches paths case-sensitively, including a directory of three dots', async () => {
    setNavigation({ pages: ['api'] });
    mem.repoFiles.set('.mintignore', 'API.mdx\n.../');
    mem.repoFiles.set('.../private.mdx', 'Excluded');
    mem.repoFiles.set('api.mdx', 'Public');
    expect((await runImport()).imported).toBe(1);
  });

  it('does not copy excluded absolute GitHub images from this ref or its pinned commit', async () => {
    setNavigation({ pages: ['intro'] });
    vi.mocked(findImportedAsset).mockResolvedValue({ url: '/stored.png' } as never);
    mem.repoFiles.set('.mintignore', 'private/');
    mem.repoFiles.set('private/a b.png', 'Excluded');
    mem.repoFiles.set(
      'intro.mdx',
      [
        '![A](https://raw.githubusercontent.com/Acme/docs/main/private/a%20b.png?raw=true)',
        '<img src="https://github.com/acme/docs/raw/pinned-sha/private/a%20b.png" />',
        '![B](https://github.com/acme/docs/blob/main/private/a%20b.png?raw=true)',
        '![C](https://raw.githubusercontent.com/acme/docs/refs/heads/main/private/a%20b.png)',
        '![D](https://api.github.com/repos/acme/docs/contents/private/a%20b.png?ref=main)',
        '![Other](https://raw.githubusercontent.com/acme/docs/next/private/a%20b.png)',
        '![Elsewhere](https://raw.githubusercontent.com/other/docs/main/private/a%20b.png)',
      ].join('\n'),
    );
    await runImport();
    expect(findImportedAsset).toHaveBeenCalledTimes(2);
    expect(mem.rows[0]?.content).toContain('![Other](/stored.png)');
    expect(mem.rows[0]?.content).toContain('![Elsewhere](/stored.png)');
  });

  it.each(['#'.repeat(65_537), 'x\n'.repeat(1025), '*a'.repeat(9)])('refuses an oversized or complex .mintignore before staging', async (pattern) => {
    setNavigation({ pages: ['intro'] });
    mem.repoFiles.set('.mintignore', pattern);
    mem.repoFiles.set('intro.mdx', 'Intro');
    await expect(runImport()).rejects.toMatchObject({ code: 'import:limit', details: { reason: 'mintignore_limit' } });
    expect(mem.rows).toEqual([]);
  });

  it('bounds wildcard matching across the tree without blocking the event loop', async () => {
    setNavigation({ pages: ['intro'] });
    mem.repoFiles.set('.mintignore', `${'*a'.repeat(8)}b`);
    mem.repoFiles.set(`${'a'.repeat(190)}.mdx`, 'Unlisted');
    mem.repoFiles.set('intro.mdx', 'Intro');
    const tick = vi.fn();
    const timer = setTimeout(tick, 25);
    try {
      await expect(runImport()).rejects.toMatchObject({ code: 'import:limit', details: { reason: 'mintignore_limit' } });
      expect(tick).toHaveBeenCalledOnce();
      expect(mem.rows).toEqual([]);
    } finally {
      clearTimeout(timer);
    }
  }, 4000);

  it('stops if a listed .mintignore file cannot be read', async () => {
    setNavigation({ pages: ['intro'] });
    mem.repoFiles.set('.mintignore', 'internal.mdx');
    mem.repoFiles.set('intro.mdx', 'Intro');
    const read = vi.spyOn(mem.repoFiles, 'get').mockReturnValueOnce(undefined);
    try {
      await expect(runImport()).rejects.toMatchObject({ code: 'import:incomplete', details: { path: '.mintignore' } });
      expect(mem.rows).toEqual([]);
    } finally {
      read.mockRestore();
    }
  });

  const scan = (count: number, read: (file: string) => Promise<string | null>) => {
    const access = new MintlifyAccess(read, false);
    const files = new Set([
      ...Array.from({ length: count }, (_, i) => `${i}.md`),
      '.git/info.md',
      'sub/.draft/x.md',
      'node_modules/a.md',
      'sub/node_modules/b.md',
    ]);
    return access.detectSignIn(() => undefined, files, '', read).then(() => access);
  };
  it('stops after ten seconds and counts pending and unscheduled reads', async () => {
    vi.useFakeTimers();
    try {
      const read = vi.fn(async () => new Promise<string>((resolve) => setTimeout(() => resolve('Text'), 20_000)));
      const task = scan(23, read);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(read).toHaveBeenCalledTimes(10);
      expect((await task).warnings()[0]).toContain('settings: 23.');
    } finally {
      vi.useRealTimers();
    }
  });
  it('stops at three failed reads', async () => {
    const read = vi.fn(async () => null);
    expect((await scan(32, read)).warnings()[0]).toContain('settings: 32.');
    expect(read.mock.calls.length).toBeLessThanOrEqual(10);
  });
  it('finds a sign in the last batch', async () => {
    const access = await scan(23, async (path) => (path === '22.md' ? '---\npublic: true\n---\n' : 'Text'));
    expect(access.fields('intro', 'intro.md', {}).hidden).toBe(true);
  });
  it('reads only eligible files once', async () => {
    const read = vi.fn(async () => 'Text');
    await scan(3, read);
    expect(read).toHaveBeenCalledTimes(3);
  });
});

describe('Mintlify reader access', () => {
  const page = (slug: string) => mem.rows.find((row) => row.kind === 'PAGE' && row.slug === slug);
  const file = (path: string, settings = '') => mem.repoFiles.set(`${path}.mdx`, settings ? `---\n${settings}\n---\nText` : 'Text');

  it.each(['docs.json', 'mint.json'])('names the redirects left out of %s', async (name) => {
    mem.repoFiles.set(
      name,
      JSON.stringify({
        navigation: { pages: ['intro'] },
        redirects: [
          { source: '/a', destination: '/b' },
          { source: '/c', destination: '/d' },
        ],
      }),
    );
    file('intro');
    const { warnings } = await runImport();
    expect(warnings.filter((line) => /redirect/i.test(line))).toEqual([expect.stringContaining('2')]);
    expect(warnings.join()).toContain(name);
  });

  it('always warns about dashboard restrictions, even without repository settings', async () => {
    setNavigation({ pages: ['intro'] });
    file('intro');
    const { warnings } = await runImport();
    expect(warnings.filter((line) => /dashboard/i.test(line))).toEqual([expect.stringMatching(/repository.*\. Check.*before publishing/i)]);
    expect(page('intro')).toBeDefined();
    expect(page('intro')?.hidden).toBeFalsy();
  });

  it.each([true, false])('detects an unlisted restriction with replacement %s', async (replaceExisting) => {
    setNavigation({ pages: ['intro', 'billing'] });
    file('intro');
    file('billing');
    file('runbook', 'groups: ["admin"]');
    await runImport({ replaceExisting });
    expect(page('intro')?.hidden).toBe(true);
    expect(page('billing')?.hidden).toBe(true);
    expect(page('runbook')).toBeUndefined();
  });

  it('counts a restriction on a linked page skipped for its language', async () => {
    setNavigation({ pages: ['intro'] });
    mem.repoFiles.set('intro.mdx', '[More](more)');
    file('more', 'lang: ar\npublic: false');
    await runImport();
    expect(page('more')).toBeUndefined();
    expect(page('intro')?.hidden).toBe(true);
  });

  it.each(['1.10', '2.0', '007', '0x10', '2026-01-01', 'true', 'null'])('keeps scalar spelling %s like the original reader', async (value) => {
    setNavigation({ languages: [{ language: 'en', pages: ['intro'] }] });
    file('intro', ['title', 'description', 'icon', 'tag', 'translation_key'].map((key) => `${key}: ${value}`).join('\n'));
    const { meta } = parseFrontmatter(mem.repoFiles.get('intro.mdx') ?? '');
    await runImport();
    expect(page('intro')).toMatchObject({
      title: meta.title,
      description: meta.description,
      icon: meta.icon,
      config: { tag: value },
      translationKey: value,
    });
  });

  it('scans only Markdown under the config folder and warns about a failed optional read', async () => {
    mem.repoFiles.set('docs/docs.json', JSON.stringify({ navigation: { pages: ['intro'] } }));
    file('docs/intro');
    file('outside', 'groups: []');
    file('docs/unread');
    const read = vi.spyOn(github, 'getGitHubTextFile').mockImplementation(async (_owner, _repo, _branch, path) => {
      if (path === 'docs/unread.mdx') throw new Error('SECRET');
      return mem.repoFiles.get(path) ?? null;
    });
    try {
      const { warnings } = await runImport();
      expect(page('intro')?.hidden).toBeUndefined();
      expect(warnings[0]).toContain('settings: 1.');
      expect(warnings.join(' ')).not.toContain('SECRET');
      expect(read.mock.calls.map((call) => call[3])).not.toContain('outside.mdx');
    } finally {
      read.mockRestore();
    }
  });

  it('warns without hiding when extra files exceed the scan budget', async () => {
    setNavigation({ pages: ['intro'] });
    file('intro');
    for (let i = 0; i < MAX_IMPORT_FILES + 2; i++) file(`extra${i}`);
    const { warnings } = await runImport({ replaceExisting: true });
    expect(page('intro')?.hidden).toBeUndefined();
    expect(warnings[0]).toContain('settings: 3.');
  });

  const secret = '<Visibility for="signed-in">\nSECRET\n</Visibility>';
  it.each([
    ['numbered list', `1. \`\`\`bash\n   npm i\n   \`\`\`\n\n${secret}`],
    ['bullet list', `- \`\`\`js\n  npm i\n  \`\`\`\n\n${secret}`],
    ['stray ticks', `The \` key.\n\n${secret}\n\nThe \` key.`],
    ['tick before inline code', `The \` key.\n${secret.replace('SECRET', '`x` SECRET')}`],
    ['indented example', `    \`\`\`js\n\n${secret}`],
    ['deeply indented fence', `\`\`\`js\n        \`\`\`\n\`\`\`\n\n${secret}`],
    ['JSX comment', secret.replace('SECRET', '{/* </Visibility> */} SECRET')],
    ['HTML comment', secret.replace('SECRET', '<!-- </Visibility> --> SECRET')],
    ['attribute', secret.replace('SECRET', '<Card title="</Visibility>">SECRET</Card>')],
    ['space and case', secret.replace('<Visibility', '< vISIbility')],
    ['code example', `~~~mdx\n${secret}\n~~~`],
    ['unmatched closing', 'SECRET</Visibility>'],
  ])('removes restricted text or hides the page for %s', async (_, body) => {
    setNavigation({ pages: ['intro'] });
    mem.repoFiles.set('intro.mdx', body);
    const { warnings } = await runImport();
    const row = page('intro');
    expect(row).toBeDefined();
    if (row?.content?.includes('SECRET')) {
      expect(row.hidden).toBe(true);
      expect(warnings.join(' ')).toMatch(/could not separate.*intro.mdx/);
    }
    expect(warnings.join(' ')).toContain('intro.mdx');
  });

  it.each([
    ['Plain `text`.\n\nMore.', 'Plain `text`.\n\nMore.'],
    ['<Visibility for="signed-out">Hello</Visibility>', 'Hello'],
  ])('keeps public text %s', async (raw, expected) => {
    setNavigation({ pages: ['intro'] });
    mem.repoFiles.set('intro.mdx', raw);
    await runImport();
    expect(page('intro')?.content).toBe(expected);
    expect(page('intro')?.hidden).toBeUndefined();
  });

  it.each(['title: [Guide] Setup\n---\n\n```yaml\ngroups: [admin]\n```', 'bad: [\n\npublic: false', `bad: [\n${'line\n'.repeat(49)}groups: []`])(
    'ignores settings outside broken front matter %s',
    async (text) => {
      setNavigation({ pages: ['intro', 'broken'] });
      file('intro');
      mem.repoFiles.set('broken.mdx', `---\n${text}`);
      await runImport();
      expect(page('intro')?.hidden).toBeUndefined();
      expect(page('broken')?.hidden).toBe(true);
    },
  );

  it('ends display metadata at an empty settings block', async () => {
    setNavigation({ pages: ['intro'] });
    mem.repoFiles.set('intro.mdx', '---\n---\n<Visibility for="signed-in">\ndescription: SECRET\n---\n</Visibility>');
    await runImport();
    expect(page('intro')?.description).toBeUndefined();
  });

  it('keeps only anonymous content and code examples before finding links', async () => {
    setNavigation({ pages: ['intro'] });
    const fence = '~~~mdx\n<Visibility for="signed-out">Example</Visibility>\n~~~';
    mem.repoFiles.set(
      'intro.mdx',
      [
        fence,
        '<Visibility for="humans">Read<Visibility for="signed-in">SECRET [staff](staff)</Visibility></Visibility>',
        '<Visibility for="signed-out">Welcome</Visibility>',
        '<Visibility for={{ groups: { excludes: ["partner"] } }}>Other</Visibility>',
        '<Visibility for={{ groups: ["staff"] }}>SECRET</Visibility>',
        '<Visibility for={unknown}>SECRET</Visibility>',
        '<Visibility for="agents">SECRET</Visibility>',
        '<Visibility for="humans">SECRET',
      ].join('\n\n'),
    );
    file('staff');
    const { warnings } = await runImport();
    expect(page('intro')?.hidden).toBeUndefined();
    expect(page('staff')).toBeUndefined();
    for (const text of [fence, 'Read', 'Welcome', 'Other']) expect(page('intro')?.content).toContain(text);
    expect(page('intro')?.content).not.toContain('SECRET');
    expect(warnings[0]).toMatch(/Left out.*intro.mdx/);
  });

  it('inherits flags through languages, versions, tabs, wrappers, page objects and nested groups', async () => {
    setNavigation({
      languages: [
        {
          language: 'en',
          default: true,
          versions: [
            {
              version: 'v1',
              default: true,
              tabs: [
                { tab: 'Closed', hidden: 'true', pages: ['tab'] },
                {
                  tab: 'Open',
                  Public: 'TRUE',
                  groups: [
                    {
                      group: 'Outer',
                      pages: [
                        { group: 'Inner', pages: ['open', { page: 'limited', public: 'false' }] },
                        { hidden: 'yes', pages: ['wrapper'] },
                      ],
                    },
                  ],
                },
              ],
            },
            { version: 'v2', hidden: true, pages: ['version'] },
          ],
        },
        { language: 'ar', Hidden: 'true', pages: ['ar/language'] },
      ],
    });
    for (const path of ['open', 'limited', 'wrapper', 'tab', 'version', 'ar/language']) file(path, 'public: true');
    file('open');
    await runImport();
    expect(page('open')?.hidden).toBeUndefined();
    expect(page('limited')?.hidden).toBe(true);
    for (const slug of ['wrapper', 'tab', 'version', 'language']) expect(page(slug)).toMatchObject({ hidden: true, noindex: true });
  });

  it('reads BOM, CRLF and quoted settings and notices an unreadable access key', async () => {
    setNavigation({ pages: ['intro', 'broken', 'hidden', 'private', 'group'] });
    file('intro');
    file('broken', '"Groups": [SECRET');
    file('hidden', 'Hidden: "true"');
    mem.repoFiles.set('private.mdx', '\uFEFF---\r\nPublic: "false"\r\nnoindex: "true"\r\n---\r\nText');
    file('group', 'Groups: []');
    const { warnings } = await runImport();
    for (const slug of ['intro', 'broken', 'hidden', 'private', 'group']) expect(page(slug)?.hidden).toBe(true);
    expect(page('private')?.noindex).toBe(true);
    expect(page('hidden')?.noindex).toBe(true);
    expect(warnings.join(' ')).not.toContain('SECRET');
  });

  it('counts a broken access key alone without processing its contents', async () => {
    setNavigation({ pages: ['intro'] });
    file('intro');
    file('other', "'Public': [SECRET");
    await runImport();
    expect(page('intro')?.hidden).toBe(true);
  });

  it('names each file once and stops at twenty names', async () => {
    const paths = Array.from({ length: 22 }, (_, i) => `file${i}`);
    setNavigation({
      groups: [
        { group: 'One', pages: paths },
        { group: 'Two', pages: ['file0'] },
      ],
    });
    for (const path of paths) file(path, 'groups: []');
    const { warnings } = await runImport();
    expect(warnings[0]).toMatch(/Files \(22\).*and 2 more/);
    expect(warnings[0]).not.toContain('file20.mdx');
  });

  it('separates hidden pages from search exclusions', async () => {
    setNavigation({ groups: [{ group: 'Docs', pages: ['intro', 'hidden', 'search', { group: 'Old', hidden: true, pages: ['older'] }] }] });
    file('intro');
    file('hidden', 'hidden: true');
    file('older');
    file('search', 'noindex: true');
    const { warnings } = await runImport();
    expect(page('intro')?.hidden).toBeUndefined();
    expect(page('hidden')).toMatchObject({ hidden: true, noindex: true });
    expect(page('older')).toMatchObject({ hidden: true, noindex: true });
    expect(page('search')?.hidden).toBeUndefined();
    expect(page('search')?.noindex).toBe(true);
    expect(warnings.join(' ')).toContain('search.mdx');
    expect(warnings.join(' ')).toContain('older.mdx');
  });

  it('leaves all pages visible on a public site with ordinary groups', async () => {
    setNavigation({ tabs: [{ tab: 'Docs', groups: [{ group: 'Start', pages: ['one', 'two'] }] }] });
    file('one');
    file('two');
    await runImport();
    expect(mem.rows.filter((row) => row.kind === 'PAGE').map((row) => row.hidden)).toEqual([undefined, undefined]);
  });

  it('recognizes a sign-in setting even on a group with no imported pages', async () => {
    setNavigation({
      groups: [
        { group: 'Empty', public: true, pages: [] },
        { group: 'Docs', pages: ['other'] },
      ],
    });
    file('other');
    await runImport();
    expect(page('other')?.hidden).toBe(true);
  });

  it('keeps restrictions in either direction across nested public and private groups', async () => {
    setNavigation({
      groups: [
        { group: 'Open', public: true, pages: ['open', 'limited', 'empty', 'single', 'staff', 'private'] },
        { group: 'Private', public: false, pages: [{ group: 'Nested', pages: ['child', 'override'] }] },
      ],
    });
    file('open');
    file('limited', 'groups: ["admin"]');
    file('empty', 'groups: []');
    file('single', 'groups: admin');
    file('staff', 'public: true\ngroups:\n  - admin\n  - support');
    file('private', 'public: false');
    file('child');
    file('override', 'public: true');
    const { warnings } = await runImport();
    expect(page('open')?.hidden).toBeUndefined();
    for (const name of ['limited', 'empty', 'single', 'staff', 'private', 'child', 'override']) {
      expect(page(name)?.hidden).toBe(true);
      expect(warnings.join(' ')).toContain(`${name}.mdx`);
    }
    expect(warnings.join(' ')).not.toContain('admin');
  });

  it('applies sign-in to earlier languages and versions when only one page is marked public', async () => {
    setNavigation({
      languages: [
        { language: 'en', default: true, versions: [{ version: 'v2', default: true, pages: ['intro'] }] },
        { language: 'ar', pages: ['ar/other', 'ar/open'] },
      ],
    });
    file('intro');
    file('ar/other');
    file('ar/open', 'public: true');
    const { warnings } = await runImport();
    expect(page('intro')?.hidden).toBe(true);
    expect(page('other')?.hidden).toBe(true);
    expect(page('open')?.hidden).toBeUndefined();
    expect(warnings[0]).toMatch(/2 pages.*sign-in/);
  });

  it('keeps existing restrictions even when a later import explicitly makes the page public', async () => {
    setNavigation({ pages: ['intro'] });
    file('intro', 'hidden: true');
    await runImport();
    file('intro', 'public: true\nhidden: false\nnoindex: false');
    expect((await runImport()).updated).toBe(1);
    expect(page('intro')).toMatchObject({ hidden: true, noindex: true });
  });

  it('finds sign-in on a linked page and names only safe files before other warnings', async () => {
    setNavigation({ pages: ['intro', 'private@SECRET'] });
    mem.repoFiles.set('intro.mdx', '[See more](more)');
    file('private@SECRET', 'hidden: true');
    file('more', 'groups: []');
    const { warnings } = await runImport();
    expect(page('intro')?.hidden).toBe(true);
    expect(page('more')?.hidden).toBe(true);
    expect(warnings[0]).toContain('sign-in');
    expect(warnings[1]).toContain('more.mdx');
    expect(warnings.join(' ')).not.toContain('SECRET');
  });

  it('uses a group alone as sign-in evidence and keeps a restricted root hidden everywhere', async () => {
    setNavigation({
      groups: [
        { group: 'Public', public: true, pages: ['open', 'repeat'] },
        { group: 'Limited', public: false, root: 'repeat', pages: ['child'] },
        { group: 'Other', pages: ['other'] },
      ],
    });
    for (const path of ['open', 'repeat', 'child', 'other']) file(path);
    await runImport({ replaceExisting: true });
    expect(page('open')?.hidden).toBeUndefined();
    expect(page('other')?.hidden).toBe(true);
    expect(mem.rows.filter((row) => row.slug === 'repeat').map((row) => row.hidden)).toEqual([true, true]);
  });

  it.each(['title: SECRET\n[bad\n---', 'title: SECRET', '- SECRET\n---', 'null\n---'])(
    'does not interpret unreadable settings (%s)',
    async (settings) => {
      setNavigation({ pages: ['broken'] });
      mem.repoFiles.set('broken.mdx', `---\n${settings}\n[SECRET](other)\n![SECRET](missing.png)`);
      file('other');
      const result = await runImport();
      expect(page('broken')?.hidden).toBe(true);
      expect(page('broken')?.title).not.toContain('SECRET');
      expect(page('other')).toBeUndefined();
      expect(JSON.stringify(result)).not.toContain('SECRET');
      expect(result.warnings[0]).toContain('broken.mdx');
    },
  );
});

describe('Mintlify replacement safety', () => {
  it('refuses to promote when one page is missing after another page was staged', async () => {
    setNavigation([{ group: 'Docs', pages: ['intro', 'missing'] }]);
    mem.repoFiles.set('intro.mdx', '# Intro');
    await expect(runImport()).rejects.toMatchObject({ code: 'import:incomplete', details: { path: 'missing' } });
    expect(promoteImportReplacementBranch).not.toHaveBeenCalled();
    expect(prisma.branch.deleteMany).toHaveBeenCalled();
  });
  it('promotes the isolated replacement only after a complete import', async () => {
    setNavigation([{ group: 'Docs', pages: ['intro'] }]);
    mem.repoFiles.set('intro.mdx', '# Intro');

    await runImport();

    expect(promoteImportReplacementBranch).toHaveBeenCalledWith(
      'project',
      'import-branch',
      undefined,
      'draft-before-source-read',
      true,
      undefined,
      expect.anything(),
      new Map(),
      expect.objectContaining({ temporaryIds: [] }),
    );
  });

  it('says which configuration problem it found', async () => {
    mem.repoFiles.set('README.md', '# Acme');
    await expect(runImport()).rejects.toMatchObject({ details: { reason: 'mintlify_config_missing' } });
    mem.repoFiles.set('docs.json', '{');
    await expect(runImport()).rejects.toMatchObject({ details: { reason: 'invalid_json', path: 'docs.json' } });
  });

  it.each(['[]', 'null'])('does not call valid JSON invalid: %s', async (config) => {
    mem.repoFiles.set('docs.json', config);
    const error = await runImport().catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'import:invalid_document', message: 'docs.json must contain a JSON object.' });
    expect(error).not.toHaveProperty('details.reason');
  });

  it('deletes the isolated replacement when the import fails', async () => {
    setNavigation([]);

    await expect(runImport()).rejects.toThrow('empty navigation');

    expect(promoteImportReplacementBranch).not.toHaveBeenCalled();
    expect(prisma.branch.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['import-branch'] }, projectId: 'project', isDefault: false, importStagingAt: { not: null } },
    });
  });

  it.each([
    [
      'runs out of time',
      { code: 'P2028', message: 'A query cannot be executed on an expired transaction.' },
      { code: 'import:timed_out', status: 503 },
    ],
    ['meets another write', { code: 'P2034' }, { code: 'database:conflict', status: 409 }],
  ])('says what to do when writing a page %s', async (_case, thrown, answer) => {
    setNavigation([{ group: 'Docs', pages: ['intro'] }]);
    mem.repoFiles.set('intro.mdx', '# Intro');
    mem.writeError = Object.assign(new Error('Transaction failed'), thrown);
    await expect(runImport()).rejects.toMatchObject(answer);
    expect(prisma.branch.deleteMany).toHaveBeenCalled();
  });

  it.each([
    ['one set of pages', [{ group: 'Docs', pages: ['intro'] }], false],
    ['languages', { languages: [{ language: 'en', groups: [{ group: 'Docs', pages: ['intro'] }] }] }, false],
    ['versions', { versions: [{ version: 'v2', groups: [{ group: 'Docs', pages: ['intro'] }] }] }, false],
  ])('knows whether the site may have changed when a source with %s fails', async (_case, navigation, mayHaveChanged) => {
    setNavigation(navigation);
    mem.repoFiles.set('intro.mdx', '# Intro');
    mem.writeError = new Error('write failed');
    const progress = startImportProgress();
    const input = { repo: 'acme/docs', branch: 'main' } as MintlifyImportBody;
    await expect(mintlifyImporter.run({ organizationId: 'org', projectId: 'project', input, progress })).rejects.toThrow();
    expect(progress).toEqual({ stage: 'pages', mayHaveChanged });
  });

  it('uses explicit navigation as the exact source of truth for a replacement import', async () => {
    setNavigation([{ group: 'Docs', pages: ['intro'] }]);
    mem.repoFiles.set('intro.mdx', '# Intro\n\n[Hidden appendix](/appendix)');
    mem.repoFiles.set('appendix.mdx', '# Appendix');

    await runImport({ replaceExisting: true });

    expect(mem.rows.filter((row) => row.kind === 'PAGE').map((row) => row.slug)).toEqual(['intro']);
  });
});

const preservingDocsTree = async () => {
  await runImport({ replaceExisting: false });
  const route = (id: string | null): string => {
    const row = mem.rows.find((candidate) => candidate.id === id);
    return row ? `${route(row.parentId)}/${row.slug}` : '';
  };
  const tree = () =>
    mem.rows.map(({ id: _id, branchId: _branchId, parentId, content, ...row }) => ({
      ...row,
      parent: mem.rows.find((candidate) => candidate.id === parentId)?.slug ?? null,
      path: `${route(parentId)}/${row.slug}`,
      ...(content === undefined ? {} : { contentHash: createHash('sha256').update(content).digest('hex') }),
    }));
  const first = tree();
  const result = await runImport({ replaceExisting: false });
  expect(result.imported).toBe(0);
  expect(tree()).toEqual(first);
  return first;
};

it('matches the recorded Nibleaf docs golden in preserve mode', async () => {
  const files = unzipSync(readFileSync(new URL('./fixtures/nibleaf-docs.source.zip', import.meta.url)));
  const recording = JSON.parse(new TextDecoder().decode(files['recording.json'])) as { revision: string; paths: string[] };
  expect(recording.revision).toBe('72699708f3939eb503ab31053b136b2776988573');
  for (const path of recording.paths) {
    const text = files[path];
    mem.repoFiles.set(path, text ? new TextDecoder().decode(text) : '');
  }
  const first = await preservingDocsTree();
  await expect(`${JSON.stringify(first, null, 2)}\n`).toMatchFileSnapshot('./fixtures/nibleaf-docs.golden.json');
});

it('re-imports the current repository docs with identical language, routes, metadata and content', async () => {
  const root = resolve(import.meta.dirname, '../../../../..');
  for (const entry of readdirSync(resolve(root, 'docs'), { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = resolve(entry.parentPath, entry.name);
    const path = file.slice(root.length + 1).replaceAll('\\', '/');
    mem.repoFiles.set(path, /\.(?:mdx?|json)$/.test(path) ? readFileSync(file, 'utf8') : '');
  }
  await preservingDocsTree();
});

describe('mintlify importNodes slug collisions', () => {
  it('discovers app destinations before source files without loading a stray page', async () => {
    setNavigation({ languages: [{ language: 'en', pages: ['intro', 'api/next'] }] });
    // Establish sign-in so the separate access scan need not read the unrelated file.
    mem.repoFiles.set('intro.mdx', '---\npublic: true\n---\n[Next](https://nibleaf.com/pages/next)');
    mem.repoFiles.set('api/next.mdx', '# Intended next page');
    mem.repoFiles.set('next.mdx', '# Unrelated stray page');
    const reads = vi.spyOn(mem.repoFiles, 'get');
    try {
      await runImport();
      expect(mem.rows.filter((row) => row.kind === 'PAGE')).toHaveLength(2);
      expect(mem.rows.find((row) => row.slug === 'intro')?.content).toBe('[Next](/next)');
      expect(mem.rows.some((row) => row.content === '# Unrelated stray page')).toBe(false);
      expect(reads).not.toHaveBeenCalledWith('next.mdx');
    } finally {
      reads.mockRestore();
    }
  });
  it.each(['> ', '- ', '1. '])('stores literal %s fence markers without migrating the example image', async (prefix) => {
    setNavigation([{ group: 'Docs', pages: ['intro'] }]);
    const hosted = 'https://storage.example.com/imported.png';
    vi.mocked(findImportedAsset).mockResolvedValue({ url: hosted } as never);
    mem.repoFiles.set(
      'intro.mdx',
      `<CodeGroup>\n  \`\`\`md\n  ${prefix}\`\`\`\n  ![Example](./example.png)\n  \`\`\`\n</CodeGroup>\n\n![Real](https://cdn.example.com/real.png)`,
    );
    mem.repoFiles.set('example.png', 'synthetic image');
    const summary = await runImport();
    const content = mem.rows.find((row) => row.slug === 'intro')?.content;
    expect(content).toContain('![Example](./example.png)');
    expect(content).toContain(`![Real](${hosted})`);
    expect(findImportedAsset).toHaveBeenCalledTimes(1);
    expect(summary.fidelityIssues ?? []).toEqual([]);
  });
  it('discovers an English id/generate folder using its frontmatter', async () => {
    setNavigation([{ group: 'Docs', pages: ['intro'] }]);
    mem.repoFiles.set('intro.mdx', '[Generate](https://help.test/id/generate)');
    mem.repoFiles.set('id/generate.mdx', '---\nlang: en\n---\nGenerated identifier guide.');
    const summary = await runImport({ sourceUrl: 'https://help.test' });
    expect(mem.rows.some((row) => row.languageId === 'lang-en' && row.content === 'Generated identifier guide.')).toBe(true);
    expect(mem.rows.find((row) => row.slug === 'intro')?.content).toBe('[Generate](/additional-pages/generate)');
    expect(summary.fidelityIssues ?? []).toEqual([]);
  });
  it.each(['?lang=ar', ''])('unconfigured folders respect query and frontmatter language (%s)', async (suffix) => {
    setNavigation([{ group: 'Docs', pages: ['intro'] }]);
    const foreign = `https://help.test/custom/hidden${suffix}`;
    mem.repoFiles.set('intro.mdx', `[Arabic](${foreign})`);
    mem.repoFiles.set('custom/hidden.mdx', '---\nlang: ar\n---\nArabic hidden content.');
    const summary = await runImport({ sourceUrl: 'https://help.test' });
    expect(mem.rows.some((row) => row.languageId === 'lang-en' && row.content === 'Arabic hidden content.')).toBe(false);
    expect(summary.fidelityIssues).toContainEqual({ kind: 'link', page: 'intro', reference: foreign.split('?')[0] });
  });
  it.each(['?lang=ar', ''])('never imports foreign hidden content into English without frontmatter (%s)', async (suffix) => {
    setNavigation({
      languages: [
        { language: 'en', pages: ['intro'] },
        { language: 'ar', pages: ['ar/intro'] },
      ],
    });
    const foreign = `https://help.test/ar/hidden${suffix}`;
    mem.repoFiles.set('intro.mdx', `[Arabic](${foreign})\n\n[English](https://help.test/en/hidden?lang=en)`);
    mem.repoFiles.set('ar/intro.mdx', 'Arabic introduction.');
    mem.repoFiles.set('ar/hidden.mdx', 'Arabic hidden content.');
    mem.repoFiles.set('en/hidden.mdx', 'English hidden content.');
    const summary = await runImport({ sourceUrl: 'https://help.test' });
    expect(mem.rows.filter((row) => row.languageId === 'lang-en').some((row) => row.content === 'Arabic hidden content.')).toBe(false);
    expect(mem.rows.some((row) => row.languageId === 'lang-en' && row.content === 'English hidden content.')).toBe(true);
    expect(summary.fidelityIssues).toContainEqual({ kind: 'link', page: 'intro', reference: foreign.split('?')[0] });
  });
  it('configured APP_URL discovers and rewrites a hidden page in the full import', async () => {
    vi.stubEnv('APP_URL', 'https://app.example.test');
    try {
      setNavigation([{ group: 'Docs', pages: ['intro'] }]);
      mem.repoFiles.set('intro.mdx', '[Hidden](https://app.example.test/pages/hidden#start)');
      mem.repoFiles.set('hidden.mdx', '# Hidden page');
      const summary = await runImport();
      expect(mem.rows.find((row) => row.slug === 'hidden')?.content).toBe('# Hidden page');
      expect(mem.rows.find((row) => row.slug === 'intro')?.content).toBe('[Hidden](/additional-pages/hidden#start)');
      expect(summary.fidelityIssues ?? []).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it('preserves code images and links through the full import while migrating only prose images', async () => {
    setNavigation([{ group: 'Docs', pages: ['intro'] }]);
    const source = 'https://cdn.example.com/shared.png';
    const hosted = 'https://storage.example.com/imported.png';
    vi.mocked(findImportedAsset).mockResolvedValue({ url: hosted } as never);
    const literal = [
      '````mdx',
      '<Steps>',
      "Literal replacement characters: $& $$ $' $`",
      `<img src="${source}" />`,
      '```',
      '![Missing repository example](/images/missing.png)',
      '[Hidden example](/hidden)',
      '</Steps>',
      '````',
      `\`<img src="${source}" />\``,
      "``Literal replacement characters: $& $$ $' $` ``",
      `[Source](${source})`,
    ].join('\n');
    mem.repoFiles.set('intro.mdx', `# Intro\n\n${literal}\n\n<img src="${source}" alt="Real" />`);
    mem.repoFiles.set('hidden.mdx', '# Must not be discovered from a code example');
    for (let attempt = 0; attempt < 2; attempt++) {
      const summary = await runImport();
      const pages = mem.rows.filter((row) => row.kind === 'PAGE');
      expect(pages).toHaveLength(1);
      expect(pages[0]?.content).toBe(`# Intro\n\n${literal}\n\n![Real](${hosted})`);
      expect(summary.warnings).toEqual([expect.stringMatching(/Mintlify dashboard/)]);
    }
    expect(findImportedAsset).toHaveBeenCalledTimes(2);
    expect(storeAsset).not.toHaveBeenCalled();
  });

  it('persists literal MDX examples unchanged across import and re-import', async () => {
    setNavigation([{ group: 'Docs', pages: ['intro'] }]);
    const example = ['# Intro', '', '```mdx', '<Steps>', '<Step title="Literal">', 'Example', '</Step>', '</Steps>', '```'].join('\n');
    mem.repoFiles.set('intro.mdx', example);

    await runImport();
    expect(mem.rows.find((row) => row.kind === 'PAGE')?.content).toBe(example);
    await runImport();
    const pages = mem.rows.filter((row) => row.kind === 'PAGE');
    expect(pages).toHaveLength(1);
    expect(pages[0]?.content).toBe(example);
  });

  it('imports modern object page entries with their label, icon, and tag metadata', async () => {
    setNavigation([{ group: 'Docs', pages: [{ page: 'guides/intro', label: 'Start here', icon: 'rocket', tag: 'New' }] }]);
    mem.repoFiles.set('guides/intro.mdx', '# Ignored heading');

    const summary = await runImport();
    expect(summary.imported).toBe(1);
    expect(mem.rows.find((row) => row.kind === 'PAGE')?.title).toBe('Start here');
  });

  it('imports sibling pages sharing a basename as two distinct pages, stable across re-imports', async () => {
    setNavigation([{ group: 'Docs', pages: ['sdk/overview', 'api/overview'] }]);
    mem.repoFiles.set('sdk/overview.mdx', '# SDK overview');
    mem.repoFiles.set('api/overview.mdx', '# API overview');

    const first = await runImport();
    expect(first.imported).toBe(2);
    const pages = mem.rows.filter((row) => row.kind === 'PAGE');
    expect(pages.map((page) => page.slug)).toEqual(['overview', 'api-overview']);
    // Both live under the same group parent — the collision was per-parent.
    expect(new Set(pages.map((page) => page.parentId)).size).toBe(1);
    expect(first.warnings.some((w) => w.includes('sdk/overview') && w.includes('api/overview') && w.includes('api-overview'))).toBe(true);

    // Re-import: same slugs, updates in place, no third page.
    const second = await runImport();
    expect(second.imported).toBe(0);
    expect(second.updated).toBe(2);
    const again = mem.rows.filter((row) => row.kind === 'PAGE');
    expect(again.map((page) => page.slug)).toEqual(['overview', 'api-overview']);
  });

  it('gives non-Latin page and group names distinct stable hash slugs', async () => {
    setNavigation([
      { group: 'مقدمة', pages: ['docs/مقدمة'] },
      { group: 'دليل', pages: ['docs/ثاني'] },
    ]);
    mem.repoFiles.set('docs/مقدمة.mdx', '# Intro');
    mem.repoFiles.set('docs/ثاني.mdx', '# Second');

    const summary = await runImport();
    expect(summary.imported).toBe(2);
    const groups = mem.rows.filter((row) => row.kind === 'GROUP');
    const pages = mem.rows.filter((row) => row.kind === 'PAGE');
    expect(groups).toHaveLength(2);
    expect(pages).toHaveLength(2);
    for (const group of groups) {
      expect(group.slug).toMatch(/^group-[0-9a-f]{8}$/);
    }
    for (const page of pages) {
      expect(page.slug).toMatch(/^page-[0-9a-f]{8}$/);
    }
    expect(new Set(groups.map((group) => group.slug)).size).toBe(2);
    expect(new Set(pages.map((page) => page.slug)).size).toBe(2);
    expect(summary.warnings.some((w) => w.includes('no Latin characters'))).toBe(true);
  });
});

describe('mintlify language import', () => {
  it('does not duplicate cross-linked English and Arabic documentation into the opposite language', async () => {
    for (const file of ['docs.json', 'intro.mdx', 'ar/intro.mdx']) {
      mem.repoFiles.set(file, readFileSync(new URL(`./fixtures/multilingual-linked-pages/${file}`, import.meta.url), 'utf8'));
    }
    const summary = await runImport();
    expect(summary.imported).toBe(2);
    expect(mem.rows.filter((row) => row.kind === 'PAGE').map(({ languageId, translationKey }) => ({ languageId, translationKey }))).toEqual([
      { languageId: 'lang-en', translationKey: 'intro' },
      { languageId: 'lang-ar', translationKey: 'intro' },
    ]);
    expect(summary.warnings.some((warning) => warning.includes('declares lang'))).toBe(false);
    expect(summary.warnings.some((warning) => warning.includes('linked page'))).toBe(false);
    const english = mem.rows.find((row) => row.kind === 'PAGE' && row.languageId === 'lang-en');
    const arabic = mem.rows.find((row) => row.kind === 'PAGE' && row.languageId === 'lang-ar');
    const arabicGroup = mem.rows.find((row) => row.id === arabic?.parentId);
    expect(english?.content).toContain(`[Arabic guide](/${arabicGroup?.slug}/intro?lang=ar)`);
    expect(arabic?.content).toContain('[English guide](/guides/intro?lang=en)');
  });

  it.each([
    ['ar', 'AR'],
    ['AR', 'ar'],
  ])('uses stored locale %s when navigation declares %s', async (storedCode, navigationCode) => {
    mem.languages.set(storedCode, { id: 'lang-ar', code: storedCode });
    for (const file of ['docs.json', 'intro.mdx', 'ar/intro.mdx']) {
      const content = readFileSync(new URL(`./fixtures/multilingual-linked-pages/${file}`, import.meta.url), 'utf8');
      mem.repoFiles.set(file, file === 'docs.json' ? content.replaceAll('"language": "ar"', `"language": "${navigationCode}"`) : content);
    }
    expect((await runImport()).imported).toBe(2);
    expect(mem.rows.find((row) => row.kind === 'PAGE' && row.languageId === 'lang-en')?.content).toContain(`?lang=${storedCode})`);
    expect(mem.rows.find((row) => row.kind === 'PAGE' && row.languageId === 'lang-ar')?.content).toContain('?lang=en)');
  });
  it('keeps recursive same-language and undeclared linked pages while excluding a different declared language', async () => {
    setNavigation({ languages: [{ language: 'en', default: true, pages: ['intro'] }] });
    mem.repoFiles.set('intro.mdx', '---\nlang: en\n---\n[More](./more)');
    mem.repoFiles.set('more.mdx', '---\nlang: EN\n---\n[Next](./next)');
    mem.repoFiles.set('next.mdx', '[Arabic](./arabic)');
    mem.repoFiles.set('arabic.mdx', '---\nlang: ar\n---\n# مقدمة');

    const summary = await runImport();
    expect(summary.imported).toBe(3);
    expect(mem.rows.filter((row) => row.kind === 'PAGE').map((row) => row.slug)).toEqual(['intro', 'more', 'next']);
  });

  it('retains explicit navigation even when frontmatter declares a different language', async () => {
    setNavigation({ languages: [{ language: 'en', default: true, pages: ['intro'] }] });
    mem.repoFiles.set('intro.mdx', '---\nlang: ar\ntranslation_key: intro\n---\n# مقدمة');

    const summary = await runImport();
    expect(summary.imported).toBe(1);
    expect(summary.warnings.some((warning) => warning.includes('declares lang'))).toBe(true);
    expect(mem.rows.find((row) => row.kind === 'PAGE')).toMatchObject({ languageId: 'lang-en', translationKey: 'intro' });
  });

  it('imports language trees into separate targets with explicit page pairing', async () => {
    setNavigation({
      languages: [
        { language: 'en', default: true, groups: [{ group: 'Guides', 'x-nibleaf': { slug: 'guides' }, pages: ['intro'] }] },
        { language: 'ar', groups: [{ group: 'الأدلة', 'x-nibleaf': { slug: 'guides' }, pages: ['ar/intro'] }] },
      ],
    });
    mem.repoFiles.set('intro.mdx', "---\ntranslation_key: 'intro'\nlang: 'en'\n---\n# Intro");
    mem.repoFiles.set('ar/intro.mdx', "---\ntranslation_key: 'intro'\nlang: 'ar'\n---\n# مقدمة");

    const summary = await runImport();
    expect(summary.imported).toBe(2);
    expect([...mem.languages.keys()]).toEqual(['en', 'ar']);
    const pages = mem.rows.filter((row) => row.kind === 'PAGE');
    expect(pages.map((page) => ({ languageId: page.languageId, translationKey: page.translationKey }))).toEqual([
      { languageId: 'lang-en', translationKey: 'intro' },
      { languageId: 'lang-ar', translationKey: 'intro' },
    ]);
    const groups = mem.rows.filter((row) => row.kind === 'GROUP');
    expect(groups.map((group) => group.slug)).toEqual(['guides', 'guides']);
  });

  it('matches existing language codes case-insensitively without changing their stored spelling', async () => {
    mem.languages.clear();
    mem.languages.set('AR', { id: 'lang-ar', code: 'AR' });
    setNavigation({ languages: [{ language: 'ar', default: true, pages: ['ar/intro'] }] });
    mem.repoFiles.set('ar/intro.mdx', '# مقدمة');

    await runImport();

    expect([...mem.languages.keys()]).toEqual(['AR']);
    expect(mem.languageOperations[0]).toMatchObject({ kind: 'update', code: 'AR', isDefault: true });
  });

  it('promotes the declared default before updating a previously default hidden language while retaining positions', async () => {
    mem.languages.set('ar', { id: 'lang-ar', code: 'ar' });
    setNavigation({
      languages: [
        { language: 'ar', hidden: true, pages: ['ar/intro'] },
        { language: 'en', default: true, pages: ['intro'] },
      ],
    });
    mem.repoFiles.set('ar/intro.mdx', '# مقدمة');
    mem.repoFiles.set('intro.mdx', '# Intro');

    await runImport();

    expect(mem.languageOperations.slice(0, 2)).toMatchObject([
      { kind: 'update', code: 'en', position: 1, isDefault: true, enabled: true },
      { kind: 'update', code: 'ar', position: 0, enabled: false },
    ]);
  });
});

describe('a source version the site already has', () => {
  const versions = [
    { version: 'v2', default: true, pages: ['intro'] },
    { version: 'v1', pages: ['old'] },
  ];
  const siteHas = (name?: string) =>
    vi
      .mocked(prisma.branch.findFirst)
      .mockImplementation((async ({ where }: { where: { name: string } }) => (where.name === name ? { id: `site-${name}` } : null)) as never);
  beforeEach(() => {
    for (const page of ['intro', 'old']) mem.repoFiles.set(`${page}.mdx`, `# ${page}`);
  });
  afterEach(() => siteHas(undefined));

  it.each([true, false])(
    'names the site’s default version and the source’s, never the temporary one (replaceExisting: %s)',
    async (replaceExisting) => {
      siteHas('v2');
      setNavigation({ versions });
      const summary = await runImport({ replaceExisting });
      expect(summary.warnings).toContain('Imported "v2" into the version with that name. "main" is still the default version.');
      expect(JSON.stringify(summary)).not.toContain('import-mintlify-');
    },
  );

  it('reports version collisions and replacement in the selected interface language', async () => {
    siteHas('v2');
    setNavigation({ versions: [...versions, { version: 'main', pages: ['welcome'] }] });
    mem.repoFiles.set('welcome.mdx', '# Welcome');
    const report = await mintlifyImporter.run({
      organizationId: 'org',
      projectId: 'project',
      locale: 'ar',
      input: { repo: 'acme/docs', replaceExisting: true },
    });
    expect(report.warnings).toContain('استُوردت صفحات «v2» إلى الإصدار الذي يحمل الاسم نفسه. ويبقى «main» الإصدار الافتراضي.');
    expect(report.warnings).toContain('استُبدلت قائمة التنقّل في المسودة بقائمة المستودع.');
  });

  it('names a default version that was renamed by its current name', async () => {
    siteHas('v2');
    vi.mocked(getDefaultBranch).mockResolvedValueOnce({ id: 'main-version', name: 'stable' } as never);
    setNavigation({ versions });
    const summary = await runImport();
    expect(summary.warnings).toContain('Imported "v2" into the version with that name. "stable" is still the default version.');
  });

  it('shows no temporary name when the source’s version is named like the site’s default', async () => {
    siteHas('main');
    setNavigation({ versions: [{ version: 'main', default: true, pages: ['intro'] }, versions[1]] });
    const summary = await runImport();
    expect(summary.warnings.filter((warning) => warning.includes('"main" is still the default version'))).toHaveLength(1);
    expect(JSON.stringify(summary)).not.toContain('import-mintlify-');
  });

  it('does so for every language', async () => {
    siteHas('v2');
    setNavigation({
      languages: [
        { language: 'en', default: true, versions },
        { language: 'ar', versions: [{ version: 'v2', default: true, pages: ['ar/intro'] }] },
      ],
    });
    mem.repoFiles.set('ar/intro.mdx', '# مقدمة');
    const summary = await runImport();
    expect(summary.warnings.filter((warning) => warning.includes('"main" is still the default version'))).toHaveLength(2);
    expect(JSON.stringify(summary)).not.toContain('import-mintlify-');
  });

  it('leaves the temporary names out when nothing collides', async () => {
    setNavigation({ versions });
    expect(JSON.stringify(await runImport())).not.toContain('import-mintlify-');
  });
});

describe('mintlify import cap', () => {
  it('counts GROUP nodes against the cap and refuses to promote an incomplete tree', async () => {
    const total = MAX_IMPORT_FILES + 1; // 251 groups of one page each = 502 potential nodes
    setNavigation(Array.from({ length: total }, (_, i) => ({ group: `Group ${i}`, pages: [`page-${i}`] })));
    for (let i = 0; i < total; i++) {
      mem.repoFiles.set(`page-${i}.mdx`, `# Page ${i}`);
    }

    await expect(runImport()).rejects.toMatchObject({ code: 'import:limit' });
    const groups = mem.rows.filter((row) => row.kind === 'GROUP');
    const pages = mem.rows.filter((row) => row.kind === 'PAGE');
    // Groups and leaves alternate, so half the node budget goes to each.
    expect(groups).toHaveLength(MAX_IMPORT_FILES / 2);
    expect(pages).toHaveLength(MAX_IMPORT_FILES / 2);
    expect(mem.rows).toHaveLength(MAX_IMPORT_FILES);
    expect(promoteImportReplacementBranch).not.toHaveBeenCalled();
  });
});

it.each([
  [
    'the database refuses',
    () => vi.mocked(prisma.branch.deleteMany).mockRejectedValueOnce(Object.assign(new Error('Gone: SECRET'), { code: 'P1001' })),
    1,
  ],
  ['the temporary version is not found', () => vi.mocked(prisma.branch.deleteMany).mockResolvedValueOnce({ count: 0 }), 0],
])('does not promise that nothing changed when the clean-up cannot be confirmed: %s', async (_case, cleanUp, logged) => {
  const progress = startImportProgress();
  setNavigation([{ group: 'Docs', pages: ['intro'] }]);
  mem.repoFiles.set('intro.mdx', '# Intro');
  mem.writeError = new Error('write failed');
  cleanUp();
  const error = await mintlifyImporter
    .run({ organizationId: 'org', projectId: 'project', progress, input: { repo: 'acme/docs', branch: 'main' } as MintlifyImportBody })
    .catch((caught: unknown) => caught);
  expect(error).toMatchObject({ message: 'write failed' });
  expect(progress).toEqual({ stage: 'pages', mayHaveChanged: true });
  // The real discardImportStaging ran: only it asks for the mark.
  expect(prisma.branch.deleteMany).toHaveBeenCalledWith({ where: expect.objectContaining({ importStagingAt: { not: null } }) });
  expect(log).toHaveBeenCalledTimes(logged);
  if (logged) {
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'project', importer: 'mintlify', stage: 'clean-up', cause: expect.objectContaining({ code: 'P1001' }) }),
      expect.any(String),
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain('SECRET');
  }
  expect(importFailure(error, { projectId: 'project', importer: 'mintlify', progress })).toMatchObject({
    code: 'import:failed',
    details: { mayHaveChanged: true },
  });
});

it('keeps an address or token in the navigation out of the answer', async () => {
  setNavigation([{ group: 'Docs', pages: ['guide?token=SECRET'] }]);
  const error = await runImport().catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(AppError);
  expect(JSON.stringify((error as AppError).toJSON())).not.toContain('SECRET');
});

it.each([
  ['is malformed', '{'],
  ['is not an object', '[]'],
  ['has no pages', '{"navigation":[]}'],
  ['names a file that is missing', '{"navigation":{"$ref":"./missing?.json"}}'],
  ['cannot be downloaded', null],
])('keeps the path of a configuration that %s out of the answer', async (_case, content) => {
  mem.repoFiles.set('private?token=SECRET/docs.json', content ?? '{}');
  if (content === null) vi.spyOn(github, 'getGitHubTextFile').mockResolvedValueOnce(null);
  const error = await runImport().catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(AppError);
  // The message is also what the server writes at debug level.
  expect((error as AppError).message).not.toContain('SECRET');
  expect(JSON.stringify((error as AppError).toJSON())).not.toContain('SECRET');
});

it('keeps the name of a page that cannot be downloaded out of the answer', async () => {
  setNavigation([{ group: 'Docs', pages: ['private?token=SECRET'] }]);
  mem.repoFiles.set('private?token=SECRET.mdx', '# Page');
  vi.spyOn(github, 'getGitHubTextFile').mockImplementation(async (...args) =>
    args[3].endsWith('.mdx') ? null : (mem.repoFiles.get(args[3]) ?? null),
  );
  const error = await runImport().catch((caught: unknown) => caught);
  vi.restoreAllMocks();
  expect(error).toMatchObject({ code: 'import:incomplete' });
  expect(JSON.stringify((error as AppError).toJSON())).not.toContain('SECRET');
});

it('keeps an external navigation location without its query or fragment in Mintlify warnings', async () => {
  setNavigation({ pages: ['intro', 'https://example.invalid/nav.json?token=fixture#private'] });
  mem.repoFiles.set('intro.mdx', '# Intro\n\n[Missing](gone.mdx?token=fixture#private)');
  const result = await runImport();
  expect(result.warnings.join(' ')).toContain('https://example.invalid/nav.json');
  expect(JSON.stringify(result)).not.toMatch(/fixture|private|\?/);
});
