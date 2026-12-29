import { beforeEach, expect, it, vi } from 'vitest';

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
import { upsertLeafPage } from './persistence';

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
        ...['draft', 'scheduled', 'sent'].map((status) => ({ title: status, status })),
      ],
    },
  });
  expect(result.skipped).toBe(3);
  expect(result.warnings).toContain('Left out member-only text from 2 posts: One, Two.');
  expect(JSON.stringify([result, vi.mocked(upsertLeafPage).mock.calls])).not.toMatch(/private|kg-gated-block/);
});

it('uses the interface language for a single affected post', async () => {
  const result = await ghostImporter.run({
    organizationId: 'org',
    projectId: 'project',
    locale: 'ar',
    input: { posts: [{ title: 'One', html: '<!--kg-gated-block:begin nonMember:true -->private' }] },
  });
  expect(result.warnings).toContain('استُبعد النص المخصّص للأعضاء فقط من منشور واحد: One.');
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
  await expect(
    ghostImporter.run({
      organizationId: 'org',
      projectId: 'project',
      input: { posts: [{ id: 'one', title: 'One', slug: 'one', html: '<p>One</p>' }] },
    }),
  ).rejects.toThrow('write failed');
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
