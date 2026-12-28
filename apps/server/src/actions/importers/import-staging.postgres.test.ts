import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const source = vi.hoisted(() => ({ files: new Map<string, string>(), beforePage: async (): Promise<void> => undefined }));
vi.mock('./github', () => ({
  getGitHubDefaultBranch: async () => 'main',
  getGitHubSnapshot: async () => ({ revision: 'pinned-source', files: [...source.files.keys()].map((path) => ({ path, type: 'blob' })) }),
  getGitHubTextFile: async (_owner: string, _repo: string, _ref: string, path: string) => {
    if (path.endsWith('.mdx')) await source.beforePage();
    return source.files.get(path) ?? null;
  },
  githubRawUrl: (_owner: string, _repo: string, ref: string, path: string) => `https://raw.githubusercontent.com/synthetic/docs/${ref}/${path}`,
}));
const session = vi.hoisted(() => ({ organizationId: '', userId: '' }));
vi.mock('@/lib/hono/context', async (original) => ({
  ...(await original<typeof import('@/lib/hono/context')>()),
  getContextOrganizationIdOrThrow: () => session.organizationId,
  getContextUserOrThrow: () => ({ id: session.userId }),
}));
vi.mock('@/middlewares/guard', () => {
  const pass = async (_ctx: unknown, next: () => Promise<void>) => next();
  return { isAuthenticated: pass, requireProjectMember: () => pass, requireProjectRole: () => pass };
});

describe.skipIf(process.env.IMPORT_REHEARSAL !== '1')('import staging versions with PostgreSQL', () => {
  let db: typeof import('@nibleaf/database');
  let branches: typeof import('../branches');
  let deployments: typeof import('../deployments');
  let mintlify: typeof import('./mintlify');
  let app: Hono;
  const ownedOrgs: string[] = [];
  const ownedUsers: string[] = [];

  beforeAll(async () => {
    db = await import('@nibleaf/database');
    branches = await import('../branches');
    deployments = await import('../deployments');
    mintlify = await import('./mintlify');
    const { AppError } = await import('@/errors');
    const comments = (await import('@/modules/app/comments/handlers')).default;
    app = new Hono()
      .route('/projects/:projectId/comments', comments)
      .onError((error, ctx) => (error instanceof AppError ? ctx.json(error.toJSON(), error.status) : ctx.json({ error: String(error) }, 500)));
  }, 60_000);
  afterAll(async () => {
    if (!db) return;
    await db.prisma.project.deleteMany({ where: { organizationId: { in: ownedOrgs } } });
    await db.prisma.organization.deleteMany({ where: { id: { in: ownedOrgs } } });
    await db.prisma.user.deleteMany({ where: { id: { in: ownedUsers } } });
    await db.prisma.$disconnect();
  });

  const fixture = async () => {
    source.beforePage = async () => undefined;
    source.files = new Map([
      ['docs.json', JSON.stringify({ navigation: [{ group: 'Guides', pages: ['intro'] }] })],
      ['intro.mdx', '---\ntitle: Introduction\n---\n# Not reviewed yet'],
    ]);
    const org = await db.prisma.organization.create({ data: { name: 'Synthetic import staging' } });
    ownedOrgs.push(org.id);
    const user = await db.prisma.user.create({ data: { name: 'Writer', email: `${randomUUID()}@example.test` } });
    ownedUsers.push(user.id);
    Object.assign(session, { organizationId: org.id, userId: user.id });
    const project = await db.prisma.project.create({ data: { organizationId: org.id, name: 'Import staging', slug: `staging-${randomUUID()}` } });
    const main = await db.prisma.branch.create({ data: { projectId: project.id, name: 'main', isDefault: true } });
    const language = await db.prisma.language.create({ data: { projectId: project.id, code: 'en', label: 'English', isDefault: true } });
    const page = await db.prisma.page.create({
      data: {
        projectId: project.id,
        branchId: main.id,
        languageId: language.id,
        title: 'Welcome',
        slug: 'welcome',
        path: 'welcome',
        content: 'Hello',
      },
    });
    const run = (replaceExisting = false) =>
      mintlify.mintlifyImporter.run({
        organizationId: org.id,
        projectId: project.id,
        userId: user.id,
        input: { repo: 'synthetic/docs', replaceExisting },
      });
    const comment = (pageId: string) =>
      app.request(`/projects/${project.id}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: 'Please check this', pageId }),
      });
    return { org, user, project, main, language, page, run, comment };
  };

  /** Runs `look` while an import has pages in its staging versions. */
  const duringImport = async <T>(run: () => Promise<unknown>, look: () => Promise<T>): Promise<T[]> => {
    const seen: T[] = [];
    source.beforePage = async () => {
      seen.push(await look());
    };
    await run();
    expect(seen.length).toBeGreaterThan(0);
    return seen;
  };

  it('does not publish the staging version of a running import', async () => {
    const { project, run } = await fixture();
    const published = await duringImport(run, async () =>
      (await deployments.getCurrentSnapshot(project.id)).project.versions.map((version) => version.name),
    );
    expect(new Set(published.flat())).toEqual(new Set(['main']));
  });

  it('does not publish the new versions of a running Mintlify import with versions', async () => {
    const { project, run } = await fixture();
    source.files.set(
      'docs.json',
      JSON.stringify({
        navigation: {
          versions: [
            { version: 'v2', default: true, pages: ['intro'] },
            { version: 'v1', pages: ['old'] },
          ],
        },
      }),
    );
    source.files.set('old.mdx', '---\ntitle: Old\n---\nOld text');
    const names = async () => (await deployments.getCurrentSnapshot(project.id)).project.versions.map((version) => version.name);
    const published = await duringImport(run, names);
    expect(new Set(published.flat())).toEqual(new Set(['main']));
    // Finished, the import adds the version under the source's name.
    expect(await names()).toEqual(['main', 'v1']);
  });

  it('refuses a comment on a page of the staging version', async () => {
    const { project, main, run, comment } = await fixture();
    const statuses = await duringImport(run, async () => {
      const staged = await db.prisma.page.findFirstOrThrow({ where: { projectId: project.id, branchId: { not: main.id } } });
      const response = await comment(staged.id);
      return { status: response.status, code: ((await response.json()) as { error?: { code?: string } }).error?.code };
    });
    expect(statuses.every(({ status, code }) => status === 409 && code === 'branch:importing')).toBe(true);
    expect(await db.prisma.comment.count({ where: { projectId: project.id } })).toBe(0);
  });

  it.each(['gitbook', 'mintlify', 'ghost'])('neither lists nor publishes the version a stopped server left behind (%s)', async (kind) => {
    const { project } = await fixture();
    // The server stops here: nothing promotes or deletes this version.
    await branches.createImportReplacementBranch(project.id, kind, true);
    expect((await branches.listBranches(project.id)).map((branch) => branch.name)).toEqual(['main']);
    expect((await deployments.getCurrentSnapshot(project.id)).project.versions.map((version) => version.name)).toEqual(['main']);
  });
});
