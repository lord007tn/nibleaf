import type { GitbookImportBody } from '@nibleaf/validators';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImportSummary } from './types';

/**
 * Importer-level tests for the GitBook repository walk. GitHub access and page
 * persistence are replaced with in-memory fakes so these run without a
 * database or network.
 */

const mem = vi.hoisted(() => ({
  rows: [] as Array<{
    id: string;
    kind: 'GROUP' | 'PAGE';
    parentId: string | null;
    slug: string;
    title: string;
    content?: string;
    description?: string;
    config?: Record<string, unknown>;
    hidden?: boolean;
    position?: number;
  }>,
  nextId: 1,
  repoFiles: new Map<string, string>(),
  failing: new Set<string>(),
  writeError: null as Error | null,
  reset() {
    this.rows.length = 0;
    this.nextId = 1;
    this.repoFiles.clear();
    this.failing.clear();
    this.writeError = null;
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
      findMany: async ({ where }: { where: { id?: { in: string[] } } }) => {
        const path = (id: string): string => {
          const row = mem.rows.find((page) => page.id === id);
          if (!row) throw new Error('Page missing from fixture');
          return `${row.parentId ? `${path(row.parentId)}/` : ''}${row.slug}`;
        };
        return mem.rows.filter((row) => !where.id || where.id.in.includes(row.id)).map((row) => ({ id: row.id, path: path(row.id), kind: row.kind }));
      },
    },
    branch: { deleteMany: vi.fn(async () => ({ count: 1 })) },
    language: { findUniqueOrThrow: vi.fn(async () => ({ code: 'en' })) },
  },
}));
vi.mock('../branches', () => ({
  captureImportDraft: vi.fn(async () => 'snapshot'),
  createImportReplacementBranch: vi.fn(async () => ({ id: 'import-branch' })),
  promoteImportReplacementBranch: vi.fn(async () => ({})),
}));
vi.mock('../projects', () => ({ assertProjectInOrg: vi.fn(async () => ({ id: 'project', config: null })) }));
vi.mock('../assets', () => ({ findImportedAsset: vi.fn(async () => ({ url: 'https://cdn.example/stored.png' })), storeAsset: vi.fn() }));
vi.mock('./github', () => ({
  getGitHubDefaultBranch: async () => 'main',
  getGitHubSnapshot: async () => ({ revision: 'pinned-commit', files: [...mem.repoFiles.keys()].map((path) => ({ path, type: 'blob' as const })) }),
  getGitHubTextFile: async (_owner: string, _name: string, _branch: string, path: string) => {
    expect(_branch).toBe('pinned-commit');
    return mem.failing.has(path) ? null : (mem.repoFiles.get(path) ?? null);
  },
  githubRawUrl: (_owner: string, _name: string, _branch: string, path: string) =>
    `https://raw.githubusercontent.com/acme/docs/main/${path.split('/').map(encodeURIComponent).join('/')}`,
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
  ensureGroupPage: async (_target: unknown, group: { parentId: string | null; title: string; slug: string; position?: number }) => {
    const found = mem.rows.find((row) => row.kind === 'GROUP' && row.parentId === group.parentId && row.slug === group.slug);
    if (found) return found.id;
    const row = { id: `row-${mem.nextId++}`, kind: 'GROUP' as const, ...group };
    mem.rows.push(row);
    return row.id;
  },
  reserveImportPage: async (
    _target: unknown,
    page: { parentId: string | null; slug: string; title: string; content?: string; config?: Record<string, unknown>; hidden?: boolean },
  ) => {
    const found = mem.rows.find((row) => row.kind === 'PAGE' && row.parentId === page.parentId && row.slug === page.slug);
    if (found) {
      Object.assign(found, page);
      return { outcome: 'updated' as const, id: found.id };
    }
    const row = { id: `row-${mem.nextId++}`, kind: 'PAGE' as const, ...page };
    mem.rows.push(row);
    return { outcome: 'imported' as const, id: row.id };
  },
}));

import { prisma } from '@nibleaf/database';
import { AppError } from '@/errors';
import { createImportReplacementBranch, promoteImportReplacementBranch } from '../branches';
import { gitbookImporter } from './gitbook';
import { importFailure } from './import-failure';
import { startImportProgress } from './types';

const runImport = (input: Partial<GitbookImportBody> = {}): Promise<ImportSummary> =>
  gitbookImporter.run({ organizationId: 'org', projectId: 'project', input: { repo: 'acme/docs', branch: 'main', ...input } as GitbookImportBody });

const page = (slug: string) => mem.rows.find((row) => row.slug === slug);

beforeEach(() => {
  vi.clearAllMocks();
  mem.reset();
});

describe('gitbook importer', () => {
  it('imports a Git Sync space with nested pages, sections, blocks, links, images, and redirects', async () => {
    mem.repoFiles.set('.gitbook.yaml', 'root: ./docs/\nredirects:\n  old-setup: guides/setup.md\n');
    mem.repoFiles.set(
      'docs/SUMMARY.md',
      '# Table of contents\n\n* [Welcome](README.md)\n\n## Guides\n\n* [Guides](guides/README.md)\n  * [Setup](guides/setup.md "Set up")\n',
    );
    mem.repoFiles.set('docs/README.md', '---\ndescription: Start here\n---\n\n# Welcome\n\nSee [setup](guides/setup.md#install).\n');
    mem.repoFiles.set('docs/guides/README.md', '# Guides\n\n{% content-ref url="setup.md" %}\n[setup.md](setup.md)\n{% endcontent-ref %}\n');
    mem.repoFiles.set(
      'docs/guides/setup.md',
      '---\nhidden: true\nlayout:\n  width: wide\n---\n\n# Setting up\n\n{% hint style="warning" %}\nBack up first.\n{% endhint %}\n\n<figure><img src="../.gitbook/assets/image (1).png" alt="Screen"><figcaption><p>The screen</p></figcaption></figure>\n\n{% include "../.gitbook/includes/support.md" %}\n',
    );
    mem.repoFiles.set('docs/.gitbook/assets/image (1).png', 'binary');
    mem.repoFiles.set('docs/.gitbook/includes/support.md', '---\ntitle: Support\n---\n\nContact support.');

    const summary = await runImport();

    expect(summary).toMatchObject({ imported: 3, updated: 0, skipped: 0, assetsImported: 0, assetsSkipped: 0 });
    expect(page('welcome')).toMatchObject({ parentId: null, title: 'Welcome', description: 'Start here', position: 0 });
    expect(page('welcome')?.content).toBe('See [setup](/guides/setup#install).');

    const guides = page('guides');
    expect(guides).toMatchObject({ parentId: null, config: { category: 'Guides', categoryOrder: 1 }, position: 1 });
    expect(guides?.content).toBe('<Card title="setup.md" href="/guides/setup"></Card>');

    const setup = page('setup');
    expect(setup).toMatchObject({
      parentId: guides?.id,
      title: 'Setting up',
      hidden: true,
      config: { sidebarTitle: 'Set up', mode: 'wide' },
    });
    expect(setup?.content).toBe(
      '<Warning>\n\nBack up first.\n\n</Warning>\n\n<Frame caption="The screen">\n\n![Screen](https://cdn.example/stored.png)\n\n</Frame>\n\nContact support.',
    );

    expect(promoteImportReplacementBranch).toHaveBeenCalledWith(
      'project',
      'import-branch',
      {
        redirects: [{ from: '/old-setup', to: '/guides/setup' }],
      },
      'snapshot',
      true,
      expect.arrayContaining([guides?.id, setup?.id]),
      expect.anything(),
    );
  });

  it.each([
    { replaceExisting: undefined, preserve: true },
    { replaceExisting: false, preserve: true },
    { replaceExisting: true, preserve: false },
  ])('keeps the existing pages unless asked to replace the draft ($replaceExisting)', async ({ replaceExisting, preserve }) => {
    mem.repoFiles.set('README.md', '# Home\n');
    const { warnings } = await runImport({ replaceExisting });
    expect(warnings.some((warning) => warning.startsWith('Replaced the existing draft navigation'))).toBe(!preserve);
    expect(createImportReplacementBranch).toHaveBeenCalledWith('project', 'gitbook', preserve);
    expect(promoteImportReplacementBranch).toHaveBeenCalledWith(
      'project',
      'import-branch',
      undefined,
      'snapshot',
      preserve,
      expect.any(Array),
      expect.anything(),
    );
  });

  it('infers navigation from folders when SUMMARY.md is absent', async () => {
    mem.repoFiles.set('README.md', '# Home\n');
    mem.repoFiles.set('reference/api.md', '# API\n');
    const summary = await runImport();
    expect(summary.imported).toBe(2);
    expect(summary.warnings).toContain('No SUMMARY.md found — navigation was inferred from folders and file names.');
    const group = mem.rows.find((row) => row.kind === 'GROUP');
    expect(group).toMatchObject({ slug: 'reference', title: 'Reference' });
    expect(page('api')).toMatchObject({ parentId: group?.id, title: 'API' });
  });

  it('keeps links and redirects off pages that could not be downloaded', async () => {
    mem.repoFiles.set('.gitbook.yaml', 'redirects:\n  old: broken.md\n');
    mem.repoFiles.set('SUMMARY.md', '* [Home](README.md)\n* [Broken](broken.md)\n');
    mem.repoFiles.set('README.md', '# Home\n\nSee [broken](broken.md).\n');
    mem.repoFiles.set('broken.md', '# Broken\n');
    mem.failing.add('broken.md');

    await expect(runImport({ replaceExisting: true })).rejects.toThrow(/source content is missing/);
    expect(promoteImportReplacementBranch).not.toHaveBeenCalled();
  });

  it('rejects repositories without any GitBook content', async () => {
    mem.repoFiles.set('src/index.ts', 'export {};');
    await expect(runImport()).rejects.toThrow(/GitBook Git Sync repository/);
    expect(promoteImportReplacementBranch).not.toHaveBeenCalled();
  });
});

it.each([true, false])('does not promote when all source pages fail (replace=%s)', async (replaceExisting) => {
  mem.repoFiles.set('README.md', '# Home');
  mem.failing.add('README.md');
  await expect(runImport({ replaceExisting })).rejects.toThrow(/source content is missing/);
  expect(promoteImportReplacementBranch).not.toHaveBeenCalled();
});

it('does not promote when reusable source is unavailable', async () => {
  mem.repoFiles.set('README.md', '# Home\n\n{% include "missing.md" %}');
  await expect(runImport({ replaceExisting: true })).rejects.toThrow(/source content is missing/);
  expect(promoteImportReplacementBranch).not.toHaveBeenCalled();
});

it('does not promote when SUMMARY references an absent source file', async () => {
  mem.repoFiles.set('SUMMARY.md', '* [Absent](absent.md)');
  await expect(runImport({ replaceExisting: true })).rejects.toThrow(/source content is missing/);
  expect(promoteImportReplacementBranch).not.toHaveBeenCalled();
});

it('stops include budget overruns before promotion', async () => {
  mem.repoFiles.set('README.md', `# Home\n\n${'{% include "part.md" %}'.repeat(10_001)}`);
  mem.repoFiles.set('part.md', 'text');
  await expect(runImport({ replaceExisting: true })).rejects.toThrow(/include budget/);
  expect(promoteImportReplacementBranch).not.toHaveBeenCalled();
});

it('rejects an oversized expanded page before conversion or promotion', async () => {
  mem.repoFiles.set('README.md', '# Home\n\n{% include "part.md" %}{% include "part.md" %}');
  mem.repoFiles.set('part.md', 'x'.repeat(1024 * 1024 + 1));
  await expect(runImport()).rejects.toMatchObject({ code: 'import:limit', details: { path: 'README.md' } });
  expect(mem.rows).toHaveLength(0);
  expect(promoteImportReplacementBranch).not.toHaveBeenCalled();
});
it('names a missing navigation file', async () => {
  mem.repoFiles.set('SUMMARY.md', '* [Missing](missing.md)');
  await expect(runImport()).rejects.toMatchObject({ details: { path: 'missing.md' } });
});

it('keeps the address of an include out of the answer, and names the file that holds it', async () => {
  mem.repoFiles.set('README.md', '# Home\n\n{% include "https://user:SECRET@files.example/a.md?token=SECRET" %}');
  const error = await runImport().catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(AppError);
  expect(JSON.stringify((error as AppError).toJSON())).not.toMatch(/SECRET|files\.example/);
  expect(error).toMatchObject({ details: { path: 'README.md' } });
});

it.each([
  ['a nested include', 'README.md', '../docs/my%20file.md', { path: '../docs/my%20file.md', sourceFile: 'README.md' }],
  ['a file name that holds a token', 'private?token=SECRET.md', 'missing.md', { path: 'missing.md' }],
  ['a file name and a reference that both do', 'private?token=SECRET.md', 'https://host/a.md?token=SECRET', {}],
  ['a credential longer than what is shown', 'README.md', `SECRET${'a'.repeat(194)}@host/a.md`, { path: 'README.md' }],
])('checks the missing include details for %s', async (_case, file, reference, details) => {
  mem.repoFiles.set(file, `# Page\n\n{% include "${reference}" %}`);
  const error = await runImport().catch((caught: unknown) => caught);
  expect(error).toMatchObject({ code: 'import:incomplete' });
  expect((error as AppError).details).toEqual(details);
  expect(JSON.stringify((error as AppError).toJSON())).not.toContain('SECRET');
});

it.each([
  ['cannot be downloaded', () => mem.failing.add('private?token=SECRET.md'), 'import:incomplete'],
  ['is too large', () => mem.repoFiles.set('private?token=SECRET.md', 'x'.repeat(2 * 1024 * 1024 + 1)), 'import:limit'],
])('keeps the name of a page that %s out of the answer', async (_case, prepare, code) => {
  mem.repoFiles.set('private?token=SECRET.md', '# Page');
  prepare();
  const error = await runImport().catch((caught: unknown) => caught);
  expect(error).toMatchObject({ code });
  expect(JSON.stringify((error as AppError).toJSON())).not.toContain('SECRET');
});

it('keeps a query in a navigation entry out of the answer', async () => {
  mem.repoFiles.set('README.md', '# Home');
  mem.repoFiles.set('SUMMARY.md', '* [Missing](missing?token=SECRET.md)');
  const error = await runImport().catch((caught: unknown) => caught);
  expect(error).toMatchObject({ code: 'import:incomplete' });
  expect(JSON.stringify((error as AppError).toJSON())).not.toContain('SECRET');
});

it('reports the unchanged navigation limit before promotion', async () => {
  for (let index = 0; index < 501; index++) mem.repoFiles.set(`p${index}.md`, `# Page ${index}`);
  mem.repoFiles.set('SUMMARY.md', Array.from({ length: 501 }, (_, index) => `* [Page ${index}](p${index}.md)`).join('\n'));
  await expect(runImport()).rejects.toMatchObject({ code: 'import:limit', details: { limit: 500 } });
  expect(promoteImportReplacementBranch).not.toHaveBeenCalled();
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
  mem.repoFiles.set('README.md', '# Home');
  mem.writeError = new Error('write failed');
  cleanUp();
  const error = await gitbookImporter
    .run({ organizationId: 'org', projectId: 'project', progress, input: { repo: 'acme/docs', branch: 'main' } })
    .catch((caught: unknown) => caught);
  expect(error).toMatchObject({ message: 'write failed' });
  expect(progress).toEqual({ stage: 'pages', mayHaveChanged: true });
  // The real discardImportStaging ran: only it asks for the mark.
  expect(prisma.branch.deleteMany).toHaveBeenCalledWith({ where: expect.objectContaining({ importStagingAt: { not: null } }) });
  expect(log).toHaveBeenCalledTimes(logged);
  if (logged) {
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'project', importer: 'gitbook', stage: 'clean-up', cause: expect.objectContaining({ code: 'P1001' }) }),
      expect.any(String),
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain('SECRET');
  }
  expect(importFailure(error, { projectId: 'project', importer: 'gitbook', progress })).toMatchObject({
    code: 'import:failed',
    details: { mayHaveChanged: true },
  });
});

it('keeps link locations without credentials, queries or fragments in GitBook warnings and fidelity issues', async () => {
  mem.repoFiles.set('SUMMARY.md', '* [Home](README.md)\n* [Other](https://example.invalid/nav.json?token=fixture#private)');
  mem.repoFiles.set('README.md', '# Home\n\n[Lost](missing.md?token=fixture#private) [Also lost](missing.md?token=fixture2#private)');
  const result = await runImport();
  expect(result.warnings.join(' ')).toContain('https://example.invalid/nav.json');
  expect(result.fidelityIssues).toEqual(new Array(2).fill({ kind: 'link', page: 'README.md', reference: 'missing.md' }));
  expect(JSON.stringify(result)).not.toMatch(/fixture|private|\?/);
});
