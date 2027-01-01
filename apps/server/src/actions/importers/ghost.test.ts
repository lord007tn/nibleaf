import { beforeEach, expect, it, vi } from 'vitest';

const log = vi.hoisted(() => vi.fn());
vi.mock('@nibleaf/logger', async (original) => ({
  ...(await original<typeof import('@nibleaf/logger')>()),
  createLogger: () => ({ error: log, warn: log }),
}));
vi.mock('../projects', () => ({ assertProjectInOrg: vi.fn(async () => ({ id: 'project' })) }));
vi.mock('@nibleaf/database', () => ({ prisma: { branch: { deleteMany: vi.fn(async () => ({ count: 1 })) } } }));
vi.mock('../branches', () => ({
  captureImportDraft: vi.fn(async () => 'original-draft'),
  createImportReplacementBranch: vi.fn(async () => ({ id: 'isolated-ghost' })),
  promoteImportReplacementBranch: vi.fn(),
}));
vi.mock('../languages', () => ({ listLanguages: vi.fn(async () => [{ id: 'en', code: 'en', isDefault: true }]) }));
vi.mock('../assets', () => ({ findImportedAsset: vi.fn(async () => ({ url: '/stored.png' })), storeAsset: vi.fn() }));
vi.mock('./persistence', () => ({
  removeImportPlaceholders: vi.fn(async () => 0),
  ensureGroupPage: vi.fn(async () => 'blog'),
  upsertLeafPage: vi.fn(async () => 'imported'),
}));

import { prisma } from '@nibleaf/database';
import { promoteImportReplacementBranch } from '../branches';
import { ghostImporter } from './ghost';
import { importFailure } from './import-failure';
import { upsertLeafPage } from './persistence';
import { startImportProgress } from './types';

beforeEach(() => vi.clearAllMocks());

it('names affected titles once, counts skipped statuses and keeps card text out of the summary and page', async () => {
  const html = '<!--kg-gated-block:begin nonMember:false -->private<!--kg-gated-block:end-->';
  const result = await ghostImporter.run({
    organizationId: 'org',
    projectId: 'project',
    input: {
      posts: [
        { title: 'One', html: html.repeat(2), excerpt: 'private' },
        { title: 'Two', type: 'page', html },
        { title: 'Private draft', status: 'draft', visibility: 'members' },
        ...['scheduled', 'sent'].map((status) => ({ title: status, status })),
      ],
    },
  });
  expect(result.skipped).toBe(3);
  expect(result.warnings).toContain('Left out member-only text from 2 posts: One (/one), Two (/two).');
  expect(JSON.stringify([result, vi.mocked(upsertLeafPage).mock.calls])).not.toMatch(/private|kg-gated-block/);
});

it('counts every affected post but only names the first 20 with bounded titles', async () => {
  const posts = Array.from({ length: 23 }, (_, index) => ({
    title: index ? `Post ${index + 1}` : 'A'.repeat(500),
    html: '<!--kg-gated-block:begin nonMember:false -->private<!--kg-gated-block:end-->',
  }));
  const result = await ghostImporter.run({ organizationId: 'org', projectId: 'project', input: { posts } });
  const warning = result.warnings.find((text) => text.includes('23 posts'));
  expect(warning).toContain('Post 20 (/post-20) and 3 more.');
  expect(warning).not.toContain('Post 21');
  expect(warning).not.toContain('A'.repeat(101));
});

it('uses the interface language for a single affected post', async () => {
  const result = await ghostImporter.run({
    organizationId: 'org',
    projectId: 'project',
    locale: 'ar',
    input: { posts: [{ title: 'One', html: '<!--kg-gated-block:begin nonMember:true -->private' }] },
  });
  expect(result.warnings).toContain('استُبعد النص المخصّص للأعضاء فقط من منشور واحد: One (/one).');
});

it('imports a public Ghost post through conversion, image reuse, and persistence', async () => {
  const result = await ghostImporter.run({
    organizationId: 'org',
    projectId: 'project',
    input: {
      db: [
        {
          meta: { version: '5.82.0' },
          data: {
            posts: [
              {
                id: 'post',
                title: 'Welcome',
                slug: 'welcome',
                status: 'published',
                html: '<p>Hello</p><img src="https://images.example/welcome.png">',
              },
            ],
          },
        },
      ],
    },
  });
  expect(result).toMatchObject({ imported: 1, assetsSkipped: 0 });
  expect(promoteImportReplacementBranch).toHaveBeenCalledWith(
    'project',
    'isolated-ghost',
    undefined,
    'original-draft',
    true,
    undefined,
    expect.anything(),
  );
  expect(upsertLeafPage).toHaveBeenCalledWith(
    { projectId: 'project', branchId: 'isolated-ghost', languageId: 'en' },
    expect.objectContaining({ title: 'Welcome', content: expect.stringContaining('/stored.png') }),
  );
});

it('discards staged Ghost pages after a conversion/persistence failure without promoting them', async () => {
  vi.mocked(upsertLeafPage).mockRejectedValueOnce(new Error('write failed'));
  const progress = startImportProgress();
  await expect(
    ghostImporter.run({
      progress,
      organizationId: 'org',
      projectId: 'project',
      input: { posts: [{ id: 'one', title: 'One', slug: 'one', html: '<p>One</p>' }] },
    }),
  ).rejects.toThrow('write failed');
  expect(progress).toEqual({ stage: 'pages', mayHaveChanged: false });
  expect(promoteImportReplacementBranch).not.toHaveBeenCalled();
  expect(prisma.branch.deleteMany).toHaveBeenCalledWith({
    where: { id: { in: ['isolated-ghost'] }, projectId: 'project', isDefault: false, importStagingAt: { not: null } },
  });
});

it.each([
  ['empty collections', []],
  ['only members-only posts', [{ id: 'one', title: 'One', slug: 'one', status: 'published', visibility: 'members', html: '<p>One</p>' }]],
])('says an export with %s has nothing to import', async (_case, posts) => {
  await expect(ghostImporter.run({ organizationId: 'org', projectId: 'project', input: { posts } })).rejects.toMatchObject({
    code: 'http:bad_request',
    details: { reason: 'ghost_empty' },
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
  vi.mocked(upsertLeafPage).mockRejectedValueOnce(new Error('write failed'));
  const input = { posts: [{ id: 'one', title: 'One', slug: 'one', html: '<p>One</p>' }] };
  cleanUp();
  const error = await ghostImporter.run({ organizationId: 'org', projectId: 'project', progress, input }).catch((caught: unknown) => caught);
  expect(error).toMatchObject({ message: 'write failed' });
  expect(progress).toEqual({ stage: 'pages', mayHaveChanged: true });
  // The real discardImportStaging ran: only it asks for the mark.
  expect(prisma.branch.deleteMany).toHaveBeenCalledWith({ where: expect.objectContaining({ importStagingAt: { not: null } }) });
  expect(log).toHaveBeenCalledTimes(logged);
  if (logged) {
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'project', importer: 'ghost', stage: 'clean-up', cause: expect.objectContaining({ code: 'P1001' }) }),
      expect.any(String),
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain('SECRET');
  }
  expect(importFailure(error, { projectId: 'project', importer: 'ghost', progress })).toMatchObject({
    code: 'import:failed',
    details: { mayHaveChanged: true },
  });
});

it('keeps the omitted post count without quoting a signed URL from a Ghost title', async () => {
  const posts = [{ title: 'https://example.invalid/post?token=fixture#private', html: '<!--kg-gated-block:begin nonMember:true -->private' }];
  const result = await ghostImporter.run({ organizationId: 'org', projectId: 'project', input: { posts } });
  expect(result.warnings.join(' ')).toContain('1 post');
  expect(JSON.stringify(result)).not.toMatch(/fixture|private|\?/);
});
