import { expect, it, vi } from 'vitest';

const db = vi.hoisted(() => {
  const branches = [
    { id: 'main', name: 'main', isDefault: true, importStagingAt: null },
    { id: 'staging', name: 'import-gitbook-a', isDefault: false, importStagingAt: new Date() },
  ];
  const page = (id: string, branchId: string) => ({
    id,
    branchId,
    parentId: null,
    kind: 'PAGE',
    title: id,
    slug: id,
    path: id,
    content: 'Text',
    position: 0,
    hidden: false,
    createdAt: new Date(),
    updatedAt: new Date(),
    language: { code: 'en' },
  });
  return { branches, pages: [page('welcome', 'main'), page('unfinished', 'staging')], create: vi.fn() };
});
vi.mock('@/env', () => ({ env: { NODE_ENV: 'test' } }));
vi.mock('@nibleaf/auth/server', () => ({ auth: {} }));
vi.mock('@nibleaf/logger', () => ({ logger: { info: vi.fn(), error: vi.fn() } }));
vi.mock('@nibleaf/database', () => ({
  prisma: {
    user: { findUnique: async () => ({ id: 'user' }) },
    member: { findFirst: async () => ({ organizationId: 'org' }) },
    // Both answer the import filter as the database would.
    project: {
      findFirst: async ({ include }: { include: { branches: { where?: { importStagingAt?: null } } } }) => ({
        id: 'project',
        name: 'Docs',
        slug: 'docs',
        description: null,
        icon: null,
        config: {},
        languages: [{ code: 'en', label: 'English', direction: 'LTR', isDefault: true, enabled: true, config: null, projectTranslations: [] }],
        branches: db.branches.filter((branch) => include.branches.where?.importStagingAt !== null || branch.importStagingAt === null),
      }),
    },
    page: {
      findMany: async ({ where }: { where: { branch?: { importStagingAt?: null } } }) =>
        db.pages.filter((page) => where.branch?.importStagingAt !== null || page.branchId === 'main'),
    },
    deployment: { findFirst: async () => null, create: db.create },
  },
}));

it('leaves the version an import is filling out of the demo publish', async () => {
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  try {
    await import('./index');
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
  } finally {
    exit.mockRestore();
  }
  const published = db.create.mock.calls[0]?.[0].data;
  expect(published.snapshot.project.versions.map(({ id }: { id: string }) => id)).toEqual(['main']);
  expect(published.snapshot.pages.map(({ id }: { id: string }) => id)).toEqual(['welcome']);
  expect(published.pagesCount).toBe(1);
});
