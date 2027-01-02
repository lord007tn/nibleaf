import { createHash, createHmac, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import type { Prisma } from '@nibleaf/database';
import { PAGE_REVISION_MAX_BYTES } from '@nibleaf/shared/page-history';
import { MAX_PAGE_CONTENT_BYTES } from '@nibleaf/shared/page-limits';
import { findBrokenInternalLinks } from '@nibleaf/shared/publish-checks';
import { themeRepositoryOwnershipForPath } from '@nibleaf/shared/theme-repository';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { renameConflict } from './failure';

// The provider, credential crypto and queue are the only fakes: pages, the
// file ledger, locks, cascades and transactions are real PostgreSQL.
const remote = vi.hoisted(() => ({
  repository: null as Repository | null,
  /** GitHub answers no question about an earlier commit. */
  versionsUnavailable: false,
  beforeCommit: null as (() => Promise<void>) | null,
  provider: null as import('./github').GitHubProvider | null,
  writtenTree: [] as { path: string; mode: string; sha: string | null }[],
  rawFile: null as Buffer | null,
  timeoutRef: '',
  noCompare: false,
  compare: vi.fn(async (_url: string) => Response.json({ files: [] })),
  /** Pull request 1: its state on GitHub and the description Nibleaf last wrote. Number 2 is open, from `feature`. */
  pullState: 'open',
  pullNumber: 1,
  pulls: new Map<number, { headRepository?: string; baseBranch?: string; state: string }>(),
  reads: [] as number[],
  failRead: 0,
  pullBody: '',
  /** Runs while a preview is built; what it throws fails the build. */
  whilePreviewBuilds: null as (() => void) | null,
  /** Runs once, when GitHub has answered about a pull request and before Nibleaf reads the answer. */
  onceAnswered: null as (() => Promise<void>) | null,
}));
const answered = async <T>(answer: T): Promise<T> => {
  const run = remote.onceAnswered;
  remote.onceAnswered = null;
  await run?.();
  return answer;
};
/** A repository with real branches and commits, for the tests that follow a whole connection. */
const blobBytes = (content: string) => (remote.rawFile?.toString('utf8') === content ? remote.rawFile : Buffer.from(content));
const blobSha = (content: string) => {
  const bytes = blobBytes(content);
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
};
type Repository = { commits: Map<string, Map<string, string>>; heads: Map<string, string> };
vi.mock('@nibleaf/bullmq', () => ({
  createJob: vi.fn(),
  getJob: vi.fn(),
  QueueNames: { GIT: 'git' },
  QUEUE_CONFIGS: { git: { operationClaimTimeout: 12 * 60 * 1000 } },
}));
// One-way import source: public GitHub files served from memory.
const publicRepo = vi.hoisted(() => ({ files: new Map<string, string | null>() }));
vi.mock('../importers/github', () => ({
  listGitHubFiles: async () => [...publicRepo.files.keys()].map((path) => ({ path, type: 'blob' as const })),
  getGitHubTextFile: async (_owner: string, _repo: string, _branch: string, path: string) => publicRepo.files.get(path) ?? null,
}));
vi.mock('./crypto', () => ({ decryptGitSecret: () => 'token', encryptGitSecret: (value: string) => value, gitCredentialFingerprint: () => 'fp' }));
vi.mock('./github', () => ({
  GitHubProvider: class {
    verifyWriteAccess = async () => undefined;
    canWritePath = (repository: string, ref: string, path: string) => remote.provider?.canWritePath(repository, ref, path) ?? true;
    getBranchSha = async (_repository: string, branch: string) =>
      remote.repository ? (remote.repository.heads.get(branch) ?? null) : branch === 'main' ? 'base-sha' : 'head-sha';
    // The same file filter as the real client.
    listThemeRepositoryFiles = async (_repository: string, ref: string, contentPath: string) => {
      if (ref === remote.timeoutRef) throw new Error('network timeout');
      return remote.repository
        ? [...(remote.repository.commits.get(ref) ?? [])]
            .filter(([path]) => themeRepositoryOwnershipForPath(path, contentPath) !== null)
            .map(([path, content]) =>
              blobBytes(content).length > 2_000_000
                ? { path, sha: blobSha(content), content: '', tooLarge: true as const }
                : { path, sha: blobSha(content), content },
            )
        : [];
    };
    listFileVersions = async (_repository: string, ref: string) => {
      const commit = remote.repository?.commits.get(ref);
      if (remote.versionsUnavailable || (remote.repository && !commit)) return null;
      return new Map([...(commit ?? [])].map(([path, content]) => [path, blobSha(content)]));
    };
    listMarkdownFiles = async () => [];
    listRemovedFiles = remote.noCompare
      ? undefined
      : async (repository: string, base: string, head: string) => {
          const { GitHubProvider } = await vi.importActual<typeof import('./github')>('./github');
          return new GitHubProvider('token', (url) => remote.compare(String(url))).listRemovedFiles(repository, base, head);
        };
    createCommit = async (input: { baseSha: string; files: Array<{ path: string; content: string | null }> }) => {
      await remote.beforeCommit?.();
      if (remote.provider) {
        await remote.provider.createCommit(input as import('./types').GitCommitInput);
        expect(remote.writtenTree.map(({ path, sha }) => ({ path, sha }))).toEqual(
          input.files.map(({ path, content }) => ({ path, sha: content === null ? null : blobSha(content) })),
        );
      }
      const files = new Map(remote.repository?.commits.get(input.baseSha));
      for (const { path, content } of input.files) {
        // GitHub refuses a tree that deletes a file its base does not have.
        if (content === null && !files.delete(path)) throw new Error(`GitRPC::BadObjectState: ${path}`);
        if (content !== null) files.set(path, content);
      }
      const sha = `commit-${remote.repository?.commits.size}`;
      remote.repository?.commits.set(sha, files);
      return sha;
    };
    createBranch = async (_repository: string, branch: string, sha: string) => remote.repository?.heads.set(branch, sha);
    updateBranch = async (_repository: string, branch: string, sha: string) => remote.repository?.heads.set(branch, sha);
    getPullRequest = async (_repository: string, number: number) => {
      remote.reads.push(number);
      if (number === remote.failRead) throw new Error('GitHub is unavailable');
      const headBranch = number === 2 ? 'feature' : 'nibleaf/docs';
      return answered({
        number,
        url: `https://github.com/acme/docs/pull/${number}`,
        title: 'Update docs',
        state: number === 2 ? 'open' : number === remote.pullNumber ? remote.pullState : 'closed',
        draft: true,
        baseBranch: 'main',
        headBranch,
        headRepository: 'acme/docs',
        publicRepository: true,
        ...remote.pulls.get(number),
        headSha: remote.repository?.heads.get(headBranch) ?? '',
      });
    };
    upsertDraftPullRequest = async ({ body, ...input }: { title: string; baseBranch: string; headBranch: string; body: string }) => {
      remote.pullBody = body;
      return answered({
        ...input,
        publicRepository: true,
        headRepository: 'acme/docs',
        number: remote.pullNumber,
        url: `https://github.com/acme/docs/pull/${remote.pullNumber}`,
        state: 'open',
        draft: true,
        headSha: remote.repository?.heads.get(input.headBranch) ?? '',
      });
    };
  },
}));
vi.mock('./preview-snapshot', async (importOriginal) => {
  const original = await importOriginal<typeof import('./preview-snapshot')>();
  return {
    gitPreviewSnapshot: (...input: Parameters<typeof original.gitPreviewSnapshot>) => {
      // Without live content it is being stored, not served.
      if (!input[1]) remote.whilePreviewBuilds?.();
      return original.gitPreviewSnapshot(...input);
    },
  };
});

// Opt in only against a migrated scratch database. Fixtures are synthetic and
// cleanup is restricted to the exact organizations this suite creates.
describe.skipIf(process.env.DATA_INTEGRITY_POSTGRES !== '1')('Git sync apply in PostgreSQL', () => {
  let db: typeof import('@nibleaf/database');
  let apply: typeof import('./apply');
  let workflow: typeof import('./workflow');
  let pages: typeof import('../pages');
  let trash: typeof import('../page-trash');
  let content: typeof import('../importers/content');
  let deployments: typeof import('../deployments');
  let branches: typeof import('../branches');
  let gitImport: typeof import('../git-import');
  let persistence: typeof import('../importers/persistence');
  let starterContent: typeof import('@nibleaf/auth/starter-content');
  const organizationIds: string[] = [];
  const userIds: string[] = [];

  beforeAll(async () => {
    db = await import('@nibleaf/database');
    apply = await import('./apply');
    workflow = await import('./workflow');
    pages = await import('../pages');
    trash = await import('../page-trash');
    content = await import('../importers/content');
    deployments = await import('../deployments');
    branches = await import('../branches');
    gitImport = await import('../git-import');
    persistence = await import('../importers/persistence');
    starterContent = await import('@nibleaf/auth/starter-content');
    // Loading the whole server action graph cold can take longer than the
    // default hook timeout on a busy machine.
  }, 120_000);
  afterAll(async () => {
    if (!db) return;
    try {
      await db.prisma.project.deleteMany({ where: { organizationId: { in: organizationIds } } });
      await db.prisma.organization.deleteMany({ where: { id: { in: organizationIds } } });
      await db.prisma.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await db.prisma.$disconnect();
    }
  });

  const fixture = async () => {
    const id = `git-sync-${randomUUID()}`;
    const organization = await db.prisma.organization.create({ data: { name: id } });
    organizationIds.push(organization.id);
    const project = await db.prisma.project.create({ data: { organizationId: organization.id, name: id, slug: id } });
    const branch = await db.prisma.branch.create({ data: { projectId: project.id, name: 'main', isDefault: true } });
    const language = await db.prisma.language.create({ data: { projectId: project.id, code: 'en', label: 'English', isDefault: true } });
    const createPage = (fields: { title: string; slug: string; parentId?: string | null; path?: string; content?: string; position?: number }) =>
      db.prisma.page.create({
        data: {
          projectId: project.id,
          branchId: branch.id,
          languageId: language.id,
          parentId: fields.parentId ?? null,
          title: fields.title,
          slug: fields.slug,
          path: fields.path ?? fields.slug,
          content: fields.content ?? fields.title,
          position: fields.position ?? 0,
        },
      });
    return { project, branch, language, createPage };
  };

  type Fixture = Awaited<ReturnType<typeof fixture>>;
  const observe = async ({ project, branch, language }: Fixture) => {
    const rows = await db.prisma.page.findMany({
      where: { projectId: project.id, branchId: branch.id, languageId: language.id },
      select: {
        id: true,
        parentId: true,
        kind: true,
        updatedAt: true,
        hidden: true,
        config: true,
        title: true,
        content: true,
        description: true,
        icon: true,
      },
    });
    return {
      projectId: project.id,
      contentPath: '',
      branch: { id: branch.id, name: branch.name },
      language: { id: language.id, code: language.code },
      snapshot: { project: { versions: [branch], languages: [language] }, pages: [], generatedAt: '' } as never,
      observed: new Map(rows.map((row) => [row.id, row])),
    };
  };
  const runApply = (context: Awaited<ReturnType<typeof observe>>, changes: import('./apply').GitContentChange[]) =>
    db.prisma.$transaction((tx) => apply.applyGitContentChanges(tx, context, changes), { timeout: 15_000 });
  const conflictPaths = (error: unknown) => (error instanceof apply.GitApplyConflictError ? error.paths : error);
  const isDeadlock = (error: unknown) => /40P01|deadlock/i.test(`${(error as { code?: string })?.code ?? ''} ${String(error)}`);

  it('never deadlocks an updates-only sync against a reorder of the same pages', async () => {
    const setup = await fixture();
    const first = await setup.createPage({ title: 'First', slug: 'first', position: 0 });
    const second = await setup.createPage({ title: 'Second', slug: 'second', position: 1 });
    const failures: unknown[] = [];
    for (let round = 0; round < 25; round++) {
      const context = await observe(setup);
      const order = round % 2 === 0 ? [second, first] : [first, second];
      const results = await Promise.allSettled([
        runApply(context, [
          { type: 'write', path: 'first.mdx', pageId: first.id, content: `---\ntitle: "First"\n---\n\nround ${round}` },
          { type: 'write', path: 'second.mdx', pageId: second.id, content: `---\ntitle: "Second"\n---\n\nround ${round}` },
        ]),
        pages.reorderPages(setup.project.id, { items: order.map((page, position) => ({ id: page.id, parentId: null, position })) }),
      ]);
      expect(results[1]?.status).toBe('fulfilled');
      for (const result of results) if (result.status === 'rejected') failures.push(result.reason);
    }
    // A reorder that commits first legitimately turns the sync into a revision
    // conflict; what must never happen is a deadlock abort.
    expect(failures.filter(isDeadlock)).toEqual([]);
    expect(failures.every((error) => error instanceof apply.GitApplyConflictError)).toBe(true);
  }, 60_000);

  it('turns a dashboard save that commits while the conditional write waits into a conflict', async () => {
    const setup = await fixture();
    const page = await setup.createPage({ title: 'About', slug: 'about', content: 'Original' });
    const context = await observe(setup);

    let release: () => void = () => undefined;
    let held: (pid: number) => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holderPid = new Promise<number>((resolve) => {
      held = resolve;
    });
    // A content-only dashboard save: it locks only this page row (protocol rule 4).
    const save = db.prisma.$transaction(
      async (tx) => {
        await tx.page.update({ where: { id: page.id }, data: { content: 'Saved by the writer' } });
        const [backend] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        held(backend?.pid ?? 0);
        await gate;
      },
      { timeout: 15_000 },
    );
    const pid = await holderPid;
    const sync = runApply(context, [{ type: 'write', path: 'about.mdx', pageId: page.id, content: '---\ntitle: "About"\n---\n\nFrom Git' }]).then(
      () => null,
      (error: unknown) => error,
    );
    let waiting = 0;
    for (let attempt = 0; attempt < 200 && waiting === 0; attempt++) {
      const [row] = await db.prisma.$queryRaw<Array<{ count: number }>>`
        SELECT count(*)::int AS count FROM pg_stat_activity
        WHERE datname = current_database() AND ${pid} = ANY(pg_blocking_pids(pid))`;
      waiting = row?.count ?? 0;
      if (waiting === 0) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(waiting).toBe(1);
    release();
    await save;

    expect(conflictPaths(await sync)).toEqual(['about.mdx']);
    expect((await db.prisma.page.findUniqueOrThrow({ where: { id: page.id } })).content).toBe('Saved by the writer');
  }, 60_000);

  it('never deletes sub-pages with their parent unless Git deleted them too, unchanged', async () => {
    // Git deletes only the parent's file: the parent becomes their folder in place.
    let setup = await fixture();
    let parent = await setup.createPage({ title: 'Guide', slug: 'guide' });
    let child = await setup.createPage({ title: 'Setup', slug: 'setup', parentId: parent.id, path: 'guide/setup' });
    await runApply(await observe(setup), [{ type: 'delete', path: 'guide.mdx', pageId: parent.id }]);
    expect(await db.prisma.page.findUniqueOrThrow({ where: { id: parent.id } })).toMatchObject({ kind: 'GROUP', content: '', path: 'guide' });
    expect(await db.prisma.page.findUniqueOrThrow({ where: { id: child.id } })).toMatchObject({
      kind: 'PAGE',
      parentId: parent.id,
      path: 'guide/setup',
    });

    // Git deletes both, but the child was saved after the merge read: nothing changes.
    setup = await fixture();
    parent = await setup.createPage({ title: 'Guide', slug: 'guide' });
    child = await setup.createPage({ title: 'Setup', slug: 'setup', parentId: parent.id, path: 'guide/setup' });
    const stale = await observe(setup);
    await db.prisma.page.update({ where: { id: child.id }, data: { content: 'Saved by the writer' } });
    const failure = await runApply(stale, [
      { type: 'delete', path: 'guide.mdx', pageId: parent.id },
      { type: 'delete', path: 'guide/setup.mdx', pageId: child.id },
    ]).catch((error: unknown) => error);
    expect(conflictPaths(failure)).toEqual(['guide/setup.mdx']);
    expect(await db.prisma.page.findUniqueOrThrow({ where: { id: parent.id } })).toMatchObject({ kind: 'PAGE', content: 'Guide' });
    expect((await db.prisma.page.findUniqueOrThrow({ where: { id: child.id } })).content).toBe('Saved by the writer');

    // Git deletes both and neither changed: the cascade is safe.
    await runApply(await observe(setup), [
      { type: 'delete', path: 'guide.mdx', pageId: parent.id },
      { type: 'delete', path: 'guide/setup.mdx', pageId: child.id },
    ]);
    expect(await db.prisma.page.count({ where: { id: { in: [parent.id, child.id] } } })).toBe(0);
  }, 60_000);

  it('keeps one import source per path, outside page settings, and drops it with its page', async () => {
    const setup = await fixture();
    const scope = { projectId: setup.project.id, branchId: setup.branch.id, languageId: setup.language.id };
    const page = await setup.createPage({ title: 'Intro', slug: 'intro', content: 'Hello' });
    const other = await setup.createPage({ title: 'Other', slug: 'other' });
    await db.prisma.pageGitImportSource.create({ data: { ...scope, pageId: page.id, path: 'docs/intro.md' } });

    // A path maps to exactly one page per branch/language.
    await expect(db.prisma.pageGitImportSource.create({ data: { ...scope, pageId: other.id, path: 'docs/intro.md' } })).rejects.toMatchObject({
      code: 'P2002',
    });

    // Page settings clearing every override, and a sidebar title plus rename, leave it alone.
    await pages.updatePage(setup.project.id, page.id, { config: null });
    await pages.updatePage(setup.project.id, page.id, { config: { sidebarTitle: 'Start' } });
    await pages.updatePage(setup.project.id, page.id, { title: 'Introduction', config: { sidebarTitle: 'Start' } });
    expect(await db.prisma.pageGitImportSource.findUnique({ where: { pageId: page.id } })).toMatchObject({ path: 'docs/intro.md' });
    expect((await db.prisma.page.findUniqueOrThrow({ where: { id: page.id } })).config).toEqual({ sidebarTitle: 'Start' });

    // The published snapshot never carries the repository path.
    expect(JSON.stringify(await deployments.getCurrentSnapshot(setup.project.id))).not.toContain('docs/intro.md');

    // Deleting the page deletes its source.
    await db.prisma.page.delete({ where: { id: page.id } });
    expect(await db.prisma.pageGitImportSource.count({ where: { pageId: page.id } })).toBe(0);
  }, 60_000);

  it('never writes a page of the synced language that the merge did not read', async () => {
    const setup = await fixture();
    const context = await observe(setup);
    // A writer creates the page after the merge read the tree.
    const page = await setup.createPage({ title: 'Intro', slug: 'intro', content: 'Written by a writer' });

    const failure = await runApply(context, [
      { type: 'write', path: 'intro.mdx', pageId: page.id, content: '---\ntitle: "Intro"\n---\n\nFrom Git' },
    ]).catch((error: unknown) => error);

    expect(conflictPaths(failure)).toEqual(['intro.mdx']);
    expect((await db.prisma.page.findUniqueOrThrow({ where: { id: page.id } })).content).toBe('Written by a writer');
  }, 60_000);

  it('gives up the starter cleanup after the lock timeout and keeps the page', async () => {
    const setup = await fixture();
    const page = await db.prisma.page.create({
      data: {
        projectId: setup.project.id,
        branchId: setup.branch.id,
        languageId: setup.language.id,
        title: starterContent.STARTER_GETTING_STARTED_TITLE,
        icon: starterContent.STARTER_GETTING_STARTED_ICON,
        slug: 'getting-started',
        path: 'getting-started',
        content: starterContent.STARTER_GETTING_STARTED_CONTENT,
      },
    });
    let release: () => void = () => undefined;
    let held: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const locked = new Promise<void>((resolve) => {
      held = resolve;
    });
    // A long structural write (a Git sync) holds the project lock.
    const holder = db.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "project" WHERE "id" = ${setup.project.id} FOR NO KEY UPDATE`;
        held();
        await gate;
      },
      { timeout: 45_000 },
    );
    await locked;
    const started = performance.now();
    try {
      await expect(
        persistence.removeImportPlaceholders({ projectId: setup.project.id, branchId: setup.branch.id, languageId: setup.language.id }),
      ).resolves.toBe(0);
    } finally {
      release();
      await holder;
    }
    const waited = performance.now() - started;
    expect(waited).toBeGreaterThan(9000);
    expect(waited).toBeLessThan(20_000);
    expect(await db.prisma.page.count({ where: { id: page.id } })).toBe(1);
  }, 60_000);

  it('copies one import identity per path when the source branch also holds a stale row for it', async () => {
    const setup = await fixture();
    const current = await setup.createPage({ title: 'Intro', slug: 'intro' });
    const moved = await setup.createPage({ title: 'Intro copy', slug: 'intro-copy' });
    const scope = { projectId: setup.project.id, languageId: setup.language.id, path: 'docs/intro.md' };
    await db.prisma.pageGitImportSource.create({ data: { ...scope, pageId: current.id, branchId: setup.branch.id } });
    // A page merged in from another branch before any re-import repaired its row.
    await db.prisma.pageGitImportSource.create({ data: { ...scope, pageId: moved.id, branchId: `merged-${randomUUID()}` } });

    const version = await branches.createBranch(setup.project.id, { name: `version-${randomUUID()}` });

    const copied = await db.prisma.pageGitImportSource.findMany({ where: { branchId: version.id }, include: { page: { select: { slug: true } } } });
    expect(copied.map((row) => [row.page.slug, row.path])).toEqual([['intro', 'docs/intro.md']]);
  }, 60_000);

  it('keeps a starter page an autosave commits while the import cleanup waits for it', async () => {
    const setup = await fixture();
    const page = await db.prisma.page.create({
      data: {
        projectId: setup.project.id,
        branchId: setup.branch.id,
        languageId: setup.language.id,
        title: starterContent.STARTER_GETTING_STARTED_TITLE,
        icon: starterContent.STARTER_GETTING_STARTED_ICON,
        slug: 'getting-started',
        path: 'getting-started',
        content: starterContent.STARTER_GETTING_STARTED_CONTENT,
      },
    });
    let release: () => void = () => undefined;
    let held: (pid: number) => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holderPid = new Promise<number>((resolve) => {
      held = resolve;
    });
    // A content-only autosave holds just this page row (protocol rule 4).
    const save = db.prisma.$transaction(
      async (tx) => {
        await tx.page.update({ where: { id: page.id }, data: { content: `${starterContent.STARTER_GETTING_STARTED_CONTENT}\n\nOur product.` } });
        const [backend] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        held(backend?.pid ?? 0);
        await gate;
      },
      { timeout: 15_000 },
    );
    const pid = await holderPid;
    const cleanup = persistence.removeImportPlaceholders({ projectId: setup.project.id, branchId: setup.branch.id, languageId: setup.language.id });
    let waiting = 0;
    for (let attempt = 0; attempt < 200 && waiting === 0; attempt++) {
      const [row] = await db.prisma.$queryRaw<Array<{ count: number }>>`
        SELECT count(*)::int AS count FROM pg_stat_activity
        WHERE datname = current_database() AND ${pid} = ANY(pg_blocking_pids(pid))`;
      waiting = row?.count ?? 0;
      if (waiting === 0) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(waiting).toBe(1);
    release();
    await save;

    await expect(cleanup).resolves.toBe(0);
    expect((await db.prisma.page.findUniqueOrThrow({ where: { id: page.id } })).content).toContain('Our product.');
  }, 60_000);

  it('uses a one-way folder index for links and keeps its source path private', async () => {
    const { project } = await fixture();
    await db.prisma.organization.update({
      where: { id: project.organizationId },
      data: { metadata: JSON.stringify({ git: { provider: 'github', repo: 'acme/docs', branch: 'main', path: 'private-root' } }) },
    });
    publicRepo.files = new Map([
      ['private-root/index.md', 'Root'],
      ['private-root/reference/index.mdx', 'Landing'],
      ['private-root/flat.md', '[Landing](./reference/index.mdx)'],
    ]);
    expect(await gitImport.importFromGitProvider(project.organizationId, project.id)).toMatchObject({ imported: 3 });
    const snapshot = await deployments.getCurrentSnapshot(project.id);
    expect(snapshot.pages.filter((page) => page.folderLinks).map((page) => page.path)).toEqual(['reference']);
    expect(snapshot.pages.find((page) => page.path === 'flat')?.folderLinks).toBe(false);
    expect(findBrokenInternalLinks(snapshot)).toEqual([]);
    expect(JSON.stringify(snapshot)).not.toMatch(/private-root|gitImportSource|gitFileState/);
    const landing = await db.prisma.page.findFirstOrThrow({ where: { projectId: project.id, path: 'reference' } });
    const flags = await pages.editorFolderLinks(project.id, landing.branchId, landing.languageId);
    expect(flags(landing)).toEqual({ folderLinks: true });
  });

  it('names and hides restricted and unreadable files in the one-way import', async () => {
    const setup = await fixture();
    await db.prisma.organization.update({
      where: { id: setup.project.organizationId },
      data: { metadata: JSON.stringify({ git: { provider: 'github', repo: 'acme/docs', branch: 'main', path: 'docs' } }) },
    });
    publicRepo.files = new Map([
      ['docs/a.md', '---\nhidden: true\n---\nBody'],
      ['docs/b.md', '---\nif: staff\n---\nBody'],
      ['docs/c.md', '---\ntitle: Guide: Setup\n---\nBody'],
    ]);
    expect(await gitImport.importFromGitProvider(setup.project.organizationId, setup.project.id)).toMatchObject({
      imported: 3,
      hidden: ['docs/a.md', 'docs/b.md', 'docs/c.md'],
    });
    expect(await db.prisma.page.count({ where: { projectId: setup.project.id, hidden: true } })).toBe(3);
  });

  describe('one-way Git import History', { timeout: 30_000 }, () => {
    const path = 'docs/intro.md';
    const original = '# Intro\n\nOriginal text';
    const importedPage = async () => {
      const { project } = await fixture();
      await db.prisma.organization.update({
        where: { id: project.organizationId },
        data: { metadata: JSON.stringify({ git: { provider: 'github', repo: 'acme/docs', branch: 'main', path: 'docs' } }) },
      });
      const run = (text: string | null, userId?: string) => {
        publicRepo.files = new Map([[path, text]]);
        return gitImport.importFromGitProvider(project.organizationId, project.id, userId);
      };
      expect(await run(original)).toMatchObject({ imported: 1 });
      const where = { projectId: project.id };
      const page = await db.prisma.page.findFirstOrThrow({ where });
      const revisions = () => db.prisma.pageRevision.findMany({ where });
      return { project, page, run, revisions };
    };

    it('saves the locked draft before a manual overwrite and adds nothing on an unchanged retry', async () => {
      const { project, page, run, revisions } = await importedPage();
      const { actor } = await writer(project);
      const next = '# Intro\n\nFrom Git';
      let pending: ReturnType<typeof run> | undefined;
      await db.prisma.$transaction(
        async (tx) => {
          await tx.page.update({ where: { id: page.id }, data: { content: 'Last edit' } });
          pending = run(next, actor.id);
          await waitForBlock(tx);
        },
        { timeout: 15_000 },
      );
      await expect(pending).resolves.toMatchObject({ updated: 1 });
      expect(await db.prisma.page.findUniqueOrThrow({ where: { id: page.id } })).toMatchObject({ content: next });
      const history = await revisions();
      expect(history).toMatchObject([{ pageId: page.id, userId: actor.id, content: 'Last edit', title: 'Intro' }]);
      await run(next, actor.id);
      expect(await revisions()).toEqual(history);
    });

    it('keeps the previous text and SEO settings when a webhook adds noindex', async () => {
      const { page, run, revisions } = await importedPage();
      await run('---\nnoindex: true\n---\nNew text');
      expect(await revisions()).toMatchObject([{ pageId: page.id, content: original, config: null, userId: null }]);
      expect(await db.prisma.page.findUniqueOrThrow({ where: { id: page.id } })).toMatchObject({
        content: 'New text',
        config: { seo: { noindex: true } },
      });
    });

    it('skips unreadable files and oversized bodies but keeps the state before a restriction changes', async () => {
      const { page, run, revisions } = await importedPage();
      expect(await run(null)).toMatchObject({ skipped: 1, updated: 0 });
      expect(await revisions()).toEqual([]);
      const huge = 'x'.repeat(MAX_PAGE_CONTENT_BYTES + 1);
      expect(await run(huge)).toMatchObject({ skipped: 1, tooLarge: [path] });
      expect(await revisions()).toEqual([]);
      const restricted = `---\nhidden: true\nnoindex: true\n---\n${huge}`;
      expect(await run(restricted)).toMatchObject({ skipped: 1, tooLarge: [path] });
      expect(await db.prisma.page.findUniqueOrThrow({ where: { id: page.id } })).toMatchObject({
        content: original,
        hidden: true,
        config: { seo: { noindex: true } },
      });
      await run(restricted);
      expect(await revisions()).toMatchObject([{ pageId: page.id, content: original, hidden: false, config: null }]);
    });

    it('still replaces a draft larger than the History limit without storing it as a revision', async () => {
      const { page, run, revisions } = await importedPage();
      await db.prisma.page.update({ where: { id: page.id }, data: { content: 'x'.repeat(PAGE_REVISION_MAX_BYTES + 1) } });
      expect(await run('Short text')).toMatchObject({ updated: 1 });
      expect(await db.prisma.page.findUniqueOrThrow({ where: { id: page.id } })).toMatchObject({ content: 'Short text' });
      expect(await revisions()).toEqual([]);
    });

    it('rolls back the revision if PostgreSQL rejects the page write', async () => {
      const { page, run, revisions } = await importedPage();
      // PostgreSQL text columns cannot store a zero byte.
      await expect(run('# Intro\n\nInvalid\0text')).rejects.toThrow(/0x00|22021/);
      expect(await db.prisma.page.findUniqueOrThrow({ where: { id: page.id } })).toEqual(page);
      expect(await revisions()).toEqual([]);
    });

    it('skips a page deleted after the source was read and before the write', async () => {
      const { page, run, revisions } = await importedPage();
      let pending: ReturnType<typeof run> | undefined;
      await db.prisma.$transaction(
        async (tx) => {
          await tx.page.delete({ where: { id: page.id } });
          pending = run('New text');
          await waitForBlock(tx);
        },
        { timeout: 15_000 },
      );
      await expect(pending).resolves.toMatchObject({ skipped: 1, updated: 0, imported: 0 });
      expect(await db.prisma.page.count({ where: { projectId: page.projectId } })).toBe(0);
      expect(await revisions()).toEqual([]);
    });
  });

  it('keeps a renamed imported page linked after a preserving import replaces the draft', async () => {
    const setup = await fixture();
    await db.prisma.organization.update({
      where: { id: setup.project.organizationId },
      data: { metadata: JSON.stringify({ git: { provider: 'github', repo: 'acme/docs', branch: 'main', path: 'docs' } }) },
    });
    publicRepo.files = new Map([['docs/intro.md', '# Intro\n\nfirst text']]);
    await expect(gitImport.importFromGitProvider(setup.project.organizationId, setup.project.id)).resolves.toMatchObject({ imported: 1 });
    const imported = await db.prisma.page.findFirstOrThrow({ where: { projectId: setup.project.id, kind: 'PAGE', slug: 'intro' } });
    await db.prisma.page.update({ where: { id: imported.id }, data: { title: 'Overview', slug: 'overview', path: 'overview' } });

    // A default (preserving) GitBook-style import: copy the draft, then promote the copy.
    const replacement = await branches.createImportReplacementBranch(setup.project.id, 'gitbook', true);
    const copied = await db.prisma.page.findFirstOrThrow({ where: { projectId: setup.project.id, branchId: replacement.id, slug: 'overview' } });
    expect(await db.prisma.pageGitImportSource.findUnique({ where: { pageId: copied.id } })).toMatchObject({
      branchId: replacement.id,
      path: 'docs/intro.md',
    });
    await branches.promoteImportReplacementBranch(setup.project.id, replacement.id);

    publicRepo.files = new Map([['docs/intro.md', '# Intro\n\nsecond text']]);
    await expect(gitImport.importFromGitProvider(setup.project.organizationId, setup.project.id)).resolves.toMatchObject({
      imported: 0,
      updated: 1,
      skipped: 0,
    });
    const pagesAfter = await db.prisma.page.findMany({ where: { projectId: setup.project.id, kind: 'PAGE' } });
    expect(pagesAfter.map((page) => [page.id, page.slug])).toEqual([[copied.id, 'overview']]);
    expect(pagesAfter[0]?.content).toContain('second text');
    expect(await db.prisma.pageGitImportSource.findUniqueOrThrow({ where: { pageId: copied.id } })).toMatchObject({ branchId: setup.branch.id });
  }, 60_000);

  it('keeps an imported page linked to its file after its branch is merged into main', async () => {
    const setup = await fixture();
    // A real version, with a fork point: Promote refuses a branch without one.
    const draft = await branches.createBranch(setup.project.id, { name: `draft-${randomUUID()}` });
    const page = await db.prisma.page.create({
      data: {
        projectId: setup.project.id,
        branchId: draft.id,
        languageId: setup.language.id,
        title: 'Intro',
        slug: 'intro',
        path: 'intro',
        content: 'old',
      },
    });
    await db.prisma.pageGitImportSource.create({
      data: { pageId: page.id, projectId: setup.project.id, branchId: draft.id, languageId: setup.language.id, path: 'docs/intro.md' },
    });
    await db.prisma.organization.update({
      where: { id: setup.project.organizationId },
      data: { metadata: JSON.stringify({ git: { provider: 'github', repo: 'acme/docs', branch: 'main', path: 'docs' } }) },
    });

    await branches.mergeBranch(setup.project.id, draft.id);
    publicRepo.files = new Map([['docs/intro.md', '# Intro\n\nnew text']]);
    await expect(gitImport.importFromGitProvider(setup.project.organizationId, setup.project.id)).resolves.toMatchObject({
      imported: 0,
      updated: 1,
      skipped: 0,
    });

    expect(await db.prisma.page.count({ where: { projectId: setup.project.id, kind: 'PAGE' } })).toBe(1);
    expect((await db.prisma.page.findUniqueOrThrow({ where: { id: page.id } })).content).toContain('new text');
    expect(await db.prisma.pageGitImportSource.findUniqueOrThrow({ where: { pageId: page.id } })).toMatchObject({
      branchId: setup.branch.id,
      path: 'docs/intro.md',
    });
  }, 60_000);

  it("re-scopes a promoted page's import identity to main in the promote itself (#349)", async () => {
    const setup = await fixture();
    const intro = await setup.createPage({ title: 'Intro', slug: 'intro' });
    const scope = { projectId: setup.project.id, languageId: setup.language.id };
    await db.prisma.pageGitImportSource.create({ data: { ...scope, pageId: intro.id, branchId: setup.branch.id, path: 'docs/intro.md' } });
    const draft = await branches.createBranch(setup.project.id, { name: `draft-${randomUUID()}` });
    const added = (slug: string) =>
      db.prisma.page.create({
        data: { ...scope, branchId: draft.id, title: slug, slug, path: slug, content: slug },
      });
    const fresh = await added('refunds');
    const clash = await added('intro-again');
    await db.prisma.pageGitImportSource.create({ data: { ...scope, pageId: fresh.id, branchId: draft.id, path: 'docs/refunds.md' } });
    // The copy of intro already holds docs/intro.md in the version; a row from
    // an older branch for the same file, on a page the version added, stays
    // stale rather than breaking main's unique key.
    await db.prisma.pageGitImportSource.create({ data: { ...scope, pageId: clash.id, branchId: `merged-${randomUUID()}`, path: 'docs/intro.md' } });

    await branches.mergeBranch(setup.project.id, draft.id);

    expect(await db.prisma.pageGitImportSource.findUniqueOrThrow({ where: { pageId: fresh.id } })).toMatchObject({
      branchId: setup.branch.id,
      path: 'docs/refunds.md',
    });
    expect(await db.prisma.pageGitImportSource.findUniqueOrThrow({ where: { pageId: intro.id } })).toMatchObject({
      branchId: setup.branch.id,
      path: 'docs/intro.md',
    });
    expect((await db.prisma.pageGitImportSource.findUniqueOrThrow({ where: { pageId: clash.id } })).branchId).not.toBe(setup.branch.id);
    expect(await db.prisma.pageGitImportSource.count({ where: { projectId: setup.project.id, branchId: draft.id } })).toBe(0);
  }, 60_000);

  const repository = (files: Record<string, string>) => {
    remote.repository = { commits: new Map([['main-0', new Map(Object.entries(files))]]), heads: new Map([['main', 'main-0']]) };
  };
  const filesOn = (branch: string) => {
    const files = remote.repository?.commits.get(remote.repository.heads.get(branch) ?? '');
    if (!files) throw new Error(`There is no ${branch} branch.`);
    return files;
  };
  const commitTo = (branch: string, change: Record<string, string | null>) => {
    const files = new Map(filesOn(branch));
    for (const [path, content] of Object.entries(change)) {
      if (content === null) files.delete(path);
      else files.set(path, content);
    }
    const sha = `commit-${remote.repository?.commits.size}`;
    remote.repository?.commits.set(sha, files);
    remote.repository?.heads.set(branch, sha);
  };

  const writer = async (project: Fixture['project']) => {
    const actor = await db.prisma.user.create({ data: { name: 'Writer', email: `${randomUUID()}@example.com` } });
    userIds.push(actor.id);
    const projectId = project.id;
    const { organizationId } = project;
    await db.prisma.member.create({ data: { userId: actor.id, organizationId, orgRole: 'member' } });
    const grant = await db.prisma.projectMember.create({ data: { userId: actor.id, organizationId, projectId, role: 'member' } });
    return { actor, grant };
  };

  // Interleave a write or inject a failure just before the first statement,
  // keeping the production transaction options and the real PostgreSQL client.
  const beforeAnswer = (run: (tx: Prisma.TransactionClient) => void | Promise<void>) => {
    const transaction = db.prisma.$transaction.bind(db.prisma);
    return vi.spyOn(db.prisma, '$transaction').mockImplementationOnce((work, options) =>
      transaction(async (tx) => {
        if (typeof work !== 'function') throw new Error('Expected interactive transaction');
        await run(tx);
        return work(tx);
      }, options),
    );
  };

  // A second waiter on a row can queue behind the first one.
  const waitForBlock = async (tx: Prisma.TransactionClient, count = 1) => {
    await vi.waitFor(
      async () => {
        const [row] = await tx.$queryRaw<{ waiting: number }[]>`
          WITH RECURSIVE waiting(pid) AS (
            SELECT pid FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
            UNION
            SELECT l.pid FROM pg_locks l JOIN waiting w ON w.pid = ANY(pg_blocking_pids(l.pid)) WHERE NOT l.granted
          )
          SELECT count(*)::int AS waiting FROM waiting`;
        expect(row?.waiting).toBe(count);
      },
      { timeout: 10_000, interval: 20 },
    );
  };

  // Reconnect and disconnect must wait before taking a child lock of their own.
  const expectConnectionLocked = async (tx: Prisma.TransactionClient, connectionId: string) => {
    await waitForBlock(tx);
    expect(await tx.$queryRaw`SELECT id FROM git_connection WHERE id = ${connectionId} FOR UPDATE SKIP LOCKED`).toEqual([]);
  };

  describe('confirmed conflict batches (#1349)', () => {
    const start = async (size = 3) => {
      const { project } = await fixture();
      const { actor, grant } = await writer(project);
      const projectId = project.id;
      await db.prisma.gitConnection.create({
        data: { projectId, repository: 'acme/docs', headBranch: 'docs', createdById: actor.id },
      });
      const queue = () => workflow.queueGitOperation(projectId, actor.id, { idempotencyKey: 'batch-test', kind: 'PULL' });
      const operation = await db.prisma.gitSyncOperation.update({
        where: { id: (await queue()).id },
        data: {
          status: 'CONFLICT',
          error: renameConflict([]),
          conflicts: {
            createMany: {
              data: Array.from({ length: size }, (_, i) => ({
                path: `docs/${String(i).padStart(3, '0')}.md`,
                baseContent: 'old',
                oursContent: `mine ${i}`,
                theirsContent: i ? `git ${i}` : '',
              })),
            },
          },
        },
      });
      const read = async () => {
        const status = await workflow.getGitWorkspaceStatus(projectId);
        const current = status?.operations.find((row) => row.id === operation.id);
        if (!current) throw new Error('Missing operation');
        return current;
      };
      const body = async () => {
        const batch = (await read()).conflictBatch;
        if (!batch) throw new Error('Missing conflict review');
        return { operationId: operation.id, revision: batch.revision, conflictIds: batch.eligibleIds, resolution: 'THEIRS' as const };
      };
      const answer = (input: Parameters<typeof workflow.resolveGitConflicts>[2]) => workflow.resolveGitConflicts(projectId, actor.id, input);
      const auditCount = () => db.prisma.gitAuditEvent.count({ where: { projectId, action: 'conflict.resolved' } });
      const jobs = vi.mocked((await import('@nibleaf/bullmq')).createJob);
      jobs.mockClear();
      const retry = () => workflow.retryGitOperation(projectId, actor.id, operation.id);
      return { projectId, actor, grant, operation, read, body, answer, auditCount, jobs, retry };
    };

    it('saves all 30 explicit answers and audit entries, including empty text, and queues once', async () => {
      const { read, body, answer, jobs, auditCount, actor } = await start(30);
      const request = await body();
      expect(request.conflictIds).toHaveLength(30);
      await expect(answer(request)).resolves.toEqual({ resolved: 30, remaining: 0 });
      const result = await read();
      expect(result.status).toBe('QUEUED');
      expect(result.conflictBatch).toBeNull();
      for (const file of result.conflicts) {
        expect(file).toMatchObject({ status: 'RESOLVED', resolution: 'THEIRS', resolvedContent: file.theirsContent, resolvedById: actor.id });
      }
      await expect(answer(request)).rejects.toMatchObject({ status: 409 });
      expect(await auditCount()).toBe(30);
      expect(jobs).toHaveBeenCalledTimes(1);
    });

    it('waits after 29 of 30, preserves the exception for a custom answer and then queues once', async () => {
      const { projectId, actor, read, body, answer, jobs, auditCount } = await start(30);
      const request = await body();
      const last = request.conflictIds.pop() ?? '';
      await expect(answer({ ...request, resolution: 'OURS' })).resolves.toEqual({ resolved: 29, remaining: 1 });
      expect((await read()).conflicts[0]?.resolvedContent).toBe('mine 0');
      expect(jobs).not.toHaveBeenCalled();
      await workflow.resolveGitConflict(projectId, last, actor.id, 'CUSTOM', 'draft');
      expect((await read()).conflicts.at(-1)?.resolvedContent).toBe('draft');
      expect(jobs).toHaveBeenCalledTimes(1);
      expect(await auditCount()).toBe(30);
    });

    it.each(['new', 'replaced', 'baseContent', 'oursContent', 'theirsContent', 'settings', 'state'])(
      'rejects a stale list even outside the selection: %s',
      async (change) => {
        const { operation, body, answer, read, jobs, auditCount } = await start();
        const request = await body();
        const id = request.conflictIds.pop() ?? '';
        if (change === 'new') await db.prisma.gitConflict.create({ data: { operationId: operation.id, path: 'new.md' } });
        else if (change === 'settings')
          await db.prisma.gitConnection.update({ where: { id: operation.connectionId }, data: { settingsRevision: { increment: 1 } } });
        else if (change === 'state') await db.prisma.gitSyncOperation.update({ where: { id: operation.id }, data: { status: 'RUNNING' } });
        else await db.prisma.gitConflict.update({ where: { id }, data: change === 'replaced' ? { id: randomUUID() } : { [change]: 'reopened' } });
        await expect(answer(request)).rejects.toMatchObject({ status: 409 });
        expect((await read()).conflicts.every((row) => row.status === 'OPEN')).toBe(true);
        expect(await auditCount()).toBe(0);
        expect(jobs).not.toHaveBeenCalled();
      },
    );

    it('counts every open path but only offers the first 200 eligible ones, then the rest', async () => {
      const { read, body, answer, jobs } = await start(203);
      const files = (await read()).conflicts;
      const fileId = (index: number) => files[index]?.id ?? '';
      await db.prisma.gitConflict.update({ where: { id: fileId(0) }, data: { oursContent: null } });
      await db.prisma.gitConflict.update({ where: { id: fileId(1) }, data: { theirsContent: null } });
      const request = await body();
      expect(request.conflictIds).toEqual(files.slice(2, 202).map((file) => file.id));
      expect((await read()).conflictBatch?.eligibleCount).toBe(201);
      for (const index of [0, 1, 202]) {
        await expect(answer({ ...request, conflictIds: [fileId(2), fileId(index)] })).rejects.toMatchObject({ status: 409 });
      }
      await db.prisma.gitConflict.update({ where: { id: fileId(202) }, data: { theirsContent: 'different' } });
      await expect(answer(request)).rejects.toMatchObject({ status: 409 });
      await expect(answer(await body())).resolves.toEqual({ resolved: 200, remaining: 3 });
      expect((await body()).conflictIds).toEqual([fileId(202)]);
      expect(jobs).not.toHaveBeenCalled();
    });

    it('keeps rename dependencies out and refuses missing or incomplete rename details', async () => {
      const { operation, read, body, answer } = await start();
      const [from, to, other] = (await read()).conflicts;
      if (!from || !to || !other) throw new Error('Missing files');
      const mark = (error: string | null) => db.prisma.gitSyncOperation.update({ where: { id: operation.id }, data: { error } });
      await mark(renameConflict([['occupied', from.path, to.path]]));
      const request = await body();
      expect(request.conflictIds).toEqual([other.id]);
      await expect(answer({ ...request, conflictIds: [to.id] })).rejects.toMatchObject({ status: 409 });
      for (const value of [
        null,
        'git:conflict',
        'git:conflict:v2:broken',
        'git:conflict:[["occupied","a","b"]]',
        'git:conflict:v2:[["occupied","a","b"],"more"]',
      ]) {
        await mark(value);
        const review = await body();
        expect(review.conflictIds).toEqual([]);
        await expect(answer({ ...review, conflictIds: [other.id] })).rejects.toMatchObject({ status: 409 });
      }
    });

    it('rejects a file from another operation in the same site', async () => {
      const { operation, body, answer, auditCount } = await start();
      const request = await body();
      const other = await db.prisma.gitSyncOperation.create({
        data: {
          connectionId: operation.connectionId,
          idempotencyKey: 'other-op',
          kind: 'PULL',
          requestHash: 'other',
          status: 'CONFLICT',
          baseBranch: 'main',
          headBranch: 'docs',
          conflicts: { create: { path: 'docs/000.md', oursContent: 'mine', theirsContent: 'git' } },
        },
        include: { conflicts: true },
      });
      await expect(answer({ ...request, conflictIds: [...request.conflictIds, other.conflicts[0]?.id ?? ''] })).rejects.toMatchObject({
        status: 409,
      });
      expect(await auditCount()).toBe(0);
      expect(await body()).toEqual(request);
    });

    it('gives a retryable refusal while running and skips the review when nothing is open', async () => {
      const { projectId, actor, operation, body, read } = await start(1);
      const id = (await body()).conflictIds[0] ?? '';
      await db.prisma.gitSyncOperation.update({ where: { id: operation.id }, data: { status: 'RUNNING' } });
      await expect(workflow.resolveGitConflict(projectId, id, actor.id, 'THEIRS')).rejects.toMatchObject({
        status: 409,
        message: expect.stringMatching(/running.*try again shortly/i),
        details: { retryable: true },
      });
      await db.prisma.gitSyncOperation.update({
        where: { id: operation.id },
        data: { status: 'CONFLICT', conflicts: { updateMany: { where: { id }, data: { status: 'SUPERSEDED' } } } },
      });
      expect((await read()).conflictBatch).toBeNull();
    });

    it('reports a running sync before waiting for its connection', async () => {
      const { operation, projectId, actor, body, auditCount } = await start(1);
      const id = (await body()).conflictIds[0] ?? '';
      await db.prisma.gitSyncOperation.update({ where: { id: operation.id }, data: { status: 'RUNNING' } });
      await db.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM git_connection WHERE id = ${operation.connectionId} FOR NO KEY UPDATE`;
        const shorten = beforeAnswer(async (answer) => {
          await answer.$executeRaw`SET LOCAL lock_timeout = '100ms'`;
        });
        try {
          await expect(workflow.resolveGitConflict(projectId, id, actor.id, 'OURS')).rejects.toMatchObject({
            status: 409,
            message: expect.stringMatching(/running/i),
            details: { retryable: true },
          });
        } finally {
          shorten.mockRestore();
        }
      });
      expect(await auditCount()).toBe(0);
    });

    it.each(['batch', 'individual', 'retry'])('locks the connection before the operation (%s)', async (mode) => {
      const { operation, projectId, actor, body, answer, auditCount, read, retry } = await start(1);
      const request = await body();
      if (mode === 'retry') await answer(request);
      let submitted: Promise<unknown> | undefined;
      try {
        await db.prisma.$transaction(
          async (tx) => {
            await tx.$queryRaw`SELECT id FROM git_sync_operation WHERE id = ${operation.id} FOR UPDATE`;
            submitted =
              mode === 'retry'
                ? retry()
                : mode === 'batch'
                  ? answer(request)
                  : workflow.resolveGitConflict(projectId, request.conflictIds[0] ?? '', actor.id, 'THEIRS');
            await expectConnectionLocked(tx, operation.connectionId);
          },
          { timeout: 15_000 },
        );
      } finally {
        await submitted;
      }
      expect((await read()).status).toBe('QUEUED');
      expect(await auditCount()).toBe(1);
    });

    it.each(['batch', 'individual', 'retry'])('reports a real operation lock timeout for %s without saving', async (mode) => {
      const { operation, projectId, actor, body, answer, auditCount, retry } = await start(1);
      const request = await body();
      await db.prisma.$transaction(async (holder) => {
        await holder.$queryRaw`SELECT id FROM git_sync_operation WHERE id=${operation.id} FOR UPDATE`;
        const shorten = beforeAnswer(async (tx) => {
          await tx.$executeRaw`SET LOCAL lock_timeout = '50ms'`;
        });
        try {
          const submit =
            mode === 'retry'
              ? retry()
              : mode === 'batch'
                ? answer(request)
                : workflow.resolveGitConflict(projectId, request.conflictIds[0] ?? '', actor.id, 'THEIRS');
          await expect(submit).rejects.toMatchObject({
            status: 409,
            message: expect.stringMatching(/try again shortly/i),
            details: { retryable: true },
          });
          expect(shorten.mock.calls[0]?.[1]?.timeout).toBeGreaterThan(60_000);
        } finally {
          shorten.mockRestore();
        }
      });
      expect(await auditCount()).toBe(0);
      expect(await body()).toEqual(request);
    });

    it('rechecks site access, operation ownership and explicit membership', async () => {
      const { grant, actor, body, answer, auditCount } = await start();
      const request = await body();
      const other = await start();
      await expect(workflow.resolveGitConflicts(other.projectId, actor.id, request)).rejects.toMatchObject({ status: 409 });
      await expect(
        answer({ ...request, conflictIds: [request.conflictIds[0] ?? '', (await other.body()).conflictIds[0] ?? ''] }),
      ).rejects.toMatchObject({
        status: 409,
      });
      await db.prisma.projectMember.update({ where: { id: grant.id }, data: { role: 'viewer' } });
      await expect(answer(request)).rejects.toMatchObject({ status: 403 });
      expect(await auditCount()).toBe(0);
    });

    it('serializes overlapping tabs with a single-file answer', async () => {
      const { projectId, actor, read, body, answer, jobs, auditCount } = await start();
      const request = await body();
      const first = request.conflictIds[0] ?? '';
      const [left, right, single] = await Promise.allSettled([
        answer(request),
        answer({ ...request, resolution: 'OURS' }),
        workflow.resolveGitConflict(projectId, first, actor.id, 'CUSTOM', 'individual'),
      ]);
      expect(single.status).toBe('fulfilled');
      for (const result of [left, right]) if (result.status === 'rejected') expect(result.reason).toMatchObject({ status: 409 });
      const result = await read();
      if (result.conflicts[0]?.resolution === 'CUSTOM') {
        expect([left.status, right.status]).toEqual(['rejected', 'rejected']);
        expect(await auditCount()).toBe(1);
        expect(jobs).not.toHaveBeenCalled();
      } else {
        expect([left, right].filter((row) => row.status === 'fulfilled')).toHaveLength(1);
        expect(new Set(result.conflicts.map((row) => row.resolution)).size).toBe(1);
        expect(await auditCount()).toBe(3);
        expect(jobs).toHaveBeenCalledTimes(1);
      }
    });

    it('rolls back the whole batch on a database error writing the audit', async () => {
      const { read, body, answer, jobs, auditCount } = await start();
      const request = await body();
      const failure = beforeAnswer((tx) => {
        vi.spyOn(tx.gitAuditEvent, 'createMany').mockRejectedValueOnce(new Error('audit unavailable'));
      });
      try {
        await expect(answer(request)).rejects.toThrow('audit unavailable');
      } finally {
        failure.mockRestore();
      }
      expect((await read()).conflicts.every((row) => row.status === 'OPEN')).toBe(true);
      expect(await auditCount()).toBe(0);
      expect(jobs).not.toHaveBeenCalled();
    });

    it('retries a lost queue acknowledgement with the same job ID and no duplicate answers', async () => {
      const { read, body, answer, jobs, auditCount } = await start();
      jobs.mockRejectedValueOnce(new Error('lost acknowledgement'));
      await answer(await body());
      expect(jobs).toHaveBeenCalledTimes(2);
      expect(jobs.mock.calls[0]?.[2]?.jobId).toBeTruthy();
      expect(jobs.mock.calls[1]).toEqual(jobs.mock.calls[0]);
      expect((await read()).status).toBe('QUEUED');
      expect(await auditCount()).toBe(3);
    });

    it('can retry the original operation after a queue outage without replaying answers', async () => {
      const { read, body, answer, jobs, auditCount, retry } = await start();
      const request = await body();
      const offline = new Error('offline');
      jobs.mockRejectedValueOnce(offline).mockRejectedValueOnce(offline);
      await expect(answer(request)).rejects.toThrow('offline');
      expect((await read()).status).toBe('QUEUED');
      await expect(answer(request)).rejects.toMatchObject({ status: 409 });
      expect(jobs).toHaveBeenCalledTimes(2);
      const saved = await read();
      await retry();
      await retry();
      expect(await read()).toEqual(saved);
      expect(jobs).toHaveBeenCalledTimes(4);
      expect(jobs.mock.calls[2]).toEqual(jobs.mock.calls[0]);
      expect(jobs.mock.calls[3]).toEqual(jobs.mock.calls[0]);
      expect(jobs.mock.calls[2]?.[1].data).toEqual({ operationId: request.operationId });
      expect(await auditCount()).toBe(3);
    });

    it('only retries queued operations for this site with no open files and current write access', async () => {
      const { actor, grant, retry, operation, answer, body, jobs } = await start();
      const other = await start();
      await expect(retry()).rejects.toMatchObject({ status: 409 });
      const where = { id: operation.id };
      await db.prisma.gitSyncOperation.update({ where, data: { status: 'QUEUED' } });
      await expect(retry()).rejects.toMatchObject({ status: 409 });
      await db.prisma.gitSyncOperation.update({ where, data: { status: 'CONFLICT' } });
      await answer(await body());
      await expect(workflow.retryGitOperation(other.projectId, actor.id, operation.id)).rejects.toMatchObject({ status: 409 });
      await db.prisma.gitSyncOperation.update({ where, data: { status: 'RUNNING' } });
      await expect(retry()).rejects.toMatchObject({ status: 409 });
      await db.prisma.gitSyncOperation.update({ where, data: { status: 'QUEUED' } });
      await db.prisma.projectMember.update({ where: { id: grant.id }, data: { role: 'viewer' } });
      await expect(retry()).rejects.toMatchObject({ status: 403 });
      expect(jobs).toHaveBeenCalledTimes(1);
    });

    it('assigns a fresh job to a reopened subset even when another file has a later timestamp', async () => {
      const { body, answer, jobs, operation } = await start(2);
      const request = await body();
      const [first, second] = request.conflictIds;
      if (!first || !second) throw new Error('Expected two conflicts');
      await db.prisma.gitConflict.update({
        where: { id: first },
        data: { status: 'RESOLVED', resolution: 'OURS', resolvedAt: new Date('2099-01-01') },
      });
      await answer(await body());
      await db.prisma.gitSyncOperation.update({
        where: { id: operation.id },
        data: {
          status: 'CONFLICT',
          error: renameConflict([]),
          conflicts: { update: { where: { id: second }, data: { status: 'OPEN', resolvedAt: null, resolution: null } } },
        },
      });
      await answer(await body());
      expect(jobs.mock.calls[0]?.[2]?.jobId).not.toBe(jobs.mock.calls[1]?.[2]?.jobId);
    });

    it('treats an identical reopen as the same question and starts a fresh queue job for the new round', async () => {
      const { read, body, answer, jobs, operation } = await start(1);
      const request = await body();
      await answer(request);
      await db.prisma.gitSyncOperation.update({
        where: { id: operation.id },
        data: {
          status: 'CONFLICT',
          error: renameConflict([]),
          conflicts: {
            updateMany: {
              where: { status: 'RESOLVED' },
              data: { status: 'OPEN', resolution: null, resolvedContent: null, resolvedAt: null, resolvedById: null },
            },
          },
        },
      });
      expect((await read()).conflictBatch?.revision).toBe(request.revision);
      await answer(request);
      expect(jobs).toHaveBeenCalledTimes(2);
      expect(jobs.mock.calls[0]?.[2]?.jobId).not.toBe(jobs.mock.calls[1]?.[2]?.jobId);
    });
  });

  it('applies a 1,000-file sync well inside the transaction limit', async () => {
    const setup = await fixture();
    const connection = await db.prisma.gitConnection.create({
      data: {
        projectId: setup.project.id,
        repository: 'acme/docs',
        contentPath: 'docs',
        headBranch: 'nibleaf/docs',
        credentialEncrypted: 'token',
        createdById: 'synthetic',
      },
    });
    const pull = async (key: string) => {
      const operation = await db.prisma.gitSyncOperation.create({
        data: { connectionId: connection.id, kind: 'PULL', idempotencyKey: key, requestHash: key, baseBranch: 'main', headBranch: 'nibleaf/docs' },
      });
      const started = performance.now();
      await workflow.processGitOperation(operation.id);
      return performance.now() - started;
    };
    const files = (version: string) =>
      Object.fromEntries(
        Array.from({ length: 1000 }, (_, index) => {
          const name = `page-${String(index).padStart(4, '0')}`;
          return [`docs/${name}.mdx`, `---\ntitle: "${name}"\n---\n\n${version} body of ${name}`];
        }),
      );

    repository(files('v1'));
    const createMs = await pull(`create-${randomUUID()}`);
    expect(await db.prisma.page.count({ where: { projectId: setup.project.id, kind: 'PAGE' } })).toBe(1000);
    expect(await db.prisma.gitFileState.count({ where: { connectionId: connection.id, pageId: { not: null } } })).toBe(1000);

    const updated = files('v2');
    commitTo('main', updated);
    const updateMs = await pull(`update-${randomUUID()}`);
    remote.repository = null;
    expect(await db.prisma.page.count({ where: { projectId: setup.project.id, content: { contains: 'v2 body of page-' } } })).toBe(1000);

    // The last and first files around the 32-page History and 500-file ledger boundaries.
    for (const slug of ['page-0031', 'page-0032', 'page-0499', 'page-0500']) {
      const page = await db.prisma.page.findFirstOrThrow({
        where: { projectId: setup.project.id, slug },
        select: { id: true, revisions: { select: { content: true } } },
      });
      const path = `docs/${slug}.mdx`;
      const file = await db.prisma.gitFileState.findUniqueOrThrow({ where: { connectionId_path: { connectionId: connection.id, path } } });
      expect(page.revisions).toEqual([{ content: `\nv1 body of ${slug}` }]);
      expect(file).toMatchObject({ pageId: page.id, baseContent: updated[path] });
    }

    const sample = await db.prisma.page.findFirstOrThrow({ where: { projectId: setup.project.id, slug: 'page-0000' } });
    expect(content.serializeGitPage(sample)).toContain('v2 body of page-0000');
    console.info(`[git-sync timing] 1,000 new files: ${Math.round(createMs)} ms; 1,000 upstream edits: ${Math.round(updateMs)} ms`);
    expect(createMs).toBeLessThan(60_000);
    expect(updateMs).toBeLessThan(60_000);

    // Each deleted page goes to Trash, in the same transaction.
    const context = await observe(setup);
    const started = performance.now();
    await db.prisma.$transaction(
      (tx) =>
        apply.applyGitContentChanges(
          tx,
          context,
          [...context.observed.keys()].map((pageId, index) => ({ type: 'delete', path: `${index}.mdx`, pageId })),
        ),
      { timeout: 60_000 },
    );
    console.info(`[git-sync timing] 1,000 deletions: ${Math.round(performance.now() - started)} ms`);
    expect(await db.prisma.pageTrash.count({ where: { projectId: setup.project.id } })).toBe(1000);
  }, 180_000);

  describe('a repository that already has docs when it is connected (#1105)', () => {
    afterEach(() => {
      remote.repository = null;
      remote.timeoutRef = '';
      remote.compare.mockReset();
      remote.noCompare = false;
      remote.versionsUnavailable = false;
      remote.beforeCommit = null;
      remote.provider = null;
      remote.writtenTree = [];
      remote.rawFile = null;
    });

    const INTRO = '---\ntitle: "Intro"\n---\n\nHello';
    const SETUP = '---\ntitle: Set up\nsidebar_position: 2\n---\n\nInstall it.';
    const DOCS = {
      'README.md': '# Acme\n',
      'notes/private.md': '# Not docs\n',
      'docs/intro.mdx': INTRO,
      'docs/guides/setup.md': SETUP,
      'docs/guides/images/setup.png': 'binary',
    };

    const connect = (setup: Fixture, headBranch = 'nibleaf/docs') =>
      workflow.connectGitHub(setup.project.id, 'synthetic', {
        repository: 'acme/docs',
        baseBranch: 'main',
        headBranch,
        contentPath: 'docs',
        token: 'token',
      });
    const run = async (setup: Fixture, input: Partial<import('./workflow').QueueGitInput>) => {
      const operation = await workflow.queueGitOperation(setup.project.id, 'synthetic', { idempotencyKey: randomUUID(), kind: 'PULL', ...input });
      await workflow.processGitOperation(operation.id);
      return db.prisma.gitSyncOperation.findUniqueOrThrow({ where: { id: operation.id }, include: { conflicts: true } });
    };
    /** What "Import existing docs" and "Sync latest changes" send. */
    const importDocs = (setup: Fixture) => run(setup, { sourceRef: 'main' });
    /** What "Commit and update draft PR" sends. */
    const commit = (setup: Fixture) =>
      run(setup, { kind: 'PUSH', commitMessage: 'Update docs', authorName: 'Author', authorEmail: 'author@example.com', createPullRequest: true });
    const pullRequest = (allFiles = false) => {
      const [before, after] = [filesOn('main'), filesOn('nibleaf/docs')];
      const paths = [...after.keys()].filter((path) => allFiles || path.startsWith('docs/'));
      return {
        added: paths.filter((path) => !before.has(path)).sort(),
        changed: [...before.keys()].filter((path) => after.has(path) && after.get(path) !== before.get(path)).sort(),
        deleted: [...before.keys()].filter((path) => !after.has(path)).sort(),
      };
    };
    const pagesOf = async (setup: Fixture) =>
      (await db.prisma.page.findMany({ where: { projectId: setup.project.id, kind: 'PAGE' }, orderBy: { path: 'asc' } })).map((page) => page.path);
    const pageAt = (setup: Fixture, path: string) => db.prisma.page.findFirstOrThrow({ where: { projectId: setup.project.id, path } });
    const connected = async (files: Record<string, string> = DOCS) => {
      const setup = await fixture();
      repository(files);
      await connect(setup);
      return setup;
    };

    // Before #1374 a push converted guide.md on the PR branch, while main kept the original.
    const legacyPush = async (setup: Fixture, original = 'docs/guide.md', current = 'docs/guide.mdx') => {
      await db.prisma.gitFileState.updateMany({
        where: { connection: { projectId: setup.project.id }, path: original },
        data: { path: current, pagePathAtAgreement: null },
      });
      commitTo('main', { [original]: null, [current]: INTRO });
      expect((await commit(setup)).status).toBe('SUCCEEDED');
      remote.repository?.heads.set('main', 'main-0');
    };

    const path = 'docs/intro.mdx';
    const hiddenIntro = INTRO.replace('\n---\n', '\nhidden: true\n---\n');

    describe('syncing existing page links (#1383)', () => {
      const source = 'docs/first.md';
      const destination = 'docs/next.md';
      const move = async (setup: Fixture) => {
        const { id } = await pageAt(setup, 'first');
        await db.prisma.page.update({ where: { id }, data: { slug: 'next', path: 'next' } });
        return id;
      };
      const answer = async (setup: Fixture, operation: Awaited<ReturnType<typeof commit>>, choice: 'OURS' | 'THEIRS') => {
        expect(operation.status).toBe('CONFLICT');
        expect(operation.conflicts).toHaveLength(1);
        await workflow.resolveGitConflict(setup.project.id, operation.conflicts[0]?.id ?? '', 'synthetic', choice);
        await workflow.processGitOperation(operation.id);
        expect((await db.prisma.gitSyncOperation.findUniqueOrThrow({ where: { id: operation.id } })).status).toBe('SUCCEEDED');
      };
      const mainFromHead = () => {
        const head = remote.repository?.heads.get('nibleaf/docs');
        if (!head) throw new Error('Missing commit');
        remote.repository?.heads.set('main', head);
        remote.repository?.heads.delete('nibleaf/docs');
      };

      it.each(['chain', 'swap', 'reuse', 'collision'])(
        'updates linked addresses together (%s)',
        async (kind) => {
          const reuse = kind === 'reuse';
          const a = reuse ? 'docs/a.mdx' : 'docs/a.md';
          const b = reuse ? 'docs/b.mdx' : 'docs/b.md';
          const setup = await connected(reuse ? { [a]: INTRO } : { [a]: INTRO, [b]: SETUP });
          await importDocs(setup);
          const first = await pageAt(setup, 'a');
          const second = reuse ? null : await pageAt(setup, 'b');
          const rename = (id: string, path: string) => db.prisma.page.update({ where: { id }, data: { slug: path, path } });
          if (second) await rename(second.id, 'c');
          await rename(first.id, 'b');
          if (kind === 'swap' && second) await rename(second.id, 'a');
          if (reuse) await setup.createPage({ title: 'Replacement', slug: 'a' });
          if (kind === 'collision') commitTo('main', { 'docs/C.md': '# Separate' });
          for (let pass = 0; pass < 2; pass++) {
            const pushed = await commit(setup);
            expect(pushed.status).toBe('SUCCEEDED');
            const files = filesOn('nibleaf/docs');
            if (kind === 'collision') {
              expect([files.get(a), files.get(b), files.get('docs/C.md')]).toEqual([INTRO, SETUP, '# Separate']);
              expect(pushed.changedFiles).toContainEqual(expect.objectContaining({ path: a, status: 'skipped' }));
              continue;
            }
            expect([files.get(a), files.get(b), files.get('docs/c.md')]).toEqual([
              reuse ? expect.stringContaining('Replacement') : kind === 'swap' ? SETUP : undefined,
              INTRO,
              kind === 'chain' ? SETUP : undefined,
            ]);
            const map = JSON.parse(files.get('.nibleaf/content-map.json') ?? '{}');
            expect(map[first.id]).toBe(b);
            if (second) expect(map[second.id]).toBe(kind === 'swap' ? a : 'docs/c.md');
            expect(await db.prisma.gitFileState.findMany({ where: { pageId: first.id, baseExists: true }, select: { path: true } })).toEqual([
              { path: b },
            ]);
          }
        },
        60_000,
      );

      it('keeps the source when its page has no file in the commit', async () => {
        const setup = await connected({ [source]: INTRO });
        await importDocs(setup);
        const { id } = await pageAt(setup, 'first');
        await db.prisma.page.update({ where: { id }, data: { kind: 'GROUP' } });
        const pushed = await commit(setup);
        expect(pushed.status).toBe('SUCCEEDED');
        expect(pushed.changedFiles).toContainEqual(expect.objectContaining({ path: source, status: 'skipped' }));
        expect(filesOn('nibleaf/docs').get(source)).toBe(INTRO);
        expect(await db.prisma.gitFileState.findFirst({ where: { pageId: id, path: source } })).toMatchObject({ baseExists: true });
      }, 60_000);

      it.each(['Git', 'merged PR'])(
        'reads a filename with different capitalization from %s',
        async (kind) => {
          const original = kind === 'Git' ? 'docs/First.md' : 'docs/FAQ.mdx';
          const current = original.toLowerCase();
          const address = kind === 'Git' ? 'first' : 'faq';
          const setup = await connected({ [original]: INTRO });
          const { connectionId } = await importDocs(setup);
          const { id } = await pageAt(setup, address);
          if (kind === 'merged PR') {
            await legacyPush(setup, original, current);
            await db.prisma.gitFileState.create({ data: { connectionId, pageId: id, path: original, baseContent: INTRO } });
            await db.prisma.gitBranchAgreement.deleteMany({ where: { connectionId, branch: 'nibleaf/docs' } });
            const beforeMerge = await importDocs(setup);
            expect(beforeMerge.status).toBe('SUCCEEDED');
            expect(beforeMerge.changedFiles).not.toContainEqual(expect.objectContaining({ status: 'skipped' }));
            mainFromHead();
          } else commitTo('main', { [original]: null, [current]: INTRO });
          const pulled = await importDocs(setup);
          expect(pulled.status).toBe('SUCCEEDED');
          expect(pulled.changedFiles).not.toContainEqual(expect.objectContaining({ status: 'skipped' }));
          expect(await db.prisma.gitFileState.findMany({ where: { pageId: id, baseExists: true }, select: { path: true } })).toEqual([
            { path: current },
          ]);
          commitTo('main', { [current]: '# Revised' });
          expect((await importDocs(setup)).status).toBe('SUCCEEDED');
          expect(await pageAt(setup, address)).toMatchObject({ id, content: '# Revised' });
          expect((await commit(setup)).status).toBe('SUCCEEDED');
          const files = filesOn(remote.repository?.heads.has('nibleaf/docs') ? 'nibleaf/docs' : 'main');
          expect(files.has(original)).toBe(false);
          expect(files.get(current)).toBe('# Revised');
        },
        60_000,
      );

      it.each(['merged', 'closed', 'open'])(
        'resumes an older pair of links after a %s PR',
        async (state) => {
          const setup = await connected({ 'docs/guide.md': INTRO });
          const { connectionId } = await importDocs(setup);
          const { id } = await pageAt(setup, 'guide');
          await legacyPush(setup);
          await db.prisma.gitFileState.create({ data: { connectionId, pageId: id, path: 'docs/guide.md', baseContent: INTRO } });
          await db.prisma.gitBranchAgreement.deleteMany({ where: { connectionId, branch: 'nibleaf/docs' } });
          if (state === 'merged') mainFromHead();
          if (state === 'closed') remote.repository?.heads.delete('nibleaf/docs');
          expect((await importDocs(setup)).status).toBe('SUCCEEDED');
          expect((await commit(setup)).status).toBe('SUCCEEDED');
          expect((await pageAt(setup, 'guide')).id).toBe(id);
          expect(await db.prisma.gitFileState.findMany({ where: { pageId: id, baseExists: true } })).toHaveLength(1);
          expect(
            [...filesOn(remote.repository?.heads.has('nibleaf/docs') ? 'nibleaf/docs' : 'main').keys()].filter((path) => path.startsWith('docs/')),
          ).toEqual([state === 'closed' ? 'docs/guide.md' : 'docs/guide.mdx']);
        },
        60_000,
      );

      it.each(['OURS', 'THEIRS'] as const)(
        'applies %s to an edit at the original filename',
        async (choice) => {
          const setup = await connected({ [source]: INTRO });
          await importDocs(setup);
          const id = await move(setup);
          commitTo('main', { [source]: '# Different' });
          await answer(setup, await commit(setup), choice);
          expect((await pageAt(setup, 'next')).id).toBe(id);
          if (choice === 'THEIRS') expect((await pageAt(setup, 'next')).content).toContain('Different');
          expect(filesOn('nibleaf/docs').has(source)).toBe(choice === 'THEIRS');
          expect(filesOn('nibleaf/docs').has(destination)).toBe(choice === 'OURS');
          expect(JSON.parse(filesOn('nibleaf/docs').get('.nibleaf/content-map.json') ?? '{}')[id]).toBe(choice === 'OURS' ? destination : source);
          expect(await db.prisma.gitFileState.findMany({ where: { pageId: id, baseExists: true } })).toHaveLength(1);
          expect((await commit(setup)).status).toBe('SUCCEEDED');
          expect(filesOn('nibleaf/docs').get(destination)).toBe(choice === 'OURS' ? INTRO : '# Different');
          expect(filesOn('nibleaf/docs').has(source)).toBe(false);
        },
        60_000,
      );

      it.each(['OURS', 'THEIRS'] as const)(
        'applies %s at an occupied destination',
        async (choice) => {
          const setup = await connected({ [source]: INTRO });
          await importDocs(setup);
          await move(setup);
          commitTo('main', { [destination]: 'Other' });
          await answer(setup, await commit(setup), choice);
          expect(filesOn('nibleaf/docs').has(source)).toBe(choice === 'THEIRS');
          expect(filesOn('nibleaf/docs').get(destination)).toBe(choice === 'OURS' ? INTRO : 'Other');
          expect((await commit(setup)).status).toBe('SUCCEEDED');
        },
        60_000,
      );

      it.each(['edit', 'numbered'])(
        'saves credentials after a push with a %s page',
        async (kind) => {
          const setup = await connected(kind === 'edit' ? { 'docs/guide.md': INTRO } : { 'docs/guide.mdx': INTRO, 'docs/guide/setup.mdx': SETUP });
          await importDocs(setup);
          await commit(setup);
          mainFromHead();
          if (kind === 'edit') await db.prisma.page.update({ where: { id: (await pageAt(setup, 'guide')).id }, data: { content: 'Pending' } });
          await connect(setup);
          expect((await commit(setup)).status).toBe('SUCCEEDED');
          if (kind === 'edit') expect(pullRequest().changed).toEqual(['docs/guide.md']);
          else expect(remote.repository?.heads.has('nibleaf/docs')).toBe(false);
        },
        60_000,
      );

      it.each(['case', 'spelling', 'legacy', 'child', 'generated'])(
        'syncs a separate file alongside %s paths',
        async (kind) => {
          const files: Record<string, string> = { 'docs/other.md': INTRO };
          if (kind === 'case') Object.assign(files, { 'docs/setup.md': INTRO, 'docs/Setup.md': SETUP });
          if (kind === 'spelling') files['docs/part\\name.md'] = INTRO;
          if (kind === 'legacy') files['docs/guide.mdx'] = INTRO;
          if (kind === 'child') Object.assign(files, { 'docs/guide.mdx': INTRO, 'docs/guide/setup.mdx': SETUP });
          const setup = await connected(files);
          await importDocs(setup);
          if (kind === 'legacy') {
            const { id } = await pageAt(setup, 'guide');
            await db.prisma.gitFileState.updateMany({ where: { pageId: id }, data: { pagePathAtAgreement: null } });
            await db.prisma.page.update({ where: { id }, data: { path: 'other-guide', slug: 'other-guide' } });
            await setup.createPage({ title: 'New', slug: 'guide' });
          }
          if (kind === 'child')
            await setup.createPage({ title: 'New', slug: 'setup', path: 'guide/setup', parentId: (await pageAt(setup, 'guide')).id });
          if (kind === 'generated') {
            await setup.createPage({ title: 'One', slug: 'one', path: 'one' });
            await setup.createPage({ title: 'Two', slug: 'two', path: 'One' });
          }
          commitTo('main', { 'docs/other.md': '# Changed' });
          expect((await importDocs(setup)).status).toBe('SUCCEEDED');
          expect((await pageAt(setup, 'other')).content).toBe('# Changed');
          await db.prisma.page.update({ where: { id: (await pageAt(setup, 'other')).id }, data: { content: 'Another edit' } });
          const pushed = await commit(setup);
          expect(pushed.status).toBe('SUCCEEDED');
          expect(pullRequest()).toEqual({ added: [], deleted: [], changed: ['docs/other.md'] });
          expect(pushed.changedFiles).toContainEqual(expect.objectContaining({ status: 'skipped' }));
          const retried = await commit(setup);
          expect(retried.status).toBe('SUCCEEDED');
          expect(retried.changedFiles).toContainEqual(expect.objectContaining({ status: 'skipped' }));
          expect(pullRequest()).toEqual({ added: [], deleted: [], changed: ['docs/other.md'] });
        },
        60_000,
      );

      it.each(['available', 'missing', 'unread'])(
        'recovers an edit after a second spelling goes away with %s history',
        async (history) => {
          const setup = await connected({ [source]: INTRO });
          await importDocs(setup);
          if (history === 'unread') {
            await commit(setup);
            await workflow.disconnectGitHub(setup.project.id, 'synthetic');
            await connect(setup);
          }
          commitTo('main', { [source]: '# Revised', 'docs/First.md': SETUP });
          remote.versionsUnavailable = history === 'missing';
          expect((await importDocs(setup)).changedFiles).toContainEqual(expect.objectContaining({ path: source, status: 'skipped' }));
          remote.versionsUnavailable = false;
          commitTo('main', { 'docs/First.md': null });
          expect((await importDocs(setup)).status).toBe('SUCCEEDED');
          expect((await pageAt(setup, 'first')).content).toBe('# Revised');
          expect((await commit(setup)).status).toBe('SUCCEEDED');
          expect(filesOn('nibleaf/docs').get(source)).toBe('# Revised');
        },
        60_000,
      );

      it.each(['100755', 'move', '120000', '160000'])(
        'edits alongside a repository entry (%s)',
        async (kind) => {
          const mode = kind === 'move' ? '100755' : kind;
          const setup = await connected({ [source]: INTRO, 'docs/other.md': SETUP });
          await importDocs(setup);
          await commit(setup);
          const head = remote.repository?.heads.get('nibleaf/docs');
          if (!head) throw new Error('Missing commit');
          const { GitHubProvider } = await vi.importActual<typeof import('./github')>('./github');
          const provider = new GitHubProvider('token', async (url, init) => {
            if (String(url).endsWith('/git/blobs')) return Response.json({ sha: blobSha(JSON.parse(String(init?.body)).content) });
            const data = String(url).includes('/git/trees/')
              ? { truncated: false, tree: [{ type: mode === '160000' ? 'commit' : 'blob', mode, path: source, size: 3, sha: 'abc' }] }
              : { tree: { sha: 'base' }, sha: 'new' };
            if (String(url).endsWith('/git/trees')) remote.writtenTree = JSON.parse(String(init?.body)).tree;
            return Response.json(data);
          });
          await provider.listMarkdownFiles('acme/docs', head, 'unrelated');
          remote.provider = provider;
          if (kind === 'move') await move(setup);
          await db.prisma.page.updateMany({ where: { projectId: setup.project.id }, data: { content: 'Edited' } });
          const pushed = await commit(setup);
          expect(pushed.status).toBe('SUCCEEDED');
          expect(remote.writtenTree).toContainEqual(expect.objectContaining({ path: 'docs/other.md' }));
          const files = filesOn('nibleaf/docs');
          expect(files.get('docs/other.md')).toContain('Edited');
          if (mode === '100755') {
            const path = kind === 'move' ? destination : source;
            expect(remote.writtenTree).toContainEqual(expect.objectContaining({ path, mode }));
            expect(files.get(path)).toContain('Edited');
            if (kind === 'move') expect(files.has(source)).toBe(false);
          } else {
            expect(files.get(source)).toBe(INTRO);
            expect(pushed.changedFiles).toContainEqual(expect.objectContaining({ status: 'skipped', path: source }));
            await provider.listMarkdownFiles('acme/docs', remote.repository?.heads.get('nibleaf/docs') ?? '', 'unrelated');
            const retried = await commit(setup);
            expect(retried.status).toBe('SUCCEEDED');
            expect(retried.changedFiles).toContainEqual(expect.objectContaining({ status: 'skipped', path: source }));
            expect(filesOn('nibleaf/docs').get(source)).toBe(INTRO);
          }
        },
        60_000,
      );

      it('keeps a plain file plain on body edits', async () => {
        const setup = await connected({ [source]: '# Start\n\nOld' });
        await importDocs(setup);
        await db.prisma.page.update({ where: { id: (await pageAt(setup, 'first')).id }, data: { content: '# Start\n\nNew' } });
        await commit(setup);
        expect(filesOn('nibleaf/docs').get(source)).toBe('# Start\n\nNew');
      }, 60_000);

      it('keeps the extension after the source disappears during a pending move', async () => {
        const setup = await connected({ [source]: INTRO });
        await importDocs(setup);
        await move(setup);
        commitTo('main', { [source]: null });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect((await commit(setup)).status).toBe('SUCCEEDED');
        expect(filesOn('nibleaf/docs').get(destination)).toBe(INTRO);
      }, 60_000);

      it('recovers the original spelling on a round trip', async () => {
        const setup = await connected({ 'docs/First/index.md': INTRO });
        await importDocs(setup);
        const id = await move(setup);
        await commit(setup);
        await db.prisma.page.update({ where: { id }, data: { slug: 'first', path: 'first' } });
        expect((await commit(setup)).status).toBe('SUCCEEDED');
        expect(pullRequest()).toEqual({ added: [], changed: [], deleted: [] });
      }, 60_000);

      it('agrees with a heading-only title after a Git edit', async () => {
        const raw = '---\nsidebar_position: 3\n---\n# Old';
        const setup = await connected({ [source]: raw });
        await importDocs(setup);
        commitTo('main', { [source]: raw.replace('Old', 'New') });
        await importDocs(setup);
        expect((await pageAt(setup, 'first')).title).toBe('New');
        expect((await commit(setup)).status).toBe('SUCCEEDED');
        expect(pullRequest().changed).toEqual([]);
      }, 60_000);

      it('accepts an edit to the former file after pushing a move', async () => {
        const setup = await connected({ [source]: INTRO });
        await importDocs(setup);
        const id = await move(setup);
        await commit(setup);
        commitTo('main', { [source]: '# Different' });
        await answer(setup, await importDocs(setup), 'THEIRS');
        expect(await pagesOf(setup)).toEqual(['next']);
        expect(await pageAt(setup, 'next')).toMatchObject({ id, content: '# Different' });
        expect((await commit(setup)).status).toBe('SUCCEEDED');
        expect(filesOn('nibleaf/docs').has(source)).toBe(false);
        expect(filesOn('nibleaf/docs').get(destination)).toBe('# Different');
      }, 60_000);

      it.each(['OURS', 'THEIRS'] as const)(
        'applies %s after Git deletes an edited file',
        async (choice) => {
          const setup = await connected({ [source]: INTRO });
          await importDocs(setup);
          await db.prisma.page.update({ where: { id: (await pageAt(setup, 'first')).id }, data: { content: 'Updated' } });
          commitTo('main', { [source]: null });
          await answer(setup, await commit(setup), choice);
          expect(await pagesOf(setup)).toEqual(choice === 'OURS' ? ['first'] : []);
        },
        60_000,
      );
    });

    it.each(['md', 'mdx'])('imports a folder index.%s as the parent without changing relative links (#1111)', async (extension) => {
      const setup = await connected({
        [`docs/reference/index.${extension}`]: '[Errors](./errors.md)',
        'docs/reference/errors.md': 'Errors',
        'docs/guides/setup.md': `[Reference](../reference/index.${extension})`,
      });
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      const landing = await pageAt(setup, 'reference');
      expect(await pagesOf(setup)).toEqual(['guides/setup', 'reference', 'reference/errors']);
      expect(landing.kind).toBe('PAGE');
      expect((await pageAt(setup, 'reference/errors')).parentId).toBe(landing.id);
      const snapshot = await deployments.getCurrentSnapshot(setup.project.id);
      expect(snapshot.pages.find((page) => page.id === landing.id)?.folderLinks).toBe(true);
      const flags = await pages.editorFolderLinks(setup.project.id, landing.branchId);
      expect(flags(landing)).toEqual({ folderLinks: true });
      expect(snapshot.pages.find((page) => page.path === 'reference/errors')?.folderLinks).toBe(false);
      expect(findBrokenInternalLinks(snapshot)).toEqual([]);
      expect(landing.content).toBe('[Errors](./errors.md)');
      expect(await importDocs(setup)).toMatchObject({ status: 'SUCCEEDED', changedFiles: [] });
      expect(await pageAt(setup, 'reference')).toEqual(landing);
      commitTo('main', { 'docs/reference/extra.md': 'Another file' });
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      expect((await pageAt(setup, 'reference/extra')).parentId).toBe(landing.id);
      expect((await commit(setup)).status).toBe('SUCCEEDED');
      const pushed = await deployments.getCurrentSnapshot(setup.project.id);
      expect(pushed.pages.find((page) => page.id === landing.id)?.folderLinks).toBe(true);
      expect(findBrokenInternalLinks(pushed)).toEqual([]);
    });

    it('preserves landing file links across a rename until Git catches up', async () => {
      const content = '[Errors](./errors.md)';
      const setup = await connected({ 'docs/reference/index.md': content, 'docs/reference/errors.md': 'Errors' });
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      const landing = await pageAt(setup, 'reference');
      await pages.updatePage(setup.project.id, landing.id, { slug: 'api' });
      expect((await pageAt(setup, 'api')).content).toBe(content);
      const draft = await deployments.getCurrentSnapshot(setup.project.id);
      expect(draft.pages.find((page) => page.id === landing.id)?.folderLinks).toBeUndefined();
      expect(findBrokenInternalLinks(draft)).toMatchObject([{ href: './errors.md' }]);
      expect((await commit(setup)).status).toBe('SUCCEEDED');
      expect(
        await db.prisma.gitFileState.findMany({
          where: { pageId: landing.id, ownership: 'SHARED' },
          orderBy: { path: 'asc' },
          select: { path: true, baseExists: true },
        }),
      ).toEqual([
        { path: 'docs/api/index.md', baseExists: true },
        { path: 'docs/reference/index.md', baseExists: false },
      ]);
      const synced = await deployments.getCurrentSnapshot(setup.project.id);
      expect(synced.pages.find((page) => page.id === landing.id)?.folderLinks).toBe(true);
      expect((await pages.editorFolderLinks(setup.project.id, landing.branchId))(await pageAt(setup, 'api'))).toEqual({ folderLinks: true });
      expect(findBrokenInternalLinks(synced)).toEqual([]);
    });

    it('warns before deleting a page linked from its folder landing', async () => {
      const setup = await connected({ 'docs/reference/index.md': '[Errors](./errors.md)', 'docs/reference/errors.md': 'Errors' });
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      const { getPageInboundLinks } = await import('../page-inbound-links');
      const child = await pageAt(setup, 'reference/errors');
      expect(await getPageInboundLinks(setup.project.id, child.id)).toMatchObject({ total: 1, pages: [{ path: 'reference' }] });
    });

    it('requires one live sync binding for a folder index', async () => {
      const setup = await connected({ 'docs/reference/index.md': 'Landing' });
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      const landing = await pageAt(setup, 'reference');
      const { connectionId } = await db.prisma.gitFileState.findFirstOrThrow({ where: { pageId: landing.id } });
      const flag = async () => (await deployments.getCurrentSnapshot(setup.project.id)).pages.find((page) => page.id === landing.id)?.folderLinks;
      const old = await db.prisma.gitFileState.create({ data: { connectionId, path: 'docs/old.md', pageId: landing.id, baseExists: false } });
      expect(await flag()).toBe(true);
      await db.prisma.gitFileState.update({ where: { id: old.id }, data: { baseExists: true, ownership: 'CUSTOMER' } });
      expect(await flag()).toBe(true);
      expect((await pages.editorFolderLinks(setup.project.id, landing.branchId))(landing)).toEqual({ folderLinks: true });
      await db.prisma.gitFileState.update({ where: { id: old.id }, data: { ownership: 'SHARED' } });
      expect(await flag()).toBeUndefined();
      expect((await pages.editorFolderLinks(setup.project.id, landing.branchId))(landing)).toEqual({});
      await db.prisma.gitFileState.update({ where: { id: old.id }, data: { pageId: null } });
      expect(await flag()).toBe(true);
      await db.prisma.gitFileState.updateMany({ where: { pageId: landing.id }, data: { baseExists: false } });
      expect(await flag()).toBeUndefined();
    });

    it.each(['docusaurus-site', 'readme-export'])('leaves every file in the %s content folder intact (#1374)', async (name) => {
      const root = resolve(import.meta.dirname, '../importers/fixtures', name);
      const files = Object.fromEntries(
        readdirSync(root, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => {
            const file = resolve(entry.parentPath, entry.name);
            return [relative(root, file).replaceAll('\\', '/'), readFileSync(file, 'utf8')];
          }),
      );
      const setup = await connected(files);
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      const ledger = () =>
        db.prisma.gitFileState.findMany({ where: { connection: { projectId: setup.project.id }, ownership: 'SHARED' }, orderBy: { path: 'asc' } });
      const before = await ledger();
      expect(before.length).toBeGreaterThan(1);
      expect(before.every((row) => row.pageId && row.pagePathAtAgreement)).toBe(true);
      expect((await commit(setup)).status).toBe('SUCCEEDED');
      expect(pullRequest()).toEqual({ added: [], changed: [], deleted: [] });
      // #1378 covers generator files outside the imported folder.
      expect(pullRequest(true).added).toEqual(expect.arrayContaining(['docs.json', '.nibleaf/content-map.json', 'src/router.tsx']));
      const map = JSON.parse(filesOn('nibleaf/docs').get('.nibleaf/content-map.json') ?? '{}');
      expect(map).toEqual(Object.fromEntries(before.map(({ pageId, path }) => [pageId, path])));
      const sha = remote.repository?.heads.get('nibleaf/docs');
      expect(await commit(setup)).toMatchObject({ status: 'SUCCEEDED', changedFiles: [] });
      expect(remote.repository?.heads.get('nibleaf/docs')).toBe(sha);
      expect(await importDocs(setup)).toMatchObject({ status: 'SUCCEEDED', changedFiles: [] });
      expect(await ledger()).toEqual(before);
    });

    it('keeps spelling, header and extension across edits, a pull and a move (#1374)', async () => {
      const file = 'docs/Guide_Name/INDEX.MD';
      const header = '---\r\ntitle: Guide\r\nsidebar_position: 2 # order\r\n---\r\n';
      const setup = await connected({ [file]: `${header}\r\nStart here` });
      await importDocs(setup);
      const page = await db.prisma.page.findFirstOrThrow({ where: { projectId: setup.project.id, kind: 'PAGE' } });
      const body = '\r\n\r\n<Note>New</Note>';
      await db.prisma.page.update({ where: { id: page.id }, data: { content: body } });
      expect((await commit(setup)).status).toBe('SUCCEEDED');
      expect(pullRequest()).toEqual({ added: [], changed: [file], deleted: [] });
      expect(filesOn('nibleaf/docs').get(file)).toBe(header + body);
      await db.prisma.page.update({ where: { id: page.id }, data: { path: 'api', slug: 'api' } });
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      expect(await db.prisma.gitFileState.findFirst({ where: { pageId: page.id } })).toMatchObject({ pagePathAtAgreement: page.path });
      expect((await commit(setup)).status).toBe('SUCCEEDED');
      expect(pullRequest()).toEqual({ added: ['docs/api/INDEX.MD'], changed: [], deleted: [file] });
      expect(filesOn('nibleaf/docs').get('docs/api/INDEX.MD')).toBe(header + body);
      expect(await db.prisma.gitFileState.findMany({ where: { pageId: page.id, baseExists: true } })).toMatchObject([
        { path: 'docs/api/INDEX.MD', pagePathAtAgreement: 'api' },
      ]);
    });

    it.each(['changed', 'occupied', 'same text'])('keeps both sides when a move overlaps a Git change (%s, #1374)', async (kind) => {
      const source = 'docs/first.md';
      const destination = 'docs/next.md';
      const setup = await connected({ [source]: INTRO });
      await importDocs(setup);
      const { id } = await pageAt(setup, 'first');
      await db.prisma.page.update({ where: { id }, data: { slug: 'next', path: 'next' } });
      commitTo('main', kind === 'changed' ? { [source]: 'Different' } : { [destination]: kind === 'occupied' ? 'Other' : INTRO });
      expect((await commit(setup)).status).toBe('CONFLICT');
      expect(remote.repository?.heads.has('nibleaf/docs')).toBe(false);
      expect((await pageAt(setup, 'next')).id).toBe(id);
    });

    it.each([
      'docs2/first.md',
      'docs/../first.md',
      'docs//first.md',
      'docs/./first.md',
      'docs/first\\one.md',
      'docs/first\t.md',
      '/docs/first.md',
      'C:/docs/first.md',
    ])('checks the stored content path %s (#1374)', async (path) => {
      const setup = await connected({ 'docs/first.md': INTRO });
      await importDocs(setup);
      const { id } = await pageAt(setup, 'first');
      await db.prisma.gitFileState.updateMany({ where: { pageId: id }, data: { path } });
      expect((await commit(setup)).changedFiles).toContainEqual(expect.objectContaining({ status: 'skipped', path }));
      expect(pullRequest()).toEqual({ added: [], changed: [], deleted: [] });
    });

    it.each([
      ['next', 'NEXT'],
      ['caf\u00e9', 'cafe\u0301'],
    ])('keeps an existing spelling of %s on a move (#1374)', async (slug, other) => {
      const setup = await connected({ 'docs/first.md': INTRO });
      await importDocs(setup);
      const { id } = await pageAt(setup, 'first');
      await db.prisma.page.update({ where: { id }, data: { slug, path: slug } });
      commitTo('main', { [`docs/${other}.md`]: 'Other' });
      expect((await commit(setup)).changedFiles).toContainEqual(expect.objectContaining({ status: 'skipped', path: 'docs/first.md' }));
      expect(pullRequest()).toEqual({ added: [], changed: [], deleted: [] });
    });

    it('checks the settings revision before publishing a commit (#1374)', async () => {
      const setup = await connected({ 'docs/guide.md': INTRO });
      await importDocs(setup);
      remote.beforeCommit = async () => {
        await db.prisma.gitConnection.update({ where: { projectId: setup.project.id }, data: { settingsRevision: { increment: 1 } } });
      };
      expect(await commit(setup)).toMatchObject({ status: 'FAILED', error: 'git:settings-changed', completedAt: expect.any(Date) });
      expect(remote.repository?.heads.has('nibleaf/docs')).toBe(false);
    });

    it('records both addresses when a section moves after adopting older links (#1374)', async () => {
      const setup = await connected({ 'docs/start/index.md': INTRO, 'docs/start/help.mdx': SETUP });
      const { connectionId } = await importDocs(setup);
      const landing = await pageAt(setup, 'start');
      const child = await pageAt(setup, 'start/help');
      await db.prisma.gitFileState.updateMany({ where: { connectionId }, data: { pagePathAtAgreement: null } });
      await importDocs(setup);
      const links = () =>
        db.prisma.gitFileState.findMany({
          where: { connectionId, baseExists: true, pageId: { not: null } },
          orderBy: { path: 'asc' },
          select: { path: true, pageId: true, pagePathAtAgreement: true },
        });
      expect(await links()).toEqual([
        { path: 'docs/start/help.mdx', pageId: child.id, pagePathAtAgreement: 'start/help' },
        { path: 'docs/start/index.md', pageId: landing.id, pagePathAtAgreement: 'start' },
      ]);
      await pages.updatePage(setup.project.id, landing.id, { slug: 'manual' });
      expect((await commit(setup)).status).toBe('SUCCEEDED');
      expect(pullRequest()).toEqual({
        added: ['docs/manual/help.mdx', 'docs/manual/index.md'],
        changed: [],
        deleted: ['docs/start/help.mdx', 'docs/start/index.md'],
      });
      expect(await links()).toEqual([
        { path: 'docs/manual/help.mdx', pageId: child.id, pagePathAtAgreement: 'manual/help' },
        { path: 'docs/manual/index.md', pageId: landing.id, pagePathAtAgreement: 'manual' },
      ]);
    });

    it('adopts the current address of an older link without guessing a rename (#1374)', async () => {
      const file = 'docs/guide.md';
      const setup = await connected({ [file]: INTRO });
      await importDocs(setup);
      const { id } = await pageAt(setup, 'guide');
      await db.prisma.gitFileState.updateMany({ where: { pageId: id }, data: { pagePathAtAgreement: null } });
      await db.prisma.page.update({ where: { id }, data: { slug: 'other', path: 'other' } });
      expect((await commit(setup)).status).toBe('SUCCEEDED');
      expect(pullRequest()).toEqual({ added: [], changed: [], deleted: [] });
      expect(await db.prisma.gitFileState.findFirst({ where: { pageId: id } })).toMatchObject({ path: file, pagePathAtAgreement: 'other' });
    });

    it.each(['reference', 'a/b'])('keeps later children under %s after merging the first push (#1111)', async (folder) => {
      const setup = await connected({ [`docs/${folder}/index.md`]: 'Landing', [`docs/${folder}/errors.md`]: 'Errors' });
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      const landing = await pageAt(setup, folder);
      expect((await commit(setup)).status).toBe('SUCCEEDED');
      expect(filesOn('nibleaf/docs').has(`docs/${folder}/index.md`)).toBe(true);
      expect(filesOn('nibleaf/docs').has(`docs/${folder}.mdx`)).toBe(false);
      const head = remote.repository?.heads.get('nibleaf/docs');
      if (!head) throw new Error('Missing commit');
      remote.repository?.heads.set('main', head);
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      commitTo('main', { [`docs/${folder}/extra.md`]: 'Another file' });
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      expect(await pagesOf(setup)).toEqual([folder, `${folder}/errors`, `${folder}/extra`]);
      expect((await pageAt(setup, `${folder}/extra`)).parentId).toBe(landing.id);
    });

    it('keeps guide.md separate from a guide folder without an index (#1111)', async () => {
      const setup = await connected({ 'docs/guide.md': 'Guide', 'docs/guide/first.md': 'First' });
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      const group = await pageAt(setup, 'guide-2');
      expect(group.kind).toBe('GROUP');
      expect((await pageAt(setup, 'guide')).kind).toBe('PAGE');
      expect((await pageAt(setup, 'guide-2/first')).parentId).toBe(group.id);
      commitTo('main', { 'docs/guide/extra.md': 'Extra' });
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      expect((await pageAt(setup, 'guide-2/extra')).parentId).toBe(group.id);
    });

    it.each(['index.md', 'INDEX.MD'])('prefers the exact landing address when %s and index.mdx coexist (#1111)', async (file) => {
      const setup = await connected({ [`docs/a/${file}`]: 'First', 'docs/a/index.mdx': 'Second', 'docs/a/b.md': 'Child' });
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      const landing = await pageAt(setup, 'a');
      expect((await pageAt(setup, 'a/b')).parentId).toBe(landing.id);
      commitTo('main', { 'docs/a/c.md': 'Later' });
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      expect(await pagesOf(setup)).toEqual(['a', 'a-2', 'a/b', 'a/c']);
      expect((await pageAt(setup, 'a/c')).parentId).toBe(landing.id);
    });

    const addStarter = (setup: Fixture) =>
      db.prisma.page.create({
        data: {
          projectId: setup.project.id,
          branchId: setup.branch.id,
          languageId: setup.language.id,
          title: starterContent.STARTER_GETTING_STARTED_TITLE,
          icon: starterContent.STARTER_GETTING_STARTED_ICON,
          slug: 'getting-started',
          path: 'getting-started',
          content: starterContent.STARTER_GETTING_STARTED_CONTENT,
        },
      });

    it('gives a folder the address of an untouched starter on the first sync (#1113)', async () => {
      const setup = await fixture();
      await addStarter(setup);
      repository({ 'docs/getting-started/installation.md': SETUP });
      await connect(setup);
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      const folder = await pageAt(setup, 'getting-started');
      expect(await pagesOf(setup)).toEqual(['getting-started/installation']);
      expect(folder.kind).toBe('GROUP');
      expect(await importDocs(setup)).toMatchObject({ status: 'SUCCEEDED', changedFiles: [] });
      expect(await pageAt(setup, 'getting-started')).toEqual(folder);
    });

    it.each(['OPEN', 'RETURNED', 'reader check'])(
      'keeps a starter referenced by a proposal or reader check (%s) in both imports (#1113)',
      async (reason) => {
        const setup = await fixture();
        const starter = await addStarter(setup);
        const { id: pageId, projectId, title, content } = starter;
        if (reason === 'reader check') {
          await db.prisma.readerCheck.create({
            data: { projectId, languageCode: 'en', question: 'Where do I begin?', targets: [{ pageId, sectionId: 'start' }] },
          });
        } else {
          await db.prisma.changeProposal.create({
            data: {
              projectId,
              pageId,
              pagePath: starter.path,
              languageCode: 'en',
              baseVersion: 1,
              baseTitle: title,
              baseContent: content,
              title,
              content: 'Proposed edit',
              status: reason,
            },
          });
        }
        const target = { projectId, branchId: starter.branchId, languageId: starter.languageId };
        expect(await persistence.removeImportPlaceholders(target)).toBe(0);
        repository({ 'docs/getting-started/installation.md': SETUP });
        await connect(setup);
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect(await pagesOf(setup)).toEqual(['getting-started', 'getting-started-2/installation']);
        expect(await pageAt(setup, 'getting-started')).toEqual(starter);
      },
    );

    it('ignores a reader check with no list of targets (#1374)', async () => {
      const setup = await fixture();
      const { projectId } = await addStarter(setup);
      await db.prisma.readerCheck.create({ data: { projectId, languageCode: 'en', question: 'How do I begin?', targets: {} } });
      repository({ 'docs/getting-started/installation.md': SETUP });
      await connect(setup);
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      expect(await pagesOf(setup)).toEqual(['getting-started/installation']);
    });

    it('keeps the starter when the only incoming child is too large after decoding (#1113)', async () => {
      const setup = await fixture();
      const starter = await addStarter(setup);
      remote.rawFile = Buffer.alloc(700_000, 0xff);
      const file = 'docs/getting-started/large.md';
      repository({ [file]: remote.rawFile.toString('utf8') });
      await connect(setup);
      expect((await importDocs(setup)).changedFiles).toContainEqual(expect.objectContaining({ path: file, reason: 'too-large' }));
      expect(await pageAt(setup, 'getting-started')).toEqual(starter);
    });

    it('rolls back starter removal when a later file cannot be applied (#1113)', async () => {
      const setup = await fixture();
      const starter = await addStarter(setup);
      await db.prisma.language.create({ data: { projectId: setup.project.id, code: 'zh', label: 'Chinese' } });
      repository({ 'docs/getting-started/installation.md': SETUP, 'docs/zh/intro.md': INTRO });
      await connect(setup);
      await expect(importDocs(setup)).rejects.toThrow('outside the');
      expect(await pageAt(setup, 'getting-started')).toEqual(starter);
      expect(await pagesOf(setup)).toEqual(['getting-started']);
    });

    it.each([false, true])('keeps an indexed folder together when the starter is edited: %s (#1111, #1113)', async (edited) => {
      const setup = await fixture();
      const starter = await addStarter(setup);
      if (edited) await db.prisma.page.update({ where: { id: starter.id }, data: { content: 'Keep my changes' } });
      repository({ 'docs/getting-started/index.md': INTRO, 'docs/getting-started/first.md': SETUP });
      await connect(setup);
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      const folder = edited ? 'getting-started-2' : 'getting-started';
      const landing = await pageAt(setup, folder);
      expect(landing.kind).toBe('PAGE');
      expect(landing.id).not.toBe(starter.id);
      expect((await pageAt(setup, `${folder}/first`)).parentId).toBe(landing.id);
      expect(await importDocs(setup)).toMatchObject({ status: 'SUCCEEDED', changedFiles: [] });
      commitTo('main', { 'docs/getting-started/next.md': 'Next' });
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      expect((await pageAt(setup, `${folder}/next`)).parentId).toBe(landing.id);
      if (edited) expect(await pageAt(setup, 'getting-started')).toMatchObject({ id: starter.id, content: 'Keep my changes' });
    });

    it.each(['edit', 'child', 'comment', 'revision', 'grant', 'review', 'source', 'Git file', 'later pull'])(
      'keeps a starter with %s (#1113)',
      async (reason) => {
        const setup = await fixture();
        const starter = await addStarter(setup);
        const { projectId, id: pageId, branchId, languageId } = starter;
        if (reason === 'edit') await db.prisma.page.update({ where: { id: pageId }, data: { content: 'Our product' } });
        if (reason === 'child') await setup.createPage({ title: 'Child', slug: 'child', parentId: pageId, path: 'getting-started/child' });
        if (reason === 'comment') {
          const user = await db.prisma.user.create({ data: { name: 'Writer', email: `${randomUUID()}@example.com` } });
          userIds.push(user.id);
          await db.prisma.comment.create({ data: { projectId, pageId, userId: user.id, body: 'Keep' } });
        }
        if (reason === 'revision')
          await db.prisma.pageRevision.create({ data: { projectId, pageId, title: 'Old', content: 'Old', contentBytes: 6, reason: 'autosave' } });
        if (reason === 'grant') {
          const audience = await db.prisma.audience.create({ data: { projectId, name: 'Readers' } });
          await db.prisma.audienceGrant.create({ data: { projectId, pageId, scopeKey: `PAGE:${pageId}`, audienceId: audience.id } });
        }
        if (reason === 'review')
          await db.prisma.pageTranslationReview.create({
            data: {
              projectId,
              pageId,
              sourcePageId: 'source',
              sourceHash: 'hash',
              sourceTitle: 'Source',
              decision: 'reviewed',
              reviewedAt: new Date(),
            },
          });
        if (reason === 'source')
          await db.prisma.pageGitImportSource.create({ data: { projectId, pageId, branchId, languageId, path: 'docs/start.md' } });
        const before = await pageAt(setup, 'getting-started');
        repository({});
        await connect(setup);
        if (reason === 'Git file') {
          const connection = await db.prisma.gitConnection.findUniqueOrThrow({ where: { projectId } });
          await db.prisma.gitFileState.create({
            data: { connectionId: connection.id, branchId, languageId, pageId, path: 'docs/start.md', baseExists: false },
          });
        }
        if (reason === 'later pull') expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        commitTo('main', { 'docs/getting-started/installation.md': SETUP });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect(await pageAt(setup, 'getting-started')).toEqual(before);
        expect(await pageAt(setup, 'getting-started-2/installation')).toMatchObject({ kind: 'PAGE' });
      },
    );

    it.each([true, false])('keeps a legacy split tree (numbered index: %s) and a numbered starter folder (#1111, #1113)', async (numberedIndex) => {
      const setup = await fixture();
      const starter = await addStarter(setup);
      repository({ 'docs/reference/index.md': 'Reference', 'docs/reference/errors.md': 'Errors', 'docs/getting-started/intro.md': INTRO });
      await connect(setup);
      // The same files and ledger as a pre-fix site. Recreate its stored tree and leave the ledger intact.
      await db.prisma.page.update({ where: { id: starter.id }, data: { content: 'Edited' } });
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      await db.prisma.page.update({ where: { id: starter.id }, data: { content: starter.content } });
      const index = await pageAt(setup, 'reference');
      const child = await pageAt(setup, 'reference/errors');
      if (numberedIndex) await db.prisma.page.update({ where: { id: index.id }, data: { path: 'reference-2', slug: 'reference-2' } });
      const slug = numberedIndex ? 'reference' : 'reference-2';
      const group = await db.prisma.page.create({
        data: {
          projectId: setup.project.id,
          branchId: setup.branch.id,
          languageId: setup.language.id,
          kind: 'GROUP',
          title: 'Reference',
          slug,
          path: slug,
        },
      });
      await db.prisma.page.update({ where: { id: child.id }, data: { parentId: group.id, path: `${slug}/errors` } });
      const rows = () => db.prisma.page.findMany({ where: { projectId: setup.project.id }, orderBy: { id: 'asc' } });
      const before = await rows();
      expect(await importDocs(setup)).toMatchObject({ status: 'SUCCEEDED', changedFiles: [] });
      expect(await rows()).toEqual(before);
      commitTo('main', { 'docs/reference/extra.md': 'Extra', 'docs/getting-started/more.md': 'More' });
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      expect((await pageAt(setup, `${slug}/extra`)).parentId).toBe(group.id);
      expect((await pageAt(setup, 'getting-started-2/more')).kind).toBe('PAGE');
      expect(await rows()).toEqual(expect.arrayContaining(before));
      expect(await rows()).toHaveLength(before.length + 2);
    });

    it.each(['main', 'nibleaf/docs'])('does not mark a restriction on %s as applied by reading the other branch', async (branch) => {
      const setup = await fixture();
      await setup.createPage({ title: 'Intro', slug: 'intro', content: 'Hello' });
      repository({});
      const draft = hiddenIntro.replace('hidden', 'draft');
      if (branch !== 'main') remote.repository?.heads.set('nibleaf/docs', 'main-0');
      commitTo(branch, { [path]: draft });
      await connect(setup);
      if (branch === 'main') remote.repository?.heads.set('nibleaf/docs', 'main-0');
      expect(await db.prisma.gitFileState.findFirst({ where: { pageId: (await pageAt(setup, 'intro')).id } })).toMatchObject({
        baseContent: draft,
        remoteBlobSha: null,
      });
      expect((await run(setup, { sourceRef: branch === 'main' ? 'nibleaf/docs' : 'main' })).status).toBe('SUCCEEDED');
      expect((await pageAt(setup, 'intro')).hidden).toBe(false);
      if (branch === 'main') expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      else {
        expect((await commit(setup)).status).toBe('SUCCEEDED');
        expect(filesOn(branch).get(path)).toBe(draft);
      }
      expect((await pageAt(setup, 'intro')).hidden).toBe(true);
    });

    it('hides the numbered copy when a hidden page has changed since disconnecting', async () => {
      const file = 'docs/intro.md';
      const setup = await connected({ [file]: INTRO });
      await importDocs(setup);
      await workflow.disconnectGitHub(setup.project.id, 'synthetic');
      await db.prisma.page.update({ where: { id: (await pageAt(setup, 'intro')).id }, data: { hidden: true, content: 'Changed' } });
      await connect(setup);
      expect((await importDocs(setup)).changedFiles).toContainEqual(expect.objectContaining({ path: file, hidden: true }));
      expect((await pageAt(setup, 'intro-2')).hidden).toBe(true);
    });

    it.each([false, true])('keeps unreadable settings through an unrelated commit (noindex %s)', async (noindex) => {
      const file = 'docs/getting-started.mdx';
      const source = '---\ntitle: Getting started\ndescription: Start here\nicon: book\n---\n\nBody';
      const setup = await connected({ [file]: source, [path]: INTRO });
      await importDocs(setup);
      const original = await pageAt(setup, 'getting-started');
      expect(original.icon).toBe('book');
      if (noindex) await db.prisma.page.update({ where: { id: original.id }, data: { config: { seo: { noindex } } } });
      const invalid = source.replace('Start here', 'Use: this');
      commitTo('main', { [file]: invalid });
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      await db.prisma.page.update({ where: { id: (await pageAt(setup, 'intro')).id }, data: { content: 'Changed' } });
      expect((await commit(setup)).status).toBe('SUCCEEDED');
      expect(filesOn('nibleaf/docs').get(file)).toBe(invalid);
      expect(await pageAt(setup, 'getting-started')).toMatchObject({
        hidden: true,
        title: original.title,
        description: original.description,
        icon: original.icon,
      });
    });

    it('keeps a hidden page hidden and leaves its file alone on a round trip', async () => {
      const setup = await connected({ [path]: hiddenIntro });
      expect(await importDocs(setup)).toMatchObject({ status: 'SUCCEEDED', changedFiles: [{ path, hidden: true }] });
      expect((await pageAt(setup, 'intro')).hidden).toBe(true);
      expect(await importDocs(setup)).toMatchObject({ status: 'SUCCEEDED', changedFiles: [] });
      expect((await commit(setup)).status).toBe('SUCCEEDED');
      expect(pullRequest()).toEqual({ added: [], changed: [], deleted: [] });
    });

    it('adds only the missing line for a dashboard-hidden page on an existing connection', async () => {
      const setup = await connected({ [path]: INTRO, 'docs/other.mdx': INTRO });
      await importDocs(setup);
      const page = await pageAt(setup, 'intro');
      await db.prisma.page.update({ where: { id: page.id }, data: { hidden: true } });
      expect(await importDocs(setup)).toMatchObject({ status: 'SUCCEEDED', changedFiles: [] });
      const pushed = await commit(setup);
      expect(pushed.status).toBe('SUCCEEDED');
      expect(pushed.changedFiles).toContainEqual(expect.objectContaining({ path, hidden: true, publicRepository: true }));
      expect(pullRequest()).toEqual({ added: [], changed: [path], deleted: [] });
      expect(filesOn('nibleaf/docs').get(path)).toBe(hiddenIntro);
      expect(await importDocs(setup)).toMatchObject({ status: 'SUCCEEDED', changedFiles: [] });
      expect((await commit(setup)).status).toBe('SUCCEEDED');
      expect((await pageAt(setup, 'intro')).hidden).toBe(true);
    });

    it('keeps the restriction when Git removes the line', async () => {
      const setup = await connected({ [path]: INTRO });
      await importDocs(setup);
      const { id } = await pageAt(setup, 'intro');
      for (const hidden of [true, false]) {
        commitTo('main', { [path]: hidden ? hiddenIntro : INTRO });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect(await pageAt(setup, 'intro')).toMatchObject({ id, hidden: true });
      }
    });

    it('hides restricted files, keeps conditions out of results and preserves other settings when indexing changes', async () => {
      const setup = await connected({
        [path]: INTRO,
        'docs/limited.mdx': INTRO.replace('title:', 'if: private-audience\ntitle:'),
        'docs/draft.mdx': INTRO.replace('title:', 'draft: true\ntitle:'),
        'docs/unlisted.mdx': INTRO.replace('title:', 'unlisted: true\ntitle:'),
        'docs/unpublished.mdx': INTRO.replace('title:', 'published: false\ntitle:'),
      });
      const result = await importDocs(setup);
      expect(result.status).toBe('SUCCEEDED');
      expect(JSON.stringify(result.changedFiles)).not.toContain('private-audience');
      for (const name of ['limited', 'draft', 'unlisted', 'unpublished']) {
        expect((await pageAt(setup, name)).hidden).toBe(true);
        expect(result.changedFiles).toContainEqual(expect.objectContaining({ path: `docs/${name}.mdx`, hidden: true }));
      }
      const { id } = await pageAt(setup, 'intro');
      const config = { sidebarTitle: 'Start', seo: { metaTitle: 'Begin' } };
      await db.prisma.page.update({ where: { id }, data: { config } });
      commitTo('main', { [path]: INTRO.replace('title:', 'metadata:\n  robots: noindex, nofollow\ntitle:') });
      expect(await importDocs(setup)).toMatchObject({ status: 'SUCCEEDED', changedFiles: [{ path, noindex: true }] });
      expect(await pageAt(setup, 'intro')).toMatchObject({ hidden: false, config: { ...config, seo: { ...config.seo, noindex: true } } });
      commitTo('main', { [path]: INTRO });
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      expect((await pageAt(setup, 'intro')).config).toEqual({ ...config, seo: { ...config.seo, noindex: true } });
    });

    const restrict = async (setup: Fixture) => {
      const page = await pageAt(setup, 'intro');
      await db.prisma.page.update({ where: { id: page.id }, data: { hidden: true, config: { seo: { noindex: true } } } });
      return page.id;
    };
    const protectedPage = { hidden: true, config: { seo: { noindex: true } } };

    it.each(['docs/intro.md', path])('takes an upstream text edit without undoing dashboard restrictions in %s', async (file) => {
      const setup = await connected({ [file]: INTRO });
      await importDocs(setup);
      await restrict(setup);
      commitTo('main', { [file]: `${INTRO} edited` });
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      expect(await pageAt(setup, 'intro')).toMatchObject({ ...protectedPage, content: '\nHello edited' });
    });

    it.each([false, true])('keeps restrictions across an open PR when main changes (unread %s)', async (unread) => {
      const setup = await connected({ [path]: INTRO });
      await importDocs(setup);
      await restrict(setup);
      await commit(setup);
      if (unread) {
        await db.prisma.gitAuditEvent.deleteMany({ where: { projectId: setup.project.id } });
        await db.prisma.gitSyncOperation.deleteMany({ where: { connection: { projectId: setup.project.id } } });
      }
      commitTo('main', { [path]: `${INTRO} fixed` });
      const result = await importDocs(setup);
      if (unread) {
        // No surviving commit can vouch for the text. Choosing Git must still keep local restrictions.
        expect(result.status).toBe('CONFLICT');
        expect(await pageAt(setup, 'intro')).toMatchObject({ ...protectedPage, content: '\nHello' });
        await workflow.resolveGitConflict(setup.project.id, result.conflicts[0]?.id ?? '', 'synthetic', 'THEIRS');
        await workflow.processGitOperation(result.id);
      } else expect(result.status).toBe('SUCCEEDED');
      expect(await pageAt(setup, 'intro')).toMatchObject({ ...protectedPage, content: '\nHello fixed' });
    });

    it('keeps a restriction from main when the older PR branch changes', async () => {
      const setup = await connected({ [path]: INTRO });
      await importDocs(setup);
      await commit(setup);
      commitTo('main', { [path]: hiddenIntro });
      await importDocs(setup);
      commitTo('nibleaf/docs', { [path]: `${INTRO} edited` });
      expect((await commit(setup)).status).toBe('SUCCEEDED');
      expect(await pageAt(setup, 'intro')).toMatchObject({ hidden: true, content: '\nHello edited' });
      expect(filesOn('nibleaf/docs').get(path)).toBe(`${hiddenIntro} edited`);
    });

    it.each(['OURS', 'THEIRS', 'CUSTOM'] as const)('keeps both restrictions after resolving text with %s', async (choice) => {
      const setup = await connected({ [path]: INTRO });
      await importDocs(setup);
      const id = await restrict(setup);
      await db.prisma.page.update({ where: { id }, data: { content: 'Dashboard' } });
      commitTo('main', { [path]: `${INTRO} Git` });
      const asked = await importDocs(setup);
      expect(asked.status).toBe('CONFLICT');
      await workflow.resolveGitConflict(setup.project.id, asked.conflicts[0]?.id ?? '', 'synthetic', choice, 'Custom');
      await workflow.processGitOperation(asked.id);
      expect(await pageAt(setup, 'intro')).toMatchObject({
        ...protectedPage,
        content: choice === 'OURS' ? 'Dashboard' : choice === 'THEIRS' ? '\nHello Git' : 'Custom',
      });
    });

    it.each([false, true])('relinks Markdown on text alone when Git restricts it (%s)', async (inGit) => {
      const file = 'docs/intro.md';
      const setup = await connected({ [file]: INTRO });
      await importDocs(setup);
      const id = (await pageAt(setup, 'intro')).id;
      if (!inGit) await restrict(setup);
      await workflow.disconnectGitHub(setup.project.id, 'synthetic');
      if (inGit) commitTo('main', { [file]: hiddenIntro });
      await connect(setup);
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      expect(await pagesOf(setup)).toEqual(['intro']);
      expect(await pageAt(setup, 'intro')).toMatchObject({ id, hidden: true });
    });

    it('repairs a current-format agreement on a restricted Markdown file', async () => {
      const file = 'docs/intro.md';
      const setup = await connected({ [file]: hiddenIntro.replace('hidden', 'draft') });
      await importDocs(setup);
      const page = await pageAt(setup, 'intro');
      await db.prisma.page.update({ where: { id: page.id }, data: { hidden: false } });
      await db.prisma.gitFileState.updateMany({ where: { pageId: page.id }, data: { remoteBlobSha: null } });
      expect((await commit(setup)).status).toBe('SUCCEEDED');
      expect(filesOn('nibleaf/docs').get(file)).toBe(hiddenIntro.replace('hidden', 'draft'));
      expect((await pageAt(setup, 'intro')).hidden).toBe(true);
    });

    it('takes a new restriction even when the dashboard text wins a real conflict', async () => {
      const setup = await connected({ [path]: INTRO });
      await importDocs(setup);
      const { id } = await pageAt(setup, 'intro');
      await db.prisma.page.update({ where: { id }, data: { content: 'Dashboard' } });
      commitTo('main', { [path]: `${hiddenIntro} changed` });
      const asked = await importDocs(setup);
      expect(asked.status).toBe('CONFLICT');
      await workflow.resolveGitConflict(setup.project.id, asked.conflicts[0]?.id ?? '', 'synthetic', 'OURS');
      await workflow.processGitOperation(asked.id);
      expect(await pageAt(setup, 'intro')).toMatchObject({ hidden: true, content: 'Dashboard' });
    });

    it('keeps an intentional dashboard change while Git still has both lines', async () => {
      const source = hiddenIntro.replace('hidden: true', 'hidden: true\nnoindex: true');
      const setup = await connected({ [path]: source });
      await importDocs(setup);
      const { id } = await pageAt(setup, 'intro');
      await db.prisma.page.update({ where: { id }, data: { hidden: false, config: { seo: { noindex: false } } } });
      commitTo('main', { [path]: `${source} changed` });
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      expect(await pageAt(setup, 'intro')).toMatchObject({ hidden: false, config: { seo: { noindex: false } }, content: '\nHello changed' });
      await commit(setup);
      expect(filesOn('nibleaf/docs').get(path)).toBe(`${INTRO} changed`);
    });

    it('does not turn a visibility-only change into a text conflict when Git deletes a file', async () => {
      const setup = await connected({ [path]: INTRO });
      await importDocs(setup);
      await restrict(setup);
      commitTo('main', { [path]: null });
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      expect(await pagesOf(setup)).toEqual([]);
    });

    it('reports unreadable settings and a removed restriction by path', async () => {
      const setup = await connected({
        [path]: hiddenIntro,
        'docs/bad.mdx': '---\ntitle: private-value\nx: [\n---\nBody',
        'docs/mixed.mdx': INTRO.replace('title:', 'Hidden: yes\ntitle:'),
      });
      const result = await importDocs(setup);
      expect(result.changedFiles).toContainEqual(expect.objectContaining({ path: 'docs/bad.mdx', hidden: true, unreadable: true }));
      expect(JSON.stringify(result.changedFiles)).not.toContain('private-value');
      expect(await pageAt(setup, 'bad')).toMatchObject({ hidden: true, title: 'Bad' });
      expect((await pageAt(setup, 'mixed')).hidden).toBe(true);
      commitTo('main', { [path]: INTRO });
      expect(await importDocs(setup)).toMatchObject({ changedFiles: [{ path, hidden: true, restrictionRemoved: true }] });
    });

    it('imports them once, and the pull request deletes no page', async () => {
      const setup = await connected();
      expect(await importDocs(setup)).toMatchObject({
        status: 'SUCCEEDED',
        changedFiles: [
          { path: 'docs/guides/setup.md', status: 'added' },
          { path: 'docs/intro.mdx', status: 'added' },
        ],
      });
      expect(await pagesOf(setup)).toEqual(['guides/setup', 'intro']);
      expect(await pageAt(setup, 'guides/setup')).toMatchObject({ title: 'Set up', content: '\nInstall it.' });

      expect(await importDocs(setup)).toMatchObject({ status: 'SUCCEEDED', changedFiles: [] });
      expect(await pagesOf(setup)).toEqual(['guides/setup', 'intro']);

      await commit(setup);
      expect(pullRequest()).toEqual({ added: [], changed: [], deleted: [] });
      expect(filesOn('nibleaf/docs').get('docs/guides/setup.md')).toBe(SETUP);
    }, 60_000);

    it('stores a pull request preview without hidden pages', async () => {
      const setup = await connected();
      await importDocs(setup);
      await pages.updatePage(setup.project.id, (await pageAt(setup, 'guides/setup')).id, { hidden: true });
      await commit(setup);

      const preview = await db.prisma.gitPreview.findFirstOrThrow({ where: { projectId: setup.project.id, status: 'READY' } });
      expect(JSON.stringify(preview.snapshot)).toContain('"path":"intro"');
      expect(JSON.stringify(preview.snapshot)).not.toMatch(/Set up|Install it|guides\/setup/);
    }, 60_000);

    describe('the life of a pull request preview', () => {
      const DAY = 24 * 60 * 60 * 1000;
      afterEach(() => {
        remote.pullState = 'open';
        remote.pullNumber = 1;
        remote.pulls.clear();
        remote.reads = [];
        remote.failRead = 0;
        remote.whilePreviewBuilds = null;
        remote.onceAnswered = null;
      });

      /** The preview link in the pull request's description. */
      const postedToken = () => /\/git-preview\/([\w-]+)/.exec(remote.pullBody)?.[1] ?? '';
      const opens = (token: string) =>
        workflow.getReadyGitPreview(token, new Headers()).then(
          () => true,
          (error: Error) => {
            expect(error.message).toBe('git preview not found');
            return false;
          },
        );
      const withPreview = async () => {
        const setup = await connected();
        await importDocs(setup);
        await commit(setup);
        const token = postedToken();
        expect(await opens(token)).toBe(true);
        return { setup, token };
      };
      const edit = async (setup: Fixture, text: string) => pages.updatePage(setup.project.id, (await pageAt(setup, 'intro')).id, { content: text });
      const listed = async (setup: Fixture) => (await workflow.getGitWorkspaceStatus(setup.project.id))?.pullRequests[0]?.previews[0];
      const sync = (setup: Fixture, number: 1 | 2) => run(setup, { sourceRef: number === 1 ? 'nibleaf/docs' : 'feature', pullRequestNumber: number });
      const ready = (setup: Fixture) => db.prisma.gitPreview.count({ where: { projectId: setup.project.id, status: 'READY' } });
      /** The link Settings lists for a pull request. */
      const tokenOf = async (setup: Fixture, number: number) =>
        (await workflow.getGitWorkspaceStatus(setup.project.id))?.pullRequests
          .find((pull) => pull.number === number)
          ?.previews[0]?.url?.split('/')
          .pop() ?? '';
      /** GitHub reports a change of the pull request; a sync it queues is run. */
      const github = async (setup: Fixture, action: 'closed' | 'reopened', deliveryId: string = randomUUID(), number = 1) => {
        const state = action === 'closed' ? 'closed' : 'open';
        if (number === remote.pullNumber) remote.pullState = state;
        const prior = remote.pulls.get(number);
        if (prior) prior.state = state;
        const { default: app } = await import('@/modules/public/git/handlers');
        const body = JSON.stringify({
          action,
          number,
          repository: { full_name: 'acme/docs' },
          pull_request: {
            number,
            state,
            head: { ref: 'nibleaf/docs', repo: { full_name: prior?.headRepository ?? 'acme/docs' } },
            base: { ref: 'main' },
          },
        });
        const { webhookSecretEncrypted } = await db.prisma.gitConnection.findUniqueOrThrow({ where: { projectId: setup.project.id } });
        expect(webhookSecretEncrypted).toBeTruthy();
        const response = await app.request(`/webhook/${setup.project.id}`, {
          method: 'POST',
          body,
          headers: {
            'x-github-event': 'pull_request',
            'x-github-delivery': deliveryId,
            'x-hub-signature-256': `sha256=${createHmac('sha256', 'token').update(body).digest('hex')}`,
          },
        });
        expect(response.ok).toBe(true);
        const { data } = (await response.json()) as { data: { operationId?: string } };
        if (data.operationId) await workflow.processGitOperation(data.operationId);
      };

      it.each([false, true])('keeps the commit read by a pull when the PR advances during sync (commit supplied: %s)', async (pinned) => {
        const setup = await connected({ [path]: INTRO });
        await importDocs(setup);
        remote.repository?.heads.set('feature', 'main-0');
        remote.onceAnswered = async () => {
          commitTo('feature', { [path]: INTRO.replace('Hello', 'Later edit') });
        };
        const first = await run(setup, {
          sourceRef: 'feature',
          pullRequestNumber: 2,
          ...(pinned && { sourceSha: 'main-0', sourceRepository: 'acme/docs' }),
        });
        const latest = remote.repository?.heads.get('feature');
        expect(latest).not.toBe('main-0');
        expect(first.status).toBe('SUCCEEDED');
        expect((await pageAt(setup, 'intro')).content).toBe('\nHello');
        const token = await tokenOf(setup, 2);
        expect(await opens(token)).toBe(true);
        expect(await db.prisma.gitPullRequest.findFirstOrThrow({ where: { connectionId: first.connectionId, number: 2 } })).toMatchObject({
          headSha: latest,
        });
        const event = await db.prisma.gitAuditEvent.findFirstOrThrow({
          where: { projectId: setup.project.id, action: 'operation.pull.succeeded', metadata: { path: ['operationId'], equals: first.id } },
        });
        expect(event.metadata).toMatchObject({ commitSha: latest });
        expect(first.remoteSha).toBe('main-0');
        expect(await sync(setup, 2)).toMatchObject({ status: 'SUCCEEDED', remoteSha: latest });
        expect((await pageAt(setup, 'intro')).content).toBe('\nLater edit');
        const current = await tokenOf(setup, 2);
        expect(await opens(token)).toBe(false);
        expect(JSON.stringify((await workflow.getReadyGitPreview(current, new Headers())).snapshot)).toContain('Later edit');
      });

      it('ends 30 days after the preview was made, and the next sync makes a new link', async () => {
        const { setup, token } = await withPreview();
        const madeAgo = (ms: number) => db.prisma.gitPreview.update({ where: { token }, data: { completedAt: new Date(Date.now() - ms) } });
        await madeAgo(30 * DAY - 60_000);
        expect(await opens(token)).toBe(true);
        expect(await listed(setup)).toMatchObject({ status: 'READY', url: `/git-preview/${token}` });
        await madeAgo(30 * DAY);
        expect(await opens(token)).toBe(false);
        expect(await listed(setup)).toMatchObject({ status: 'EXPIRED', url: null });

        await commit(setup);
        expect(postedToken()).not.toBe(token);
        expect(await opens(postedToken())).toBe(true);
        expect(await opens(token)).toBe(false);
      }, 60_000);

      it('ends when the preview of a newer commit is ready', async () => {
        const { setup, token } = await withPreview();
        await edit(setup, 'Second text');
        await commit(setup);
        expect(postedToken()).not.toBe(token);
        expect(await opens(postedToken())).toBe(true);
        expect(await opens(token)).toBe(false);
      }, 60_000);

      it('goes on while a newer preview is built, and when that build fails', async () => {
        const { setup, token } = await withPreview();
        await edit(setup, 'Second text');
        let whileBuilding: Promise<boolean> | undefined;
        remote.whilePreviewBuilds = () => {
          whileBuilding = opens(token);
          throw new Error('Synthetic build failure');
        };
        await expect(commit(setup)).rejects.toThrow('Git sync failed.');
        expect(await db.prisma.gitPreview.count({ where: { projectId: setup.project.id, status: 'FAILED', error: 'git:failed' } })).toBe(1);
        expect(await whileBuilding).toBe(true);
        expect(await opens(token)).toBe(true);
      }, 60_000);

      it('ends for good when the pull request closes; a reopened one gets a new link', async () => {
        const { setup, token } = await withPreview();
        const where = { connection: { projectId: setup.project.id }, branch: 'nibleaf/docs' };
        expect(await db.prisma.gitBranchAgreement.count({ where })).toBeGreaterThan(0);
        await github(setup, 'closed');
        expect(await db.prisma.gitBranchAgreement.count({ where })).toBe(0);
        expect(await opens(token)).toBe(false);
        expect(await listed(setup)).toMatchObject({ status: 'EXPIRED', url: null });

        await github(setup, 'reopened');
        expect(await db.prisma.gitBranchAgreement.count({ where })).toBeGreaterThan(0);
        const reopened = await listed(setup);
        expect(reopened).toMatchObject({ status: 'READY' });
        const newToken = reopened?.url?.split('/').pop() ?? '';
        expect(newToken).not.toBe(token);
        expect(await opens(newToken)).toBe(true);
        expect(await opens(token)).toBe(false);
      }, 60_000);

      it('makes none for a pull request that closes while the preview is built', async () => {
        const { setup, token } = await withPreview();
        await edit(setup, 'Second text');
        let closing: Promise<void> | undefined;
        remote.whilePreviewBuilds = () => {
          closing = github(setup, 'closed');
        };
        await commit(setup);
        await closing;
        expect(await db.prisma.gitPreview.count({ where: { projectId: setup.project.id, status: 'READY' } })).toBe(0);
        expect(await opens(token)).toBe(false);
      }, 60_000);

      it('ends when a sync finds the pull request closed, without a webhook', async () => {
        const { setup, token } = await withPreview();
        remote.pullState = 'closed';
        await sync(setup, 1);
        expect(await opens(token)).toBe(false);
      }, 60_000);

      it.each([
        ['a sync', (setup: Fixture) => sync(setup, 1)],
        ['a commit', (setup: Fixture) => commit(setup)],
      ])(
        'makes none when the pull request closes before %s reads that it is open',
        async (_name, start) => {
          const { setup, token } = await withPreview();
          await edit(setup, 'Second text');
          remote.onceAnswered = () => github(setup, 'closed');
          await start(setup);
          expect(await ready(setup)).toBe(0);
          expect(await opens(token)).toBe(false);
          expect(await opens(postedToken())).toBe(false);
          expect(await db.prisma.gitPullRequest.findMany({ where: { connection: { projectId: setup.project.id } } })).toMatchObject([
            { state: 'closed' },
          ]);

          // Reopening is still possible.
          await github(setup, 'reopened');
          expect(await opens(await tokenOf(setup, 1))).toBe(true);
          expect(await opens(token)).toBe(false);
        },
        60_000,
      );

      it('makes none when the first pull request closes before Nibleaf has recorded it', async () => {
        const setup = await connected();
        await importDocs(setup);
        remote.onceAnswered = () => github(setup, 'closed');
        await commit(setup);
        expect(await ready(setup)).toBe(0);
        expect(await db.prisma.gitPullRequest.findMany({ where: { connection: { projectId: setup.project.id } } })).toMatchObject([
          { state: 'closed' },
        ]);
      }, 60_000);

      describe('with a second pull request at the same commit', () => {
        const withSecond = async () => {
          const first = await withPreview();
          remote.repository?.heads.set('feature', remote.repository.heads.get('nibleaf/docs') ?? '');
          return first;
        };

        it('gives each its own link, and closing one does not end the other', async () => {
          const { setup, token } = await withSecond();
          await sync(setup, 2);
          const second = await tokenOf(setup, 2);
          expect(second).not.toBe(token);
          expect(await opens(second)).toBe(true);
          expect(await opens(token)).toBe(true);

          await github(setup, 'closed');
          expect(await opens(token)).toBe(false);
          expect(await opens(second)).toBe(true);
        }, 60_000);

        it('keeps the first link when the build of the second fails', async () => {
          const { setup, token } = await withSecond();
          remote.whilePreviewBuilds = () => {
            throw new Error('Synthetic build failure');
          };
          await expect(sync(setup, 2)).rejects.toThrow('Git sync failed.');
          expect(await opens(token)).toBe(true);

          remote.whilePreviewBuilds = null;
          await sync(setup, 2);
          expect(await opens(await tokenOf(setup, 2))).toBe(true);
          expect(await opens(token)).toBe(true);
        }, 60_000);
      });

      it('leaves out a page a sync hides, also from a link made before', async () => {
        const usage = '---\ntitle: "Usage"\n---\n\nUse it.';
        const setup = await connected({ [path]: INTRO, 'docs/usage.mdx': usage });
        await importDocs(setup);
        await commit(setup);
        const stored = async (token: string) => JSON.stringify((await db.prisma.gitPreview.findUniqueOrThrow({ where: { token } })).snapshot);
        const served = async (token: string) => JSON.stringify((await workflow.getReadyGitPreview(token, new Headers())).snapshot);
        expect(await served(postedToken())).toContain('Hello');

        // The pull request hides a page: its new preview is stored without it.
        commitTo('nibleaf/docs', { [path]: hiddenIntro });
        expect((await sync(setup, 1)).status).toBe('SUCCEEDED');
        const token = await tokenOf(setup, 1);
        expect(token).not.toBe(postedToken());
        expect(await stored(token)).not.toContain('Hello');
        expect(await served(token)).toContain('Use it.');

        // The base branch hides another. The pull request is at the same commit, so its link stays, but does not show the page.
        commitTo('main', { 'docs/usage.mdx': usage.replace('\n---\n', '\nhidden: true\n---\n') });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect((await sync(setup, 1)).status).toBe('SUCCEEDED');
        expect(await tokenOf(setup, 1)).toBe(token);
        expect(await stored(token)).toContain('Use it.');
        expect(await served(token)).not.toMatch(/Use it|Hello/);
      }, 60_000);

      it.each([true, false])('saves a new PR on a reused branch (first close delivered: %s)', async (delivered) => {
        const { setup, token } = await withPreview();
        const projectId = setup.project.id;
        const branch = 'nibleaf/docs';
        if (delivered) await github(setup, 'closed');
        remote.pullNumber = 3;
        remote.pullState = 'open';
        await edit(setup, 'Second pull request');
        const pushed = await commit(setup);
        expect(pushed).toMatchObject({ status: 'SUCCEEDED', pullRequestNo: 3 });
        const current = postedToken();
        expect(await opens(token)).toBe(false);
        expect(await opens(current)).toBe(true);
        const where = { connectionId: pushed.connectionId, branch };
        const agreements = () => db.prisma.gitBranchAgreement.findMany({ where, orderBy: { path: 'asc' } });
        const saved = await agreements();
        expect(saved).toContainEqual(expect.objectContaining({ path, content: expect.stringContaining('Second pull request') }));
        await github(setup, 'closed');
        expect(await agreements()).toEqual(saved);
        expect(await opens(current)).toBe(true);
        const rows = await db.prisma.gitPullRequest.findMany({
          where: { connectionId: pushed.connectionId, headBranch: branch },
          orderBy: { number: 'asc' },
          include: { previews: true },
        });
        expect(rows).toMatchObject([
          { number: 1, state: 'closed', previews: [{ token, status: 'SUPERSEDED' }] },
          { number: 3, state: 'open', previews: [{ token: current, status: 'READY' }] },
        ]);
        expect((await workflow.getGitWorkspaceStatus(projectId))?.pullRequests.map((pull) => pull.number)).toEqual([3]);
        await github(setup, 'closed', randomUUID(), 3);
        expect(await agreements()).toEqual([]);
        expect(await opens(current)).toBe(false);
        await github(setup, 'closed');
        expect((await workflow.getGitWorkspaceStatus(projectId))?.pullRequests).toMatchObject([{ number: 3, state: 'closed' }]);
        remote.pullNumber = 1;
        await github(setup, 'reopened');
        expect(await opens(await tokenOf(setup, 1))).toBe(true);
        expect(await opens(token)).toBe(false);
        expect(await opens(current)).toBe(false);
      });

      const sameBranch = (setup: Fixture, number: number, repository = 'acme/docs') =>
        run(setup, {
          sourceRef: 'nibleaf/docs',
          sourceSha: remote.repository?.heads.get('nibleaf/docs'),
          sourceRepository: repository,
          pullRequestNumber: number,
        });
      const states = (setup: Fixture) =>
        db.prisma.gitPullRequest.findMany({
          where: { connection: { projectId: setup.project.id } },
          orderBy: { number: 'asc' },
          select: { number: true, state: true, headRepository: true },
        });
      const agreementsOnHead = (setup: Fixture) =>
        db.prisma.gitBranchAgreement.findMany({
          where: { connection: { projectId: setup.project.id }, branch: 'nibleaf/docs' },
          orderBy: { path: 'asc' },
        });

      it('keeps our link and branch agreements through two forks using the same branch name', async () => {
        const { setup, token } = await withPreview();
        const original = await agreementsOnHead(setup);
        expect(original.length).toBeGreaterThan(0);
        for (const [number, repository] of [
          [7, 'fork/docs'],
          [8, 'other/docs'],
        ] as const) {
          remote.pulls.set(number, { headRepository: repository, state: 'open' });
          expect(await sameBranch(setup, number, repository)).toMatchObject({ status: 'SUCCEEDED' });
        }
        expect(await states(setup)).toEqual([
          { number: 1, state: 'open', headRepository: 'acme/docs' },
          { number: 7, state: 'open', headRepository: 'fork/docs' },
          { number: 8, state: 'open', headRepository: 'other/docs' },
        ]);
        expect(await tokenOf(setup, 1)).toBe(token);
        expect(await opens(token)).toBe(true);
        expect(await opens(await tokenOf(setup, 7))).toBe(true);
        expect(await opens(await tokenOf(setup, 8))).toBe(true);
        await github(setup, 'closed', randomUUID(), 7);
        expect(await agreementsOnHead(setup)).toEqual(original);
        await github(setup, 'closed');
        expect(await agreementsOnHead(setup)).toEqual([]);
        expect((await workflow.getGitWorkspaceStatus(setup.project.id))?.pullRequests).toMatchObject([
          { number: 8, state: 'open' },
          { number: 7, state: 'closed' },
          { number: 1, state: 'closed' },
        ]);
        await run(setup, { sourceRef: 'nibleaf/docs' });
        expect(await agreementsOnHead(setup)).toEqual([]);
        expect((await states(setup))[2]?.state).toBe('open');
      });

      it('prefers the current base across two open PRs, then keeps the other base until its own close', async () => {
        const { setup, token } = await withPreview();
        remote.pulls.set(3, { state: 'open', baseBranch: 'release', headRepository: 'Acme/Docs' });
        await sameBranch(setup, 3);
        expect((await states(setup)).map((row) => row.state)).toEqual(['open', 'open']);
        expect(await tokenOf(setup, 1)).toBe(token);
        expect(await opens(token)).toBe(true);
        await github(setup, 'closed');
        expect(await agreementsOnHead(setup)).not.toEqual([]);
        expect(await opens(await tokenOf(setup, 3))).toBe(true);
        await github(setup, 'closed', randomUUID(), 3);
        expect(await agreementsOnHead(setup)).toEqual([]);
      });

      it('keeps a legacy open row if a refresh fails, then retries without extra reads on ordinary pushes', async () => {
        const { setup, token } = await withPreview();
        remote.reads = [];
        await edit(setup, 'Already open');
        expect(await commit(setup)).toMatchObject({ status: 'SUCCEEDED' });
        expect(remote.reads).toEqual([]);
        await db.prisma.gitPullRequest.updateMany({ where: { connection: { projectId: setup.project.id } }, data: { headRepository: null } });
        const last = await tokenOf(setup, 1);
        expect(last).not.toBe(token);
        remote.pullNumber = 3;
        remote.failRead = 1;
        await edit(setup, 'New pull request');
        expect(await commit(setup)).toMatchObject({ status: 'SUCCEEDED', pullRequestNo: 3 });
        expect(await opens(last)).toBe(true);
        expect((await states(setup)).map((row) => row.state)).toEqual(['open', 'open']);
        expect(await tokenOf(setup, 3)).toBe(postedToken());
        remote.failRead = 0;
        await sameBranch(setup, 3);
        expect(await opens(last)).toBe(false);
        expect((await states(setup))[0]).toMatchObject({ state: 'closed', headRepository: 'acme/docs' });
      });

      it('does not retire an older preview on an unconfirmed new number and honors a close during confirmation', async () => {
        const { setup, token } = await withPreview();
        remote.pullNumber = 3;
        remote.pulls.set(1, { state: 'open' });
        remote.onceAnswered = async () => {
          remote.onceAnswered = async () => {
            expect(await opens(token)).toBe(true);
            expect(await tokenOf(setup, 1)).toBe(token);
            expect((await workflow.getGitWorkspaceStatus(setup.project.id))?.pullRequests.map((pull) => pull.number)).toEqual([1]);
            await github(setup, 'closed', randomUUID(), 3);
          };
        };
        await edit(setup, 'New branch text');
        await commit(setup);
        expect((await states(setup)).map((row) => row.state)).toEqual(['open', 'closed']);
        expect(await opens(token)).toBe(true);
        expect(await agreementsOnHead(setup)).not.toEqual([]);
      });

      it('groups a legacy open branch with ours before limiting and ordering the ten newest groups', async () => {
        const { setup, token } = await withPreview();
        const { connectionId } = await db.prisma.gitPullRequest.findFirstOrThrow({ where: { connection: { projectId: setup.project.id } } });
        await db.prisma.gitPullRequest.updateMany({ where: { connectionId }, data: { headRepository: null } });
        await db.prisma.gitPullRequest.createMany({
          data: Array.from({ length: 25 }, (_, i) => ({
            connectionId,
            number: 2 + i,
            headBranch: i === 0 ? 'nibleaf/docs' : `fork-${Math.min(i, 11)}`,
            headRepository: i === 0 ? 'ACME/docs' : 'fork/docs',
            state: i === 24 ? 'pending' : 'closed',
            createdAt: new Date(1),
            baseBranch: 'main',
            title: 'Fork',
            url: 'https://github.com/acme/docs',
          })),
        });
        expect(await tokenOf(setup, 1)).toBe(token);
        const status = await workflow.getGitWorkspaceStatus(setup.project.id);
        expect(status?.pullRequests.map((pull) => pull.number)).toEqual([1, 25, 12, 11, 10, 9, 8, 7, 6, 5]);
      });

      it('applies a pull request close received during a large sync', async () => {
        const { setup, token } = await withPreview();
        expect(await agreementsOnHead(setup)).not.toEqual([]);
        let closed: Promise<void> | undefined;
        try {
          await db.prisma.$transaction(
            async (tx) => {
              await tx.$queryRaw`SELECT id FROM git_connection WHERE "projectId" = ${setup.project.id} FOR NO KEY UPDATE`;
              closed = github(setup, 'closed');
              await waitForBlock(tx);
              await new Promise((resolve) => setTimeout(resolve, 5500));
            },
            { timeout: 25_000 },
          );
        } finally {
          await closed;
        }
        expect(await states(setup)).toMatchObject([{ state: 'closed' }]);
        expect(await ready(setup)).toBe(0);
        expect(await opens(token)).toBe(false);
        expect(await agreementsOnHead(setup)).toEqual([]);
      }, 60_000);

      it.each([
        { end: 'SUCCEEDED', status: 'IDLE' },
        { end: 'SUCCEEDED', status: 'QUEUED' },
        { end: 'FAILED', status: 'IDLE' },
        { end: 'FAILED', status: 'QUEUED' },
      ])('keeps the new commits and $status status when a sync for the earlier repository ends with $end', async ({ end, status }) => {
        const setup = await connected({ [path]: INTRO });
        await importDocs(setup);
        remote.repository?.heads.set('nibleaf/docs', 'main-0');
        const projectId = setup.project.id;
        const read = () =>
          db.prisma.gitConnection.findUniqueOrThrow({
            where: { projectId },
            select: {
              repository: true,
              remoteBaseSha: true,
              remoteHeadSha: true,
              lastSyncStatus: true,
              lastSyncError: true,
              lastSyncedAt: true,
              updatedAt: true,
            },
          });
        const operation = await workflow.queueGitOperation(projectId, 'synthetic', {
          kind: 'PULL',
          sourceRef: 'nibleaf/docs',
          pullRequestNumber: 1,
          idempotencyKey: randomUUID(),
        });
        let saved: Awaited<ReturnType<typeof read>> | undefined;
        remote.onceAnswered = async () => {
          const original = remote.repository;
          repository({});
          commitTo('main', { [path]: INTRO });
          remote.repository?.heads.set('nibleaf/docs', 'commit-1');
          commitTo('nibleaf/docs', { [path]: mdx('Intro', 'New draft') });
          await workflow.connectGitHub(projectId, 'synthetic', {
            repository: 'other/docs',
            baseBranch: 'main',
            headBranch: 'nibleaf/docs',
            contentPath: 'docs',
            token: 'replacement',
          });
          // A second GitHub read for the in-flight pull still targets the original repository.
          remote.repository = original;
          if (status === 'QUEUED') {
            const next = await workflow.queueGitOperation(projectId, 'synthetic', { kind: 'PULL', sourceRef: 'main', idempotencyKey: randomUUID() });
            await expect(workflow.processGitOperation(next.id)).rejects.toMatchObject({ name: 'GitOperationBusyError' });
          }
          saved = await read();
          if (end === 'FAILED') throw new Error('Provider unavailable');
        };
        const finish = workflow.processGitOperation(operation.id);
        if (end === 'FAILED') await expect(finish).rejects.toThrow('Git sync failed.');
        else await finish;
        const finished = await db.prisma.gitSyncOperation.findUniqueOrThrow({ where: { id: operation.id } });
        expect(finished).toMatchObject({ status: end, completedAt: expect.any(Date) });
        expect(saved).toMatchObject({ repository: 'other/docs', remoteBaseSha: 'commit-1', remoteHeadSha: 'commit-2', lastSyncStatus: status });
        expect(await read()).toEqual(saved);
        if (end === 'FAILED') expect(finished.error).toBeTruthy();
        else {
          expect(finished.remoteSha).toBe('main-0');
          const event = await db.prisma.gitAuditEvent.findFirstOrThrow({
            where: { projectId, action: 'operation.pull.succeeded', metadata: { path: ['operationId'], equals: operation.id } },
          });
          expect(event.metadata).toMatchObject({ commitSha: 'main-0' });
          expect(event.metadata).not.toHaveProperty('baseBranchSha');
          expect(event.metadata).not.toHaveProperty('headBranchSha');
        }
      });

      it('records both commits and sync status when the connection stays the same', async () => {
        const setup = await connected({ [path]: INTRO });
        await importDocs(setup);
        commitTo('main', { [path]: mdx('Intro', 'Updated') });
        remote.repository?.heads.set('nibleaf/docs', 'commit-1');
        const projectId = setup.project.id;
        await db.prisma.gitConnection.update({ where: { projectId }, data: { lastSyncedAt: null } });
        const result = await sync(setup, 1);
        expect(result).toMatchObject({ status: 'SUCCEEDED', remoteSha: 'commit-1' });
        expect(await db.prisma.gitConnection.findUniqueOrThrow({ where: { projectId } })).toMatchObject({
          remoteBaseSha: 'commit-1',
          remoteHeadSha: 'commit-1',
          lastSyncStatus: 'SUCCEEDED',
          lastSyncError: null,
          lastSyncedAt: expect.any(Date),
        });
        const event = await db.prisma.gitAuditEvent.findFirstOrThrow({
          where: { projectId, action: 'operation.pull.succeeded', metadata: { path: ['operationId'], equals: result.id } },
        });
        expect(event.metadata).toMatchObject({ baseBranchSha: 'commit-1', headBranchSha: 'commit-1' });
      });

      it.each(['docs', 'other'])('checks the content path when settings change before recording (%s)', async (contentPath) => {
        const setup = await connected({ [path]: INTRO });
        await importDocs(setup);
        remote.repository?.heads.set('nibleaf/docs', 'main-0');
        remote.onceAnswered = async () => {
          await workflow.connectGitHub(setup.project.id, 'synthetic', {
            repository: 'acme/docs',
            baseBranch: 'main',
            headBranch: 'nibleaf/docs',
            contentPath,
            token: 'replacement',
          });
        };
        expect(await sync(setup, 1)).toMatchObject({ status: 'SUCCEEDED' });
        expect(await db.prisma.gitConnection.findUnique({ where: { projectId: setup.project.id } })).toMatchObject({
          contentPath,
          settingsRevision: 2,
          lastSyncStatus: contentPath === 'docs' ? 'SUCCEEDED' : 'IDLE',
        });
        const saved = await agreementsOnHead(setup);
        if (contentPath === 'docs') expect(saved.find((row) => row.path === path)?.content).toBe(INTRO);
        else expect(saved).toEqual([]);
      });

      it('records unchanged files when the previous pull closes during a push on the same branch', async () => {
        const { setup } = await withPreview();
        const original = await agreementsOnHead(setup);
        expect(original.length).toBeGreaterThan(0);
        remote.pullNumber = 3;
        remote.onceAnswered = async () => {
          await github(setup, 'closed');
          expect(await agreementsOnHead(setup)).toEqual([]);
        };
        expect(await commit(setup)).toMatchObject({ status: 'SUCCEEDED', pullRequestNo: 3 });
        expect(await agreementsOnHead(setup)).toEqual(original);
      });

      it('keeps the last close when a record and a close race', async () => {
        const { setup, token } = await withPreview();
        await db.prisma.gitBranchAgreement.deleteMany({ where: { connection: { projectId: setup.project.id }, branch: 'nibleaf/docs' } });
        const [recorded] = await Promise.all([run(setup, { sourceRef: 'nibleaf/docs' }), github(setup, 'closed')]);
        expect(recorded.status).toBe('SUCCEEDED');
        expect(await agreementsOnHead(setup)).toEqual([]);
        expect(await opens(token)).toBe(false);
      });

      it('asks when a reused branch was recreated from base while a newer draft exists', async () => {
        const { setup } = await withPreview();
        commitTo('main', Object.fromEntries(filesOn('nibleaf/docs')));
        await edit(setup, 'First proposal');
        await commit(setup);
        remote.repository?.heads.set('nibleaf/docs', remote.repository.heads.get('main') ?? '');
        remote.pullNumber = 3;
        await edit(setup, 'New draft');
        const asked = await commit(setup);
        expect(asked.status).toBe('CONFLICT');
        expect(asked.conflicts).toContainEqual(expect.objectContaining({ path, theirsContent: INTRO }));
        expect((await pageAt(setup, 'intro')).content).toBe('New draft');
      });

      it('keeps the link of a preview stored under its bare commit', async () => {
        const { setup, token } = await withPreview();
        await db.prisma.gitPreview.update({ where: { token }, data: { sourceSha: remote.repository?.heads.get('nibleaf/docs') ?? '' } });
        await sync(setup, 1);
        expect(await tokenOf(setup, 1)).toBe(token);
        expect(await opens(token)).toBe(true);
      }, 60_000);

      describe('with two ready previews left by an earlier version', () => {
        const head = () => remote.repository?.heads.get('nibleaf/docs') ?? '';
        const withTwo = async () => {
          const { setup, token: older } = await withPreview();
          const olderSha = head();
          await edit(setup, 'Second text');
          await commit(setup);
          const newer = postedToken();
          const leave = (token: string, sourceSha: string, at: number | null, createdAt = Date.now() - DAY) =>
            db.prisma.gitPreview.update({
              where: { token },
              data: {
                sourceSha,
                status: 'READY',
                url: `/git-preview/${token}`,
                createdAt: new Date(createdAt),
                completedAt: at === null ? null : new Date(at),
              },
            });
          await leave(older, olderSha, Date.now() - 60_000);
          await leave(newer, head(), Date.now() - 30_000);
          return { setup, older, olderSha, newer, newerSha: head(), leave };
        };
        const refusal = (token: string) =>
          workflow.getReadyGitPreview(token, new Headers()).then(
            () => null,
            (error: import('@/errors').AppError) => ({ status: error.status, body: error.toJSON() }),
          );

        it('opens only the newest before any sync, and never brings the older one back', async () => {
          const { setup, older, olderSha, newer } = await withTwo();
          const unknown = await refusal('u'.repeat(32));
          expect(unknown).not.toBeNull();
          expect(await refusal(older)).toEqual(unknown);
          expect(await opens(newer)).toBe(true);
          expect(await tokenOf(setup, 1)).toBe(newer);

          remote.repository?.heads.set('nibleaf/docs', olderSha);
          await sync(setup, 1);
          const made = await tokenOf(setup, 1);
          expect([older, newer]).not.toContain(made);
          expect(await opens(made)).toBe(true);
          expect(await refusal(older)).toEqual(unknown);
          expect(await opens(newer)).toBe(false);
        }, 60_000);

        it('opens one of two made at the same time, the one Settings lists', async () => {
          const { setup, older, olderSha, newer, newerSha, leave } = await withTwo();
          const at = Date.now() - 60_000;
          await leave(older, olderSha, at, at);
          await leave(newer, newerSha, at, at);
          const results = await Promise.all([older, newer].map(opens));
          const open = [older, newer].filter((_token, index) => results[index]);
          expect(open).toEqual([await tokenOf(setup, 1)]);
        }, 60_000);

        it('counts from when a preview was created if it has no completion time', async () => {
          const { older, olderSha, newer, leave } = await withTwo();
          await leave(older, olderSha, null, Date.now() - 1000);
          expect(await opens(older)).toBe(true);
          expect(await opens(newer)).toBe(false);
        }, 60_000);
      });

      it('does not open while its pull request is closed, and stays ended when that reopens', async () => {
        const { setup, token } = await withPreview();
        // As an earlier version left it: closed, with the preview still marked ready.
        await db.prisma.gitPullRequest.updateMany({ where: { connection: { projectId: setup.project.id } }, data: { state: 'closed' } });
        expect(await opens(token)).toBe(false);
        expect(await listed(setup)).toMatchObject({ status: 'EXPIRED', url: null });
        await github(setup, 'reopened');
        expect(await opens(token)).toBe(false);
        expect(await opens(await tokenOf(setup, 1))).toBe(true);
      }, 60_000);

      it('is listed in Settings without its token field or stored content', async () => {
        const { setup, token } = await withPreview();
        expect(Object.keys((await listed(setup)) ?? {}).sort()).toEqual(['completedAt', 'createdAt', 'error', 'id', 'status', 'url']);
        await github(setup, 'closed');
        expect(JSON.stringify(await workflow.getGitWorkspaceStatus(setup.project.id))).not.toContain(token);
      }, 60_000);

      it('is not ended by a close GitHub delivers again after the pull request reopened', async () => {
        const { setup } = await withPreview();
        const deliveryId = randomUUID();
        await github(setup, 'closed', deliveryId);
        await github(setup, 'reopened');
        const token = await tokenOf(setup, 1);
        await github(setup, 'closed', deliveryId);
        expect(await opens(token)).toBe(true);

        // A delivery that was recorded but never carried out is carried out when it comes again.
        await db.prisma.gitWebhookDelivery.updateMany({ where: { providerDeliveryId: deliveryId }, data: { status: 'ACCEPTED', processedAt: null } });
        await github(setup, 'closed', deliveryId);
        expect(await opens(token)).toBe(false);
      }, 60_000);
    });

    it('proposes no deletion when the first commit comes before the import', async () => {
      const setup = await connected();
      await commit(setup);

      expect(pullRequest()).toEqual({ added: [], changed: [], deleted: [] });
      expect(await pagesOf(setup)).toEqual(['guides/setup', 'intro']);
    }, 60_000);

    it('proposes only the edited page after an edit, and only the deleted page after a deletion', async () => {
      const files = { 'README.md': '# Acme\n', 'docs/intro.mdx': INTRO, 'docs/usage.mdx': '---\ntitle: "Usage"\n---\n\nUse it.' };
      const setup = await connected(files);
      await importDocs(setup);
      await pages.updatePage(setup.project.id, (await pageAt(setup, 'intro')).id, { content: 'Hello again' });
      await commit(setup);
      expect(pullRequest()).toEqual({ added: [], changed: ['docs/intro.mdx'], deleted: [] });

      const second = await connected(files);
      await importDocs(second);
      await trash.deletePage(second.project.id, (await pageAt(second, 'usage')).id);
      // A sync between the deletion and the commit does not bring the page back.
      await importDocs(second);
      expect(await pagesOf(second)).toEqual(['intro']);
      await commit(second);
      expect(pullRequest()).toEqual({ added: [], changed: [], deleted: ['docs/usage.mdx'] });
    }, 60_000);

    it('neither brings back nor doubles pages when it syncs again before the pull request is merged', async () => {
      const setup = await connected({ ...DOCS, 'docs/usage.mdx': '---\ntitle: "Usage"\n---\n\nUse it.' });
      await importDocs(setup);
      await trash.deletePage(setup.project.id, (await pageAt(setup, 'usage')).id);
      await commit(setup);
      const proposed = pullRequest();
      expect(proposed.deleted).toEqual(['docs/usage.mdx']);

      commitTo('main', { 'docs/new.mdx': '---\ntitle: "New"\n---\n\nAdded in Git' });
      await run(setup, { sourceRef: 'nibleaf/docs' });
      expect((await importDocs(setup)).changedFiles).toMatchObject([{ path: 'docs/new.mdx', status: 'added' }]);
      expect(await pagesOf(setup)).toEqual(['guides/setup', 'intro', 'new']);

      // The Nibleaf branch never had new.mdx: that is not a deletion made in Git.
      await commit(setup);
      expect(await pagesOf(setup)).toEqual(['guides/setup', 'intro', 'new']);
      expect(pullRequest()).toEqual(proposed);
    }, 60_000);

    it('asks about a page at the address of a file, and keeps the text it replaces in the history', async () => {
      const setup = await fixture();
      const starter = await setup.createPage({ title: 'Intro', slug: 'intro', content: 'Sample text' });
      repository(DOCS);
      await connect(setup);

      const operation = await importDocs(setup);
      expect(operation).toMatchObject({ status: 'CONFLICT', conflicts: [{ path: 'docs/intro.mdx', baseContent: null, theirsContent: INTRO }] });
      expect((await pageAt(setup, 'intro')).content).toBe('Sample text');

      await workflow.resolveGitConflict(setup.project.id, operation.conflicts[0]?.id ?? '', 'synthetic', 'THEIRS');
      await workflow.processGitOperation(operation.id);
      expect(await pageAt(setup, 'intro')).toMatchObject({ id: starter.id, content: '\nHello' });
      expect(await db.prisma.pageRevision.findMany({ where: { pageId: starter.id } })).toMatchObject([{ content: 'Sample text' }]);
    }, 60_000);

    it('skips a file that is too large for a page, says so, and leaves it in the repository', async () => {
      const setup = await connected({ ...DOCS, 'docs/large.mdx': 'x'.repeat(2_000_001) });
      const operation = await importDocs(setup);
      expect(operation.status).toBe('SUCCEEDED');
      expect(operation.changedFiles).toContainEqual(expect.objectContaining({ path: 'docs/large.mdx', status: 'skipped', reason: 'too-large' }));
      expect(await pagesOf(setup)).toEqual(['guides/setup', 'intro']);

      await commit(setup);
      expect(pullRequest().deleted).toEqual([]);
    }, 60_000);

    describe('a page whose new file cannot be written', () => {
      const GUIDE = '# Guide\n\nRead me.\n';
      const resolve = async (setup: Fixture, operation: Awaited<ReturnType<typeof commit>>, path: string, choice: 'OURS' | 'THEIRS') => {
        const conflict = operation.conflicts.find((item) => item.path === path);
        await workflow.resolveGitConflict(setup.project.id, conflict?.id ?? '', 'synthetic', choice);
        const queued = (await workflow.getGitWorkspaceStatus(setup.project.id))?.operations.find((item) => item.id === operation.id);
        expect(queued).toMatchObject({ status: 'QUEUED', error: null });
        await workflow.processGitOperation(operation.id);
        return db.prisma.gitSyncOperation.findUniqueOrThrow({ where: { id: operation.id }, include: { conflicts: true } });
      };

      it.each(['OURS', 'THEIRS'] as const)(
        'keeps guide.md when an unrelated updated.md is too large to read, and asks (%s)',
        async (choice) => {
          const setup = await connected({ 'docs/guide.md': GUIDE, 'docs/updated.md': 'x'.repeat(2_000_001) });
          expect((await importDocs(setup)).status).toBe('SUCCEEDED');
          expect(await pagesOf(setup)).toEqual(['guide']);

          await db.prisma.page.update({ where: { id: (await pageAt(setup, 'guide')).id }, data: { slug: 'updated', path: 'updated' } });
          const asked = await commit(setup);
          expect(asked).toMatchObject({ status: 'CONFLICT', conflicts: [{ path: 'docs/guide.md', theirsContent: GUIDE }] });
          expect(asked.error).toMatch(/conflict.*docs\/guide\.md.*docs\/updated\.md/is);
          const status = await workflow.getGitWorkspaceStatus(setup.project.id);
          expect(status?.lastSyncError).toMatch(/docs\/guide\.md cannot be renamed to docs\/updated\.md.*over 2 MB/);
          expect(status?.operations.find((op) => op.id === asked.id)?.error).toBe(status?.lastSyncError);
          expect(remote.repository?.heads.has('nibleaf/docs')).toBe(false);

          // Either answer keeps the file: "Use Nibleaf" writes the page's text into it.
          expect(await resolve(setup, asked, 'docs/guide.md', choice)).toMatchObject({ status: 'SUCCEEDED', error: null });
          expect(filesOn('nibleaf/docs').get('docs/guide.md')).toBe(choice === 'THEIRS' ? GUIDE : asked.conflicts[0]?.oursContent);
          expect(filesOn('nibleaf/docs').get('docs/guide.md')).toContain('Read me.');
          expect(pullRequest()).toMatchObject({ added: [], deleted: [] });
          expect(await pagesOf(setup)).toEqual(['updated']);

          // The move is still pending.
          expect(filesOn('nibleaf/docs').has('docs/guide.md')).toBe(true);

          // Once the large file has another name, the page's file is renamed as usual.
          commitTo('nibleaf/docs', { 'docs/updated.md': null, 'docs/large.mdx': 'x'.repeat(2_000_001) });
          expect((await commit(setup)).status).toBe('SUCCEEDED');
          expect(filesOn('nibleaf/docs').has('docs/guide.md')).toBe(false);
          expect(filesOn('nibleaf/docs').get('docs/updated.md')).toContain('Read me.');
        },
        60_000,
      );

      it('keeps the file of a page that moved to a language this connection does not write', async () => {
        const setup = await connected({ 'docs/guide.md': GUIDE });
        const french = await db.prisma.language.create({ data: { projectId: setup.project.id, code: 'fr', label: 'French' } });
        await importDocs(setup);
        const page = await pageAt(setup, 'guide');
        await db.prisma.page.update({ where: { id: page.id }, data: { hidden: true } });
        await pages.reorderPages(setup.project.id, { items: [{ id: page.id, parentId: null, position: 0, languageId: french.id }] });

        const asked = await commit(setup);
        expect(asked).toMatchObject({ status: 'CONFLICT', conflicts: [{ path: 'docs/guide.md', oursContent: null, theirsContent: GUIDE }] });
        expect(asked.error).toMatch(/conflict.*docs\/guide\.md.*docs\/fr\/guide\.mdx/is);
        expect(remote.repository?.heads.has('nibleaf/docs')).toBe(false);

        // Git's file becomes a page of this language again, and the moved page stays as it is.
        expect((await resolve(setup, asked, 'docs/guide.md', 'THEIRS')).status).toBe('SUCCEEDED');
        expect(pullRequest()).toEqual({ added: [], changed: [], deleted: [] });
        expect(await db.prisma.page.findUniqueOrThrow({ where: { id: page.id } })).toMatchObject({ languageId: french.id, content: page.content });
        expect(await db.prisma.page.count({ where: { projectId: setup.project.id, languageId: setup.language.id, hidden: true } })).toBe(1);
      }, 60_000);

      const review = async (setup: Fixture, operationId: string) => {
        const status = await workflow.getGitWorkspaceStatus(setup.project.id);
        const result = status?.operations.find((operation) => operation.id === operationId);
        if (!result?.conflictBatch) throw new Error('Expected a conflict review');
        return { ...result, conflictBatch: result.conflictBatch };
      };

      it('keeps an occupied replacement out of a batch when a concurrent save reopens it (#1349)', async () => {
        const setup = await connected({ 'docs/guide.md': GUIDE });
        const { actor } = await writer(setup.project);
        await importDocs(setup);
        const { id, projectId } = await pageAt(setup, 'guide');
        await db.prisma.page.update({ where: { id }, data: { slug: 'updated', path: 'updated' } });
        commitTo('main', { 'docs/updated.md': '---\ntitle: "Other"\n---\n\nSomething else' });
        const asked = await commit(setup);
        const before = await review(setup, asked.id);
        expect(before.conflictBatch.eligibleIds).toEqual([]);
        const conflictId = before.conflicts[0]?.id ?? '';
        const submit = (revision: string) =>
          workflow.resolveGitConflicts(projectId, actor.id, { operationId: asked.id, conflictIds: [conflictId], resolution: 'OURS', revision });

        // Another tab answers singly. Apply tries to write Git's version over
        // a newer dashboard save, which reopens the same row.
        const applyChanges = apply.applyGitContentChanges;
        const save = vi.spyOn(apply, 'applyGitContentChanges').mockImplementationOnce(async (tx, context, changes) => {
          await db.prisma.page.update({ where: { id }, data: { content: 'Saved during apply' } });
          return applyChanges(tx, context, changes);
        });
        try {
          await resolve(setup, asked, 'docs/updated.md', 'THEIRS');
          expect(save).toHaveBeenCalledOnce();
        } finally {
          save.mockRestore();
        }
        const reopened = await review(setup, asked.id);
        expect(reopened.conflicts).toMatchObject([{ id: conflictId, status: 'OPEN', oursContent: expect.stringContaining('Saved during apply') }]);
        expect(reopened.conflictBatch.eligibleIds).toEqual([]);
        expect(reopened.error).toMatch(/guide\.md becomes docs\/updated\.md/);
        await expect(submit(reopened.conflictBatch.revision)).rejects.toMatchObject({ status: 409 });
        expect((await review(setup, asked.id)).conflicts[0]?.status).toBe('OPEN');
      });

      it.each(['hidden', 'noindex'])('excludes occupied replacements on a %s page during pull (#1349)', async (restriction) => {
        const setup = await connected({ 'docs/guide.md': GUIDE });
        await importDocs(setup);
        const { id } = await pageAt(setup, 'guide');
        await db.prisma.page.update({
          where: { id },
          data: { slug: 'updated', path: 'updated', ...(restriction === 'hidden' ? { hidden: true } : { config: { seo: { noindex: true } } }) },
        });
        commitTo('main', { 'docs/updated.md': '---\ntitle: "Other"\n---\n\nSomething else' });
        const asked = await importDocs(setup);
        expect(asked.conflicts).toContainEqual(expect.objectContaining({ path: 'docs/updated.md', status: 'OPEN' }));
        const status = await review(setup, asked.id);
        expect(status.conflictBatch.eligibleIds).toEqual([]);
        expect(status.error).toContain('docs/guide.md and docs/updated.md refer to the same page');
      });

      const overlap = async () => {
        const setup = await connected({ 'docs/intro.mdx': INTRO });
        await importDocs(setup);
        const { id, projectId } = await pageAt(setup, 'intro');
        await db.prisma.page.update({ where: { id }, data: { content: 'Dashboard' } });
        commitTo('main', { 'docs/intro.mdx': `${INTRO} Git` });
        const asked = await importDocs(setup);
        const { conflictBatch } = await review(setup, asked.id);
        expect(conflictBatch.eligibleIds).toHaveLength(1);
        return { setup, id, projectId, asked, conflictBatch };
      };

      it('refuses a pending batch when a worker claims and reopens a changed file before the answer lock (#1349)', async () => {
        const { setup, id, projectId, asked, conflictBatch } = await overlap();
        const { actor } = await writer(setup.project);
        // Pause the answer before its first lock. A different tab answers
        // individually and the real worker claims the operation in the gap.
        const pause = beforeAnswer(async () => {
          await workflow.resolveGitConflict(projectId, conflictBatch.eligibleIds[0] ?? '', actor.id, 'THEIRS');
          await db.prisma.page.update({ where: { id }, data: { content: 'New save' } });
          await workflow.processGitOperation(asked.id);
        });
        try {
          await expect(
            workflow.resolveGitConflicts(projectId, actor.id, {
              operationId: asked.id,
              revision: conflictBatch.revision,
              conflictIds: conflictBatch.eligibleIds,
              resolution: 'OURS',
            }),
          ).rejects.toMatchObject({ status: 409 });
        } finally {
          pause.mockRestore();
        }
        const after = await review(setup, asked.id);
        expect(after.conflicts).toMatchObject([
          { id: conflictBatch.eligibleIds[0], status: 'OPEN', oursContent: expect.stringContaining('New save') },
        ]);
        expect(after.conflictBatch.revision).not.toBe(conflictBatch.revision);
        expect(await db.prisma.gitAuditEvent.count({ where: { projectId, action: 'conflict.resolved' } })).toBe(1);
      });

      it('allows the last individual answer after a claimed operation fails at the provider (#1349)', async () => {
        const { projectId, asked, conflictBatch } = await overlap();
        remote.timeoutRef = remote.repository?.heads.get('main') ?? '';
        await expect(workflow.processGitOperation(asked.id)).rejects.toThrow();
        const read = () => db.prisma.gitSyncOperation.findUniqueOrThrow({ where: { id: asked.id } });
        expect((await read()).status).toBe('FAILED');
        await workflow.resolveGitConflict(projectId, conflictBatch.eligibleIds[0] ?? '', 'synthetic', 'THEIRS');
        expect(await read()).toMatchObject({ status: 'QUEUED', error: null });
      });

      it.each([false, true])(
        "keeps guide.md when the person keeps Git's unrelated updated.md (hidden %s)",
        async (hidden) => {
          const setup = await connected({ 'docs/guide.md': GUIDE });
          await importDocs(setup);
          await db.prisma.page.update({ where: { id: (await pageAt(setup, 'guide')).id }, data: { hidden, slug: 'updated', path: 'updated' } });
          const other = '---\ntitle: "Other"\n---\n\nSomething else';
          commitTo('main', { 'docs/updated.md': other });

          const asked = await commit(setup);
          expect(asked).toMatchObject({ status: 'CONFLICT', conflicts: [{ path: 'docs/updated.md', theirsContent: other }] });
          const resolved = await resolve(setup, asked, 'docs/updated.md', 'THEIRS');
          expect(resolved.status).toBe('SUCCEEDED');
          if (hidden) expect(resolved.changedFiles).toContainEqual(expect.objectContaining({ path: 'docs/guide.md', hidden: true }));
          expect(pullRequest()).toEqual({ added: [], changed: hidden ? ['docs/updated.md'] : [], deleted: [] });
          expect(asked.error).toMatch(/conflict.*docs\/guide\.md.*docs\/updated\.md/is);

          expect((await pageAt(setup, 'updated')).hidden).toBe(hidden);
          expect((await pageAt(setup, 'guide')).hidden).toBe(hidden);
          // Each file now has its own page and keeps its name.
          expect(await pagesOf(setup)).toEqual(['guide', 'updated']);
          await commit(setup);
          expect(pullRequest()).toEqual({ added: [], changed: hidden ? ['docs/guide.md', 'docs/updated.md'] : [], deleted: [] });
          expect(filesOn('nibleaf/docs').get('docs/guide.md')).toContain('Read me.');
        },
        60_000,
      );
    });

    it('refuses a folder named like another language with its reason, and proposes no deletion', async () => {
      const setup = await fixture();
      await db.prisma.language.create({ data: { projectId: setup.project.id, code: 'fr', label: 'French' } });
      repository({ ...DOCS, 'docs/fr/intro.mdx': '---\ntitle: "Accueil"\n---\n\nBonjour' });
      await connect(setup);

      await expect(importDocs(setup)).rejects.toThrow(/nothing was changed in Nibleaf.*docs\/fr\/intro\.mdx is outside the main\/en content folder/);
      expect((await workflow.getGitWorkspaceStatus(setup.project.id))?.lastSyncError).toMatch(
        /docs\/fr\/intro\.mdx is outside the main\/en.*Move or remove/,
      );
      expect(await pagesOf(setup)).toEqual([]);
      await commit(setup);
      expect(pullRequest()).toEqual({ added: [], changed: [], deleted: [] });
    }, 60_000);

    it('does not double pages when the repository is disconnected and connected again, or its branch changes', async () => {
      const setup = await connected();
      await importDocs(setup);
      await workflow.disconnectGitHub(setup.project.id, 'synthetic');
      await connect(setup);
      expect(await importDocs(setup)).toMatchObject({ status: 'SUCCEEDED', changedFiles: [] });
      expect(await pagesOf(setup)).toEqual(['guides/setup', 'intro']);

      // Unsent edits survive a new Nibleaf branch: the files they started from are the same there.
      await pages.updatePage(setup.project.id, (await pageAt(setup, 'intro')).id, { content: 'Hello again' });
      await pages.updatePage(setup.project.id, (await pageAt(setup, 'guides/setup')).id, { content: 'Install it now.' });
      await connect(setup, 'nibleaf/other');
      expect(await importDocs(setup)).toMatchObject({ status: 'SUCCEEDED', changedFiles: [] });
      expect(await pagesOf(setup)).toEqual(['guides/setup', 'intro']);
      expect((await pageAt(setup, 'intro')).content).toBe('Hello again');
    }, 60_000);

    const answer = async (setup: Fixture, asked: Awaited<ReturnType<typeof importDocs>>, choice: 'OURS' | 'THEIRS') => {
      await workflow.resolveGitConflict(setup.project.id, asked.conflicts[0]?.id ?? '', 'synthetic', choice);
      await workflow.processGitOperation(asked.id);
      const finished = await db.prisma.gitSyncOperation.findUniqueOrThrow({ where: { id: asked.id } });
      expect(finished.status).toBe('SUCCEEDED');
      return finished;
    };

    it('imports a changed base file on the first sync when there was no PR branch at connect', async () => {
      const setup = await fixture();
      await setup.createPage({ title: 'Intro', slug: 'intro', content: 'Hello' });
      repository({ [path]: INTRO });
      await connect(setup);
      commitTo('main', { [path]: mdx('Intro', 'From Git') });
      expect(await importDocs(setup)).toMatchObject({ status: 'SUCCEEDED', conflicts: [] });
      expect((await pageAt(setup, 'intro')).content).toBe('\nFrom Git');
    });

    it('asks before importing what changed on the base branch while disconnected', async () => {
      const setup = await connected();
      await importDocs(setup);
      await commit(setup);
      await workflow.disconnectGitHub(setup.project.id, 'synthetic');
      commitTo('main', Object.fromEntries(filesOn('nibleaf/docs')));
      commitTo('main', { 'docs/intro.mdx': '---\ntitle: "Intro"\n---\n\nFrom Git' });

      await connect(setup);
      const asked = await importDocs(setup);
      expect(asked).toMatchObject({ status: 'CONFLICT', conflicts: [{ path, status: 'OPEN' }] });
      expect((await pageAt(setup, 'intro')).content).toBe('\nHello');
      expect((await answer(setup, asked, 'THEIRS')).changedFiles).toMatchObject([{ path, status: 'modified' }]);
      expect((await pageAt(setup, 'intro')).content).toBe('\nFrom Git');
      expect(await pagesOf(setup)).toEqual(['guides/setup', 'intro']);
    }, 60_000);

    /** The rows a connection saved before the fix: every file, as if both sides had agreed on it. */
    const recordAsBefore = async (setup: Fixture) => {
      const connection = await db.prisma.gitConnection.findUniqueOrThrow({ where: { projectId: setup.project.id } });
      const known = await db.prisma.page.findMany({ where: { projectId: setup.project.id, kind: 'PAGE' }, select: { id: true, path: true } });
      const pageIds = new Map(known.map((page) => [page.path, page.id]));
      await db.prisma.gitFileState.deleteMany({ where: { connectionId: connection.id } });
      await db.prisma.gitFileState.createMany({
        data: [...filesOn('main')]
          .filter(([path]) => /\.mdx?$/.test(path) && path.startsWith('docs/'))
          .map(([path, content]) => ({
            connectionId: connection.id,
            path,
            pageId: pageIds.get(path.replace(/^docs\/|\.mdx?$/g, '')),
            ownership: 'SHARED',
            branchId: setup.branch.id,
            languageId: setup.language.id,
            baseContent: content,
            baseBlobSha: blobSha(content),
            remoteBlobSha: blobSha(content),
          })),
      });
      return connection;
    };

    it('repairs an old visible import once, then respects an intentional dashboard unhide', async () => {
      const source = hiddenIntro.replace('hidden: true', 'draft: true # pending');
      const setup = await connected({ [path]: source });
      const page = await setup.createPage({ title: 'Intro', slug: 'intro', content: 'Hello' });
      await recordAsBefore(setup);
      expect(await importDocs(setup)).toMatchObject({ status: 'SUCCEEDED', changedFiles: [{ path, hidden: true }] });
      expect(await pageAt(setup, 'intro')).toMatchObject({ id: page.id, hidden: true });
      expect((await commit(setup)).status).toBe('SUCCEEDED');
      expect(filesOn('nibleaf/docs').get(path)).toBe(source);
      await db.prisma.page.update({ where: { id: page.id }, data: { hidden: false } });
      expect((await commit(setup)).status).toBe('SUCCEEDED');
      expect(filesOn('nibleaf/docs').get(path)).toBe(INTRO);
    });

    it('accepts visibility edits in Markdown before the first push', async () => {
      const file = 'docs/intro.md';
      const setup = await connected({ [file]: INTRO });
      await importDocs(setup);
      for (const hidden of [true, false]) {
        commitTo('main', { [file]: hidden ? hiddenIntro : INTRO });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect((await pageAt(setup, 'intro')).hidden).toBe(true);
      }
    });

    it('repairs a connection saved before the fix on its next sync', async () => {
      const setup = await connected();
      await recordAsBefore(setup);
      await importDocs(setup);
      expect(await pagesOf(setup)).toEqual(['guides/setup', 'intro']);

      // From here a deletion is a person's.
      await trash.deletePage(setup.project.id, (await pageAt(setup, 'intro')).id);
      await importDocs(setup);
      expect(await pagesOf(setup)).toEqual(['guides/setup']);
    }, 60_000);

    it('puts the files back in an open pull request that proposes to delete them', async () => {
      // What the first commit of such a connection left: the generated files on the Nibleaf branch and in the
      // recorded agreement, and the docs in neither.
      const setup = await connected({ 'README.md': '# Acme\n' });
      await commit(setup);
      commitTo('main', DOCS);
      // It had no note of which commit was read.
      await db.prisma.gitAuditEvent.deleteMany({ where: { projectId: setup.project.id } });
      await db.prisma.gitConnection.update({
        where: { projectId: setup.project.id },
        data: { remoteBaseSha: remote.repository?.heads.get('main') },
      });
      expect(pullRequest().deleted).toEqual(expect.arrayContaining(['docs/guides/setup.md', 'docs/intro.mdx']));

      expect(await importDocs(setup)).toMatchObject({ status: 'SUCCEEDED' });
      await commit(setup);

      expect(await pagesOf(setup)).toEqual(['guides/setup', 'intro']);
      expect(pullRequest().deleted.filter((path) => /\.mdx?$/.test(path) && path.startsWith('docs/'))).toEqual([]);
      expect(filesOn('nibleaf/docs').get('docs/intro.mdx')).toBe(INTRO);
    }, 60_000);

    it('keeps an edit that waits in the pull request, and syncs both sides once it is merged', async () => {
      const setup = await connected({ 'docs/intro.mdx': INTRO });
      await importDocs(setup);
      const { id } = await pageAt(setup, 'intro');
      await pages.updatePage(setup.project.id, id, { content: 'Second' });
      await commit(setup);
      // main still has the first text: nothing changed there.
      expect(await importDocs(setup)).toMatchObject({ status: 'SUCCEEDED', changedFiles: [] });
      expect((await pageAt(setup, 'intro')).content).toBe('Second');

      // Merged while the writer goes on.
      commitTo('main', Object.fromEntries(filesOn('nibleaf/docs')));
      await pages.updatePage(setup.project.id, id, { content: 'Third' });
      expect(await importDocs(setup)).toMatchObject({ status: 'SUCCEEDED', changedFiles: [] });
      expect((await pageAt(setup, 'intro')).content).toBe('Third');
      await commit(setup);
      expect(pullRequest().changed).toContain('docs/intro.mdx');

      // The third edit is still waiting in the PR when main changes independently.
      commitTo('main', { 'docs/intro.mdx': '---\ntitle: "Intro"\n---\n\nFrom Git' });
      expect(await importDocs(setup)).toMatchObject({ status: 'CONFLICT', conflicts: [{ path, status: 'OPEN' }] });
      expect((await pageAt(setup, 'intro')).content).toBe('Third');
      expect(await db.prisma.pageRevision.count({ where: { pageId: id, content: 'Third' } })).toBe(0);
    }, 60_000);

    const mdx = (title: string, body: string) => `---\ntitle: "${title}"\n---\n\n${body}`;

    it('keeps the same History and file records as individual writes after resolving a mixed pull', async () => {
      const batches = await import('./apply-batches');
      const { saveOverwrittenPage } = await import('../import-overwrite');
      const setup = await connected({
        [path]: INTRO,
        'docs/count.mdx': mdx('Count', 'Before'),
        'docs/bytes.mdx': mdx('Bytes', 'Before'),
        'docs/same.mdx': mdx('Same', 'Saved'),
        'docs/old.mdx': mdx('Old', 'Move me'),
        'docs/remove.mdx': mdx('Remove', 'Delete me'),
      });
      const projectId = setup.project.id;
      const { connectionId } = await importDocs(setup);
      const { actor } = await writer(setup.project);
      const intro = await pageAt(setup, 'intro');
      const count = await pageAt(setup, 'count');
      const bytes = await pageAt(setup, 'bytes');
      const same = await pageAt(setup, 'same');
      const old = await pageAt(setup, 'old');
      const removed = await pageAt(setup, 'remove');
      await db.prisma.page.update({ where: { id: intro.id }, data: { content: 'Local edit', config: { sidebarTitle: 'Start' } } });
      const now = new Date();
      // Ties straddle the 50 protected entries, the 200-row cap and the latest-snapshot comparison.
      const seed = (pageId: string, length: number, days: number) =>
        Array.from({ length }, (_, i) => ({
          id: `${pageId}-${String(i).padStart(3, '0')}`,
          projectId,
          pageId,
          createdAt: new Date(now.getTime() - days * 86_400_000),
          title: 'Earlier',
          content: String(i),
          contentBytes: 80,
          reason: 'autosave',
        }));
      const duplicate = seed(same.id, 2, 1);
      await db.prisma.pageRevision.createMany({
        data: [
          ...seed(intro.id, 52, 40),
          ...seed(count.id, 200, 1),
          // The retention query uses recorded sizes. Fill the byte budget without allocating 10 MiB of test strings.
          ...seed(bytes.id, 20, 1).map((row) => ({ ...row, contentBytes: 512 * 1024 })),
          ...duplicate.map((row, i) => (i === 1 ? { ...row, title: same.title, content: same.content } : row)),
        ],
      });
      commitTo('main', {
        [path]: mdx('Intro', 'From Git'),
        'docs/count.mdx': mdx('Count', 'After'),
        'docs/bytes.mdx': mdx('Bytes', 'After'),
        'docs/same.mdx': mdx('Same', 'Edited'),
        'docs/old.mdx': null,
        'docs/moved.mdx': mdx('Old', 'Move me'),
        'docs/remove.mdx': null,
        'docs/new.mdx': mdx('New', 'Created'),
      });
      const operation = await workflow.queueGitOperation(projectId, actor.id, { kind: 'PULL', sourceRef: 'main', idempotencyKey: randomUUID() });
      await workflow.processGitOperation(operation.id);
      const where = { operationId: operation.id };
      const conflicts = await db.prisma.gitConflict.findMany({ where });
      expect(conflicts).toMatchObject([{ path, status: 'OPEN' }]);
      expect(await db.prisma.pageRevision.count({ where: { projectId } })).toBe(274);
      await workflow.resolveGitConflict(projectId, conflicts[0]?.id ?? '', actor.id, 'THEIRS');

      const read = async (tx: Prisma.TransactionClient) => {
        const pages = await tx.page.findMany({ where: { projectId }, orderBy: { path: 'asc' } });
        const created = pages.find((page) => page.path === 'new')?.id;
        const files = await tx.gitFileState.findMany({ where: { connectionId }, orderBy: { path: 'asc' } });
        const revisions = await tx.pageRevision.findMany({
          where: { projectId },
          orderBy: [{ pageId: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }],
        });
        // The two runs allocate different IDs for new rows. Retain every seeded revision ID and the order per page.
        return {
          pages: pages.map(({ updatedAt, id, ...row }) => ({ ...row, id: id === created ? 'new' : id })),
          files: files.map(({ id, updatedAt, pageId, ...row }) => ({ ...row, pageId: pageId === created ? 'new' : pageId })),
          history: revisions.map(({ id, ...row }) => ({ ...row, id: id.startsWith(row.pageId) ? id : 'new' })),
          trash: await tx.pageTrash.findMany({ where: { projectId }, select: { rootPageId: true, deletedById: true, payload: true } }),
          conflicts: await tx.gitConflict.findMany({ where }),
          agreements: await tx.gitBranchAgreement.findMany({ where: { connectionId }, orderBy: [{ branch: 'asc' }, { path: 'asc' }] }),
        };
      };
      // Run the same apply twice from the same locked rows, first with the original per-page writes.
      let previous: Awaited<ReturnType<typeof read>> | undefined;
      const transaction = db.prisma.$transaction.bind(db.prisma);
      const replay = vi
        .spyOn(db.prisma, '$transaction')
        .mockImplementationOnce(transaction)
        .mockImplementationOnce(transaction)
        .mockImplementationOnce((work, options) =>
          transaction(async (tx) => {
            if (typeof work !== 'function') throw new Error('Expected apply transaction');
            await tx.$executeRaw`SAVEPOINT before_apply`;
            const history = vi.spyOn(batches, 'saveGitHistory').mockImplementation(async (db, state, changes) => {
              for (const { page, next } of changes) await saveOverwrittenPage(db, state, page, next);
            });
            const files = vi.spyOn(batches, 'updateFileStates').mockImplementation(async (db, connectionId, changes) => {
              for (const { path, ...data } of changes) await db.gitFileState.update({ where: { connectionId_path: { connectionId, path } }, data });
            });
            try {
              await work(tx);
              previous = await read(tx);
            } finally {
              history.mockRestore();
              files.mockRestore();
            }
            await tx.$executeRaw`ROLLBACK TO SAVEPOINT before_apply`;
            return work(tx);
          }, options),
        );
      vi.useFakeTimers({ toFake: ['Date'], now });
      try {
        await workflow.processGitOperation(operation.id);
      } finally {
        vi.useRealTimers();
        replay.mockRestore();
      }
      const actual = await read(db.prisma);
      expect(actual).toEqual(previous);
      expect(actual.pages).toContainEqual(expect.objectContaining({ id: old.id, path: 'moved' }));
      expect(actual.pages).toContainEqual(expect.objectContaining({ id: 'new', path: 'new' }));
      expect(actual.trash).toMatchObject([{ rootPageId: removed.id }]);
      expect(actual.conflicts).toMatchObject([{ status: 'RESOLVED' }]);
      const retained = (id: string) => actual.history.filter((entry) => entry.pageId === id);
      expect(retained(intro.id)).toHaveLength(50);
      expect(retained(intro.id)[0]).toMatchObject({ userId: actor.id, createdAt: now, content: 'Local edit', config: { sidebarTitle: 'Start' } });
      expect(retained(intro.id).at(-1)?.id).toBe(`${intro.id}-003`);
      expect(retained(count.id)).toHaveLength(200);
      expect(retained(count.id).at(-1)?.id).toBe(`${count.id}-001`);
      expect(retained(bytes.id)).toHaveLength(20);
      expect(retained(bytes.id).at(-1)?.id).toBe(`${bytes.id}-001`);
      expect(retained(same.id)).toHaveLength(2);
    }, 60_000);

    it('rolls back the pages, History and every file update if a file record is missing', async () => {
      const batches = await import('./apply-batches');
      const setup = await connected({ [path]: INTRO, 'docs/other.mdx': mdx('Other', 'Before') });
      const { connectionId } = await importDocs(setup);
      const projectId = setup.project.id;
      const read = async () => ({
        pages: await db.prisma.page.findMany({ where: { projectId }, orderBy: { id: 'asc' } }),
        history: await db.prisma.pageRevision.findMany({ where: { projectId } }),
        files: await db.prisma.gitFileState.findMany({ where: { connectionId }, orderBy: { path: 'asc' } }),
      });
      const before = await read();
      commitTo('main', { [path]: mdx('Intro', 'Revised'), 'docs/other.mdx': mdx('Other', 'After') });
      const update = batches.updateFileStates;
      const missing = vi.spyOn(batches, 'updateFileStates').mockImplementationOnce(async (tx, id, rows) => {
        await tx.gitFileState.delete({ where: { connectionId_path: { connectionId, path } } });
        await update(tx, id, rows);
      });
      try {
        await expect(importDocs(setup)).rejects.toThrow('Git sync failed.');
        expect(missing.mock.calls[0]?.[2]).toHaveLength(2);
      } finally {
        missing.mockRestore();
      }
      expect(await read()).toEqual(before);
    });

    describe('upstream file moves', () => {
      const tree = async () => {
        const setup = await fixture();
        const parent = await setup.createPage({ title: 'Guide', slug: 'guide', content: 'Guide' });
        const child = await setup.createPage({ title: 'Setup', slug: 'setup', parentId: parent.id, path: 'guide/setup' });
        repository({ 'docs/guide.mdx': mdx('Guide', 'Guide'), 'docs/guide/setup.mdx': mdx('Setup', 'Setup') });
        await connect(setup);
        await importDocs(setup);
        return { setup, parent, child };
      };

      it('moves the generated file even when its old Markdown file still links to the same page', async () => {
        const source = 'docs/guide.md';
        const generated = 'docs/guide.mdx';
        const setup = await connected({ [source]: INTRO.replace('"Intro"', 'Intro') });
        await importDocs(setup);
        const { id: pageId, projectId } = await pageAt(setup, 'guide');
        expect((await commit(setup)).status).toBe('SUCCEEDED');
        // A pre-#1374 push converted the file on the PR branch only.
        const content = INTRO;
        const old = await db.prisma.gitFileState.findFirstOrThrow({ where: { pageId } });
        commitTo('nibleaf/docs', { [source]: null, [generated]: content });
        await db.prisma.gitFileState.create({ data: { connectionId: old.connectionId, path: generated, pageId, baseContent: content } });
        await db.prisma.gitBranchAgreement.updateMany({
          where: { connectionId: old.connectionId, branch: 'nibleaf/docs', path: source },
          data: { content: null, deleted: true },
        });
        expect((await commit(setup)).status).toBe('SUCCEEDED');
        expect(filesOn('nibleaf/docs').has(source)).toBe(false);
        commitTo('main', { [generated]: content });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        const links = await db.prisma.gitFileState.findMany({ where: { pageId } });
        expect(links.map((row) => row.path)).toContain(generated);
        const user = await db.prisma.user.create({ data: { name: 'Writer', email: `${randomUUID()}@example.com` } });
        userIds.push(user.id);
        const comment = await db.prisma.comment.create({ data: { projectId, pageId, userId: user.id, body: 'Keep' } });
        const revision = await db.prisma.pageRevision.create({
          data: { projectId, pageId, title: 'Old', content: 'Old', contentBytes: 6, reason: 'autosave' },
        });
        const audience = await db.prisma.audience.create({ data: { projectId, name: 'Readers' } });
        const grant = await db.prisma.audienceGrant.create({ data: { projectId, pageId, scopeKey: `PAGE:${pageId}`, audienceId: audience.id } });
        commitTo('main', { [generated]: null, 'docs/start.mdx': content });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect((await pageAt(setup, 'start')).id).toBe(pageId);
        expect(await trash.listPageTrash(projectId)).toEqual([]);
        expect(await db.prisma.comment.findUnique({ where: { id: comment.id } })).toMatchObject({ pageId });
        expect(await db.prisma.pageRevision.findUnique({ where: { id: revision.id } })).toMatchObject({ pageId });
        expect(await db.prisma.audienceGrant.findUnique({ where: { id: grant.id } })).toMatchObject({ pageId, audienceId: audience.id });
      });

      it.each([
        ['notes', 'notes-2026', 'Notes 2026'],
        ['release', 'release-2', 'Release 2'],
        ['api', 'api-2', 'API 2'],
      ])('leaves a page in a writer-chosen numbered folder under %s', async (original, chosen, title) => {
        const file = `docs/${original}/january.mdx`;
        const setup = await connected({ [file]: INTRO });
        await importDocs(setup);
        const { id, projectId, branchId, languageId } = await pageAt(setup, `${original}/january`);
        const folder = await db.prisma.page.create({
          data: { projectId, branchId, languageId, kind: 'GROUP', title, slug: chosen, path: chosen, content: '' },
        });
        const local = `${chosen}/january`;
        await db.prisma.page.update({ where: { id }, data: { parentId: folder.id, path: local } });
        commitTo('main', { [file]: null, [`docs/${original}/february.mdx`]: INTRO });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect(await db.prisma.page.findUnique({ where: { id } })).toMatchObject({ path: local, parentId: folder.id });
        expect((await pageAt(setup, `${original}/february`)).id).not.toBe(id);
      });

      it.each(['create', 'move'])('preserves the hidden placeholder when a child arrives by %s', async (kind) => {
        const { setup, parent, child } = await tree();
        const settings = { hidden: true, config: { sidebarTitle: 'Private' }, position: 7 };
        await db.prisma.page.update({ where: { id: parent.id }, data: settings });
        if (kind === 'move') {
          commitTo('main', { 'docs/other.mdx': INTRO });
          await importDocs(setup);
        }
        commitTo('main', {
          'docs/guide.mdx': null,
          'docs/overview.mdx': mdx('Guide', 'Guide'),
          'docs/guide/setup.mdx': null,
          ...(kind === 'move' && { 'docs/other.mdx': null }),
          'docs/guide/new.mdx': INTRO,
        });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        const group = await pageAt(setup, 'guide');
        expect(group).toMatchObject({ kind: 'GROUP', ...settings });
        expect((await pageAt(setup, 'guide/new')).parentId).toBe(group.id);
        expect((await pageAt(setup, 'overview')).id).toBe(parent.id);
        expect(await trash.listPageTrash(setup.project.id)).toMatchObject([{ rootPageId: child.id }]);
      });

      it.each([false, true])('cleans up after skipping a new child (another child arrives: %s)', async (anotherChild) => {
        const { setup, parent, child } = await tree();
        const settings = { hidden: true, config: { sidebarTitle: 'Private' }, position: 7 };
        await db.prisma.page.update({ where: { id: parent.id }, data: settings });
        // The blob fits the source limit, but each invalid byte decodes to a three-byte replacement character.
        remote.rawFile = Buffer.alloc(700_000, 0xff);
        const large = 'docs/guide/large.mdx';
        commitTo('main', {
          'docs/guide.mdx': null,
          'docs/overview.mdx': mdx('Guide', 'Guide'),
          'docs/guide/setup.mdx': null,
          [large]: remote.rawFile.toString('utf8'),
          ...(anotherChild && { 'docs/guide/new.mdx': INTRO }),
        });
        const result = await importDocs(setup);
        expect(result.status).toBe('SUCCEEDED');
        expect(result.changedFiles).toContainEqual(expect.objectContaining({ path: large, status: 'skipped', reason: 'too-large' }));
        expect((await pageAt(setup, 'overview')).id).toBe(parent.id);
        expect(await trash.listPageTrash(setup.project.id)).toMatchObject([{ rootPageId: child.id }]);
        if (anotherChild) {
          const folder = await pageAt(setup, 'guide');
          expect(folder).toMatchObject({ kind: 'GROUP', ...settings });
          expect((await pageAt(setup, 'guide/new')).parentId).toBe(folder.id);
        } else {
          expect(await db.prisma.page.findMany({ where: { projectId: setup.project.id }, select: { path: true } })).toEqual([{ path: 'overview' }]);
        }
      });

      it('releases nested placeholders before reusing the top address', async () => {
        const { setup, parent, child } = await tree();
        const last = await setup.createPage({ title: 'Last', slug: 'last', parentId: child.id, path: 'guide/setup/last' });
        await runApply(await observe(setup), [
          { type: 'move', from: 'guide.mdx', path: 'overview.mdx', title: 'Guide', pageId: parent.id },
          { type: 'move', from: 'guide/setup.mdx', path: 'start.mdx', title: 'Setup', pageId: child.id },
          { type: 'delete', path: 'guide/setup/last.mdx', pageId: last.id },
          { type: 'write', path: 'guide.md', content: INTRO, pageId: null },
        ]);
        expect(await pagesOf(setup)).toEqual(['guide', 'overview', 'start']);
        expect(await db.prisma.page.count({ where: { projectId: setup.project.id, kind: 'GROUP' } })).toBe(0);
        expect(await trash.listPageTrash(setup.project.id)).toMatchObject([{ rootPageId: last.id }]);
      });

      it('rolls back a placeholder release if a later write conflicts', async () => {
        const { setup, parent, child } = await tree();
        const late = await setup.createPage({ title: 'Late', slug: 'late' });
        const context = await observe(setup);
        await db.prisma.page.update({ where: { id: late.id }, data: { content: 'Concurrent edit' } });
        const saved = () => db.prisma.page.findMany({ where: { projectId: setup.project.id }, orderBy: { id: 'asc' } });
        const before = await saved();
        const result = await runApply(context, [
          { type: 'move', from: 'guide.mdx', path: 'overview.mdx', title: 'Guide', pageId: parent.id },
          { type: 'delete', path: 'guide/setup.mdx', pageId: child.id },
          { type: 'write', path: 'guide.md', content: INTRO, pageId: null },
          { type: 'write', path: 'late.mdx', pageId: late.id, content: INTRO },
        ]).catch(conflictPaths);
        expect(result).toEqual(['late.mdx']);
        expect(await saved()).toEqual(before);
        expect(await trash.listPageTrash(setup.project.id)).toEqual([]);
      });

      it('recognizes a child moved out of a section imported with its own page', async () => {
        const setup = await connected({ 'docs/guide.mdx': mdx('Guide', 'Guide'), 'docs/guide/setup.mdx': INTRO });
        await importDocs(setup);
        const page = await pageAt(setup, 'guide-2/setup');
        commitTo('main', { 'docs/guide/setup.mdx': null, 'docs/guide/start.mdx': INTRO });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect((await pageAt(setup, 'guide-2/start')).id).toBe(page.id);
        expect(await trash.listPageTrash(setup.project.id)).toEqual([]);
      });

      it.each(['guide.md', 'guide/index.mdx'])('frees the old address before adding %s', async (file) => {
        const { setup, parent, child } = await tree();
        commitTo('main', {
          'docs/guide.mdx': null,
          'docs/guide/setup.mdx': null,
          'docs/overview.mdx': mdx('Guide', 'Guide'),
          [`docs/${file}`]: INTRO,
        });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect((await pageAt(setup, 'overview')).id).toBe(parent.id);
        expect(await pagesOf(setup)).toEqual(['guide', 'overview']);
        expect((await pageAt(setup, 'guide')).id).not.toBe(parent.id);
        expect(await trash.listPageTrash(setup.project.id)).toMatchObject([{ rootPageId: child.id }]);
      });

      it('links new files with matching text to distinct pages', async () => {
        const original = 'docs/Getting Started.md';
        const setup = await connected({ [original]: INTRO });
        await importDocs(setup);
        const page = await pageAt(setup, 'getting-started');
        commitTo('main', { [original]: null, 'docs/start.mdx': INTRO, 'docs/getting-started.md': INTRO.replace('"Intro"', 'Intro') });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        const links = await db.prisma.gitFileState.findMany({
          where: { connection: { projectId: setup.project.id }, path: { in: ['docs/start.mdx', 'docs/getting-started.md'] } },
          select: { pageId: true, path: true },
        });
        const start = await pageAt(setup, 'start');
        expect(start.id).not.toBe(page.id);
        expect((await pageAt(setup, 'getting-started')).id).toBe(page.id);
        expect(links).toEqual(
          expect.arrayContaining([
            { path: 'docs/start.mdx', pageId: start.id },
            { path: 'docs/getting-started.md', pageId: page.id },
          ]),
        );
        expect(await pagesOf(setup)).toEqual(['getting-started', 'start']);
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      });

      it('keeps a Markdown page on an upstream rename with an open PR', async () => {
        const original = 'docs/guide.md';
        const setup = await connected({ [original]: INTRO });
        await importDocs(setup);
        const page = await pageAt(setup, 'guide');
        await commit(setup);
        expect(filesOn('nibleaf/docs').has(original)).toBe(true);
        commitTo('main', { [original]: null, 'docs/start.md': INTRO });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect((await pageAt(setup, 'start')).id).toBe(page.id);
        expect(await pagesOf(setup)).toEqual(['start']);
        expect((await commit(setup)).status).toBe('SUCCEEDED');
        expect((await pageAt(setup, 'start')).id).toBe(page.id);
        expect(filesOn('nibleaf/docs').has('docs/guide.mdx')).toBe(false);
      });

      it('keeps one Markdown page on changing only the base branch', async () => {
        const setup = await connected({ 'docs/guide.md': INTRO });
        await importDocs(setup);
        const page = await pageAt(setup, 'guide');
        await commit(setup);
        remote.repository?.heads.set('release', 'main-0');
        await workflow.connectGitHub(setup.project.id, 'synthetic', {
          repository: 'acme/docs',
          baseBranch: 'release',
          headBranch: 'nibleaf/docs',
          contentPath: 'docs',
          token: 'token',
        });
        remote.compare.mockResolvedValueOnce(Response.json({ files: [{ status: 'removed', filename: 'docs/guide.md', sha: blobSha(INTRO) }] }));
        expect((await run(setup, { sourceRef: 'release' })).status).toBe('SUCCEEDED');
        expect(await pagesOf(setup)).toEqual(['guide']);
        expect((await pageAt(setup, 'guide')).id).toBe(page.id);
      });

      it('keeps page visibility settings on a move', async () => {
        const setup = await connected({ [path]: INTRO });
        await importDocs(setup);
        const { id } = await pageAt(setup, 'intro');
        await restrict(setup);
        commitTo('main', { [path]: null, 'docs/start.mdx': INTRO });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect(await pageAt(setup, 'start')).toMatchObject({ id, ...protectedPage });
      });

      it('leaves a sub-page in place when its parent moves and its grandparent is deleted', async () => {
        const { setup, child } = await tree();
        const advanced = await setup.createPage({ title: 'Advanced', slug: 'advanced', path: 'guide/setup/advanced', parentId: child.id });
        commitTo('main', { 'docs/guide/setup/advanced.mdx': mdx('Advanced', 'Advanced') });
        await importDocs(setup);
        commitTo('main', { 'docs/guide.mdx': null, 'docs/guide/setup.mdx': null, 'docs/manual.mdx': mdx('Setup', 'Setup') });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect((await pageAt(setup, 'manual')).id).toBe(child.id);
        expect((await pageAt(setup, 'guide')).kind).toBe('GROUP');
        expect(await pageAt(setup, 'guide/setup/advanced')).toMatchObject({ id: advanced.id, parentId: (await pageAt(setup, 'guide/setup')).id });
      });

      it.each(['edit', 'attachments'])('keeps a concurrent change when applying a move (%s)', async (kind) => {
        const audienceId = randomUUID();
        const setup = await connected({ [path]: INTRO });
        await importDocs(setup);
        const { id: pageId, projectId } = await pageAt(setup, 'intro');
        commitTo('main', { [path]: null, 'docs/start.mdx': INTRO });
        const applyChanges = apply.applyGitContentChanges;
        const spy = vi.spyOn(apply, 'applyGitContentChanges').mockImplementationOnce(async (tx, context, changes) => {
          expect(changes).toContainEqual(expect.objectContaining({ type: 'move', pageId }));
          if (kind === 'edit') {
            await db.prisma.page.update({ where: { id: pageId }, data: { content: 'Saved while syncing' } });
          } else {
            const user = await db.prisma.user.create({ data: { name: 'Writer', email: `${randomUUID()}@example.com` } });
            userIds.push(user.id);
            await db.prisma.comment.create({ data: { projectId, pageId, userId: user.id, body: 'During sync' } });
            await db.prisma.audience.create({
              data: { id: audienceId, projectId, name: 'Readers', grants: { create: [{ projectId, pageId, scopeKey: `PAGE:${pageId}` }] } },
            });
          }
          return applyChanges(tx, context, changes);
        });
        try {
          const result = await importDocs(setup);
          expect(spy).toHaveBeenCalledOnce();
          if (kind === 'edit') {
            expect(result.status).toBe('CONFLICT');
            expect(await pageAt(setup, 'intro')).toMatchObject({ id: pageId, content: 'Saved while syncing' });
          } else {
            expect(result.status).toBe('SUCCEEDED');
            expect((await pageAt(setup, 'start')).id).toBe(pageId);
            expect(await db.prisma.comment.count({ where: { pageId } })).toBe(1);
            expect(await db.prisma.audienceGrant.findMany({ where: { pageId } })).toMatchObject([{ audienceId, scopeKey: `PAGE:${pageId}` }]);
          }
        } finally {
          spy.mockRestore();
        }
      });

      it('matches a Markdown file again after reconnecting with an open pull request', async () => {
        const setup = await connected({ 'docs/guide.md': INTRO });
        await importDocs(setup);
        const page = await pageAt(setup, 'guide');
        await legacyPush(setup);
        remote.compare.mockResolvedValueOnce(Response.json({ files: [{ status: 'removed', filename: 'docs/guide.md', sha: blobSha(INTRO) }] }));
        await workflow.disconnectGitHub(setup.project.id, 'synthetic');
        await connect(setup);
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect(await pagesOf(setup)).toEqual(['guide']);
        expect((await pageAt(setup, 'guide')).id).toBe(page.id);
      });

      it('moves the middle of a section when the pages above and below it are removed', async () => {
        const { setup, parent, child } = await tree();
        const file = 'docs/guide/setup/advanced.mdx';
        const advanced = await setup.createPage({ title: 'Advanced', slug: 'advanced', parentId: child.id, path: 'guide/setup/advanced' });
        commitTo('main', { [file]: mdx('Advanced', 'Advanced') });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        commitTo('main', { 'docs/guide.mdx': null, 'docs/guide/setup.mdx': null, [file]: null, 'docs/manual.mdx': mdx('Setup', 'Setup') });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect((await pageAt(setup, 'manual')).id).toBe(child.id);
        expect(await db.prisma.page.findUnique({ where: { id: advanced.id } })).toBeNull();
        expect(await trash.listPageTrash(setup.project.id)).toContainEqual(expect.objectContaining({ rootPageId: parent.id }));
        expect(await db.prisma.page.count({ where: { projectId: setup.project.id } })).toBe(1);
      });

      it('leaves no empty folder after moving a page and deleting its last child', async () => {
        const { setup } = await tree();
        commitTo('main', { 'docs/guide.mdx': null, 'docs/guide/setup.mdx': null, 'docs/overview.mdx': mdx('Guide', 'Guide') });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect(await db.prisma.page.count({ where: { projectId: setup.project.id, kind: 'GROUP' } })).toBe(0);
      });

      it('allocates a distinct address for another file in the original section', async () => {
        const { setup, child } = await tree();
        commitTo('main', { 'docs/guide.mdx': null, 'docs/overview.mdx': mdx('Guide', 'Guide'), 'docs/guide/setup.md': mdx('Another', 'New') });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect(await pagesOf(setup)).toEqual(['guide/setup', 'guide/setup-2', 'overview']);
        expect((await pageAt(setup, 'guide/setup')).id).toBe(child.id);
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      });

      it('reuses an existing subfolder at the original address', async () => {
        const { setup, parent } = await tree();
        const group = await setup.createPage({ title: 'Advanced', slug: 'advanced', parentId: parent.id, path: 'guide/advanced' });
        await db.prisma.page.update({ where: { id: group.id }, data: { kind: 'GROUP', content: '', hidden: true } });
        commitTo('main', { 'docs/guide.mdx': null, 'docs/overview.mdx': mdx('Guide', 'Guide'), 'docs/guide/advanced/y.mdx': mdx('Second', 'Y') });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect((await pageAt(setup, 'guide/advanced/y')).parentId).toBe(group.id);
        expect(await db.prisma.page.count({ where: { projectId: setup.project.id, path: 'guide/advanced' } })).toBe(1);
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      });

      it('keeps the main address when a section moves together', async () => {
        const { setup, parent, child } = await tree();
        commitTo('main', {
          'docs/guide.mdx': null,
          'docs/guide/setup.mdx': null,
          'docs/manual.mdx': mdx('Guide', 'Guide'),
          'docs/manual/setup.mdx': mdx('Setup', 'Setup'),
        });
        const result = await importDocs(setup);
        expect(result.status).toBe('SUCCEEDED');
        expect((await pageAt(setup, 'manual')).id).toBe(parent.id);
        expect((await pageAt(setup, 'manual/setup')).id).toBe(child.id);
        expect(result.changedFiles).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ path: 'docs/guide.mdx', status: 'deleted' }),
            expect.objectContaining({ path: 'docs/manual.mdx', status: 'added' }),
          ]),
        );
        await commit(setup);
        expect(pullRequest()).toEqual({ added: [], deleted: [], changed: [] });
      });

      it('leaves an unrelated import source unchanged', async () => {
        const setup = await connected({ [path]: INTRO });
        await importDocs(setup);
        const { id: pageId, projectId, branchId, languageId } = await pageAt(setup, 'intro');
        await db.prisma.pageGitImportSource.create({ data: { pageId, projectId, branchId, languageId, path: 'other/file.md' } });
        commitTo('main', { [path]: null, 'docs/start.mdx': INTRO });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect(await db.prisma.pageGitImportSource.findUnique({ where: { pageId } })).toMatchObject({ path: 'other/file.md' });
      });

      it('keeps a numbered address chosen by the writer when the original is free', async () => {
        const setup = await connected({ [path]: INTRO });
        await importDocs(setup);
        const { id } = await pageAt(setup, 'intro');
        await db.prisma.page.update({ where: { id }, data: { slug: 'intro-2', path: 'intro-2' } });
        commitTo('main', { [path]: null, 'docs/start.mdx': INTRO });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect((await pageAt(setup, 'intro-2')).id).toBe(id);
      });

      it('accepts a child edit in the same pull as a parent move', async () => {
        const { setup, parent, child } = await tree();
        commitTo('main', { 'docs/guide.mdx': null, 'docs/overview.mdx': mdx('Guide', 'Guide'), 'docs/guide/setup.mdx': mdx('Setup', 'Updated') });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect((await pageAt(setup, 'overview')).id).toBe(parent.id);
        expect(await pageAt(setup, 'guide/setup')).toMatchObject({ id: child.id, content: '\nUpdated', parentId: (await pageAt(setup, 'guide')).id });
      });

      it('removes a parent when the only child moves elsewhere', async () => {
        const { setup, parent, child } = await tree();
        commitTo('main', {
          'docs/guide.mdx': null,
          'docs/guide/setup.mdx': null,
          'docs/manual.mdx': mdx('Manual', 'Rewritten'),
          'docs/manual/setup.mdx': mdx('Setup', 'Setup'),
        });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect(await trash.listPageTrash(setup.project.id)).toMatchObject([{ rootPageId: parent.id, pageCount: 1 }]);
        expect((await pageAt(setup, 'manual')).kind).toBe('PAGE');
        expect((await db.prisma.page.findUniqueOrThrow({ where: { id: child.id } })).path).toBe('manual/setup');
      });

      it('keeps one page after a Markdown file name and header quoting change', async () => {
        const original = 'docs/Getting Started.md';
        const setup = await connected({ [original]: INTRO });
        await importDocs(setup);
        const page = await pageAt(setup, 'getting-started');
        commitTo('main', { [original]: null, 'docs/getting-started.md': INTRO.replace('"Intro"', 'Intro') });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect(await pagesOf(setup)).toEqual(['getting-started']);
        expect((await pageAt(setup, 'getting-started')).id).toBe(page.id);
      });

      it.each(['blank', 'shared', 'previously shared', 'another language'])('keeps separate identities for %s content', async (kind) => {
        const raw = kind === 'blank' ? mdx('Intro', '') : INTRO;
        const setup = await connected({ [path]: raw, ...(kind.endsWith('shared') && { 'docs/template.mdx': raw }) });
        await importDocs(setup);
        if (kind === 'another language') {
          await db.prisma.language.create({ data: { projectId: setup.project.id, code: 'fr', label: 'French' } });
          commitTo('main', { 'docs/fr/template.mdx': raw });
        }
        const { id } = await pageAt(setup, 'intro');
        commitTo('main', {
          [path]: null,
          'docs/start.mdx': raw,
          ...(kind === 'previously shared' && { 'docs/template.mdx': mdx('Template', 'Updated') }),
        });
        const result = kind === 'another language' ? await commit(setup) : await importDocs(setup);
        expect(result.status).toBe('SUCCEEDED');
        expect((await pageAt(setup, 'start')).id).not.toBe(id);
      });

      it('preserves an address edited in the dashboard', async () => {
        const setup = await connected({ [path]: INTRO });
        await importDocs(setup);
        const { id } = await pageAt(setup, 'intro');
        await db.prisma.page.update({ where: { id }, data: { slug: 'local', path: 'local' } });
        commitTo('main', { [path]: null, 'docs/start.mdx': INTRO });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect((await pageAt(setup, 'local')).id).toBe(id);
        expect((await pageAt(setup, 'start')).id).not.toBe(id);
      });

      it.each([true, false])('updates the linked import source (destination occupied: %s)', async (occupied) => {
        const moved = 'docs/start.mdx';
        const setup = await connected({ [path]: INTRO });
        await importDocs(setup);
        const { id: pageId, projectId, branchId, languageId } = await pageAt(setup, 'intro');
        const scope = { projectId, branchId, languageId };
        await db.prisma.pageGitImportSource.create({ data: { ...scope, pageId, path } });
        if (occupied) {
          const other = await setup.createPage({ title: 'Second', slug: 'second' });
          await db.prisma.pageGitImportSource.create({ data: { ...scope, pageId: other.id, path: moved } });
        }
        commitTo('main', { [path]: null, [moved]: INTRO });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect((await pageAt(setup, 'start')).id).toBe(pageId);
        const source = await db.prisma.pageGitImportSource.findUnique({ where: { pageId } });
        expect(source?.path).toBe(occupied ? undefined : moved);
        expect(await db.prisma.pageGitImportSource.count({ where: { projectId, path: moved } })).toBe(1);
      });

      it('keeps the previous filename title in History', async () => {
        const setup = await connected({ [path]: 'Read this.' });
        await importDocs(setup);
        const { id: pageId, title } = await pageAt(setup, 'intro');
        commitTo('main', { [path]: null, 'docs/manual.mdx': 'Read this.' });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect(await pageAt(setup, 'manual')).toMatchObject({ id: pageId, title: 'Manual' });
        expect(await db.prisma.pageRevision.findMany({ where: { pageId } })).toMatchObject([{ title }]);
      });

      it('does not count a move received during a push as a deletion', async () => {
        const setup = await connected({ [path]: INTRO });
        await importDocs(setup);
        const { id } = await pageAt(setup, 'intro');
        await commit(setup);
        commitTo('nibleaf/docs', { [path]: null, 'docs/start.mdx': INTRO });
        const result = await commit(setup);
        expect(result.status).toBe('SUCCEEDED');
        expect((await pageAt(setup, 'start')).id).toBe(id);
        expect(result.changedFiles).not.toContainEqual(expect.objectContaining({ path, status: 'deleted' }));
        const event = await db.prisma.gitAuditEvent.findFirstOrThrow({
          where: { projectId: setup.project.id, action: 'operation.push.succeeded', metadata: { path: ['operationId'], equals: result.id } },
        });
        expect(event.metadata).toMatchObject({ changedFiles: 0 });
      });
    });

    it('preserves identity on a byte-identical one-to-one rename', async () => {
      const setup = await connected({ [path]: INTRO });
      await importDocs(setup);
      const { id: pageId, projectId } = await pageAt(setup, 'intro');
      await db.prisma.page.update({ where: { id: pageId }, data: { config: { sidebarTitle: 'Read first' } } });
      const user = await db.prisma.user.create({ data: { name: 'Writer', email: `${randomUUID()}@example.com` } });
      userIds.push(user.id);
      const comment = await db.prisma.comment.create({ data: { projectId, pageId, userId: user.id, body: 'Keep' } });
      const audience = await db.prisma.audience.create({ data: { projectId, name: 'Partners' } });
      const grant = await db.prisma.audienceGrant.create({ data: { projectId, pageId, scopeKey: `PAGE:${pageId}`, audienceId: audience.id } });
      const moved = 'docs/guide/welcome.mdx';
      commitTo('main', { [path]: null, [moved]: INTRO });
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      expect(await pageAt(setup, 'guide/welcome')).toMatchObject({ id: pageId, config: { sidebarTitle: 'Read first' } });
      expect(await db.prisma.comment.findUnique({ where: { id: comment.id } })).toMatchObject({ pageId });
      expect(await db.prisma.audienceGrant.findUnique({ where: { id: grant.id } })).toMatchObject({ pageId });
      expect(await db.prisma.gitFileState.findMany({ where: { pageId } })).toMatchObject([{ path: moved, pagePathAtAgreement: 'guide/welcome' }]);
      expect(await trash.listPageTrash(projectId)).toEqual([]);
      await importDocs(setup);
      await commit(setup);
      expect(pullRequest()).toEqual({ added: [], deleted: [], changed: [] });
    });

    it.each(['md', 'mdx'])('moves a noncanonical .%s file without duplicating the page or its children', async (extension) => {
      const original = `docs/intro.${extension}`;
      const setup = await connected({ [original]: '# Intro' });
      await importDocs(setup);
      const page = await pageAt(setup, 'intro');
      const child = await setup.createPage({ title: 'Child', slug: 'child', parentId: page.id, path: 'intro/child' });
      commitTo('main', { [original]: null, 'docs/start.mdx': '# Intro' });
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      expect((await pageAt(setup, 'start')).id).toBe(page.id);
      const folder = await pageAt(setup, 'intro');
      expect(folder.kind).toBe('GROUP');
      expect(await pageAt(setup, 'intro/child')).toMatchObject({ id: child.id, parentId: folder.id });
      expect(await pagesOf(setup)).toEqual(['intro/child', 'start']);
    });

    it('brings in an edit made on the Nibleaf branch after someone saves the settings again', async () => {
      const setup = await connected({ 'docs/intro.mdx': INTRO });
      await importDocs(setup);
      await commit(setup);
      commitTo('nibleaf/docs', { 'docs/intro.mdx': mdx('Intro', 'From a reviewer') });
      // Same repository, branches and path: only the token is new.
      await connect(setup);
      await commit(setup);

      expect((await pageAt(setup, 'intro')).content).toBe('\nFrom a reviewer');
      expect(filesOn('nibleaf/docs').get('docs/intro.mdx')).toBe(mdx('Intro', 'From a reviewer'));
    }, 60_000);

    it('stops instead of deleting pages when it cannot look up what the branch held', async () => {
      const setup = await connected({ 'docs/intro.mdx': INTRO });
      await commit(setup);
      commitTo('main', { 'docs/new.mdx': mdx('New', 'Added in Git') });
      await importDocs(setup);
      const before = remote.repository?.heads.get('nibleaf/docs');

      // The Nibleaf branch never had new.mdx. Without the lookup, that reads as deleted there.
      remote.versionsUnavailable = true;
      const asked = await commit(setup);
      expect(asked.status).toBe('CONFLICT');
      expect(asked.conflicts).toMatchObject([{ path: 'docs/new.mdx', status: 'OPEN' }]);
      expect(await pagesOf(setup)).toEqual(['intro', 'new']);
      expect(remote.repository?.heads.get('nibleaf/docs')).toBe(before);

      remote.versionsUnavailable = false;
      await workflow.resolveGitConflict(setup.project.id, asked.conflicts[0]?.id ?? '', 'synthetic', 'OURS');
      await workflow.processGitOperation(asked.id);
      expect(await db.prisma.gitSyncOperation.findUnique({ where: { id: asked.id } })).toMatchObject({ status: 'SUCCEEDED' });
      expect(await pagesOf(setup)).toEqual(['intro', 'new']);
    }, 60_000);

    it('returns busy when two workers claim the same queued operation', async () => {
      const setup = await connected({ [path]: INTRO });
      const operation = await workflow.queueGitOperation(setup.project.id, 'synthetic', {
        kind: 'PULL',
        sourceRef: 'main',
        idempotencyKey: randomUUID(),
      });
      let claims: Promise<PromiseSettledResult<void>[]> | undefined;
      await db.prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM git_connection WHERE id = ${operation.connectionId} FOR NO KEY UPDATE`;
          claims = Promise.allSettled([workflow.processGitOperation(operation.id), workflow.processGitOperation(operation.id)]);
          await waitForBlock(tx, 2);
        },
        { timeout: 15_000 },
      );
      expect(await claims).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ status: 'fulfilled' }),
          expect.objectContaining({ status: 'rejected', reason: expect.objectContaining({ name: 'GitOperationBusyError' }) }),
        ]),
      );
      expect(await pagesOf(setup)).toEqual(['intro']);
    });

    it('an import replacement locks the connection before clearing file states', async () => {
      const setup = await connected({ [path]: INTRO });
      const { connectionId } = await importDocs(setup);
      const replacement = await branches.createImportReplacementBranch(setup.project.id, 'gitbook', true);
      let promotion: Promise<unknown> | undefined;
      try {
        await db.prisma.$transaction(
          async (tx) => {
            await tx.$queryRaw`SELECT id FROM git_file_state WHERE "connectionId" = ${connectionId} AND path = ${path} FOR UPDATE`;
            promotion = branches.promoteImportReplacementBranch(setup.project.id, replacement.id);
            await expectConnectionLocked(tx, connectionId);
            expect(await tx.$queryRaw`SELECT id FROM project WHERE id = ${setup.project.id} FOR NO KEY UPDATE SKIP LOCKED`).toEqual([]);
          },
          { timeout: 15_000 },
        );
      } finally {
        await promotion;
      }
      expect(await db.prisma.gitFileState.count({ where: { connectionId, path } })).toBe(0);
    });

    it.each([
      { kind: 'PULL', phase: 'conflicts' },
      { kind: 'PULL', phase: 'apply' },
      { kind: 'PULL', phase: 'concurrent edit' },
      { kind: 'PULL', phase: 'matching edit' },
      { kind: 'PUSH', phase: 'conflicts' },
      { kind: 'PUSH', phase: 'apply' },
    ] as const)('keeps the reconnected site intact when a $kind reaches $phase', async ({ kind, phase }) => {
      const setup = await connected({ [path]: INTRO });
      const projectId = setup.project.id;
      const { connectionId } = await importDocs(setup);
      const pageId = (await pageAt(setup, 'intro')).id;
      if (kind === 'PUSH') await commit(setup);
      const branch = kind === 'PUSH' ? 'nibleaf/docs' : 'main';
      const unchanged = Object.fromEntries(filesOn(branch));
      if (phase === 'conflicts') await pages.updatePage(projectId, pageId, { content: 'Local edit' });
      commitTo(branch, { [path]: mdx('Intro', 'Old repository edit'), 'docs/extra.mdx': mdx('Extra', 'Old repository page') });
      const input = {
        kind,
        idempotencyKey: randomUUID(),
        ...(kind === 'PULL' ? { sourceRef: 'main' } : { commitMessage: 'Update docs', authorName: 'Author', authorEmail: 'author@example.com' }),
      };
      const operation = await workflow.queueGitOperation(projectId, 'synthetic', input);
      const jobs = vi.mocked((await import('@nibleaf/bullmq')).createJob);
      jobs.mockClear();
      const snapshot = async () => ({
        pages: await db.prisma.page.findMany({ where: { projectId }, orderBy: { id: 'asc' } }),
        files: await db.prisma.gitFileState.findMany({ where: { connectionId }, orderBy: { path: 'asc' } }),
        agreements: await db.prisma.gitBranchAgreement.findMany({ where: { connectionId }, orderBy: [{ branch: 'asc' }, { path: 'asc' }] }),
        history: await db.prisma.pageRevision.findMany({ where: { projectId }, orderBy: { id: 'asc' } }),
        conflicts: await db.prisma.gitConflict.findMany({ where: { operationId: operation.id }, orderBy: { id: 'asc' } }),
        connection: await db.prisma.gitConnection.findUniqueOrThrow({
          where: { projectId },
          select: { repository: true, lastSyncStatus: true, updatedAt: true },
        }),
      });
      let saved: Awaited<ReturnType<typeof snapshot>> | undefined;
      const transaction = db.prisma.$transaction.bind(db.prisma);
      const step = vi.spyOn(db.prisma, '$transaction').mockImplementationOnce(transaction); // Claim.
      if (phase !== 'conflicts') step.mockImplementationOnce(transaction); // Conflict check.
      step.mockImplementationOnce(async (work, options) => {
        if (typeof work !== 'function') throw new Error('Expected interactive transaction');
        if (phase === 'concurrent edit') await pages.updatePage(projectId, pageId, { content: 'Newer local edit' });
        if (phase === 'matching edit') await pages.updatePage(projectId, pageId, { content: '\nOld repository edit' });
        const original = remote.repository;
        repository(unchanged);
        await workflow.connectGitHub(projectId, 'synthetic', {
          repository: 'other/docs',
          baseBranch: 'main',
          headBranch: 'nibleaf/docs',
          contentPath: 'docs',
          token: 'replacement',
        });
        remote.repository = original;
        saved = await snapshot();
        return transaction(work, options);
      });
      try {
        await workflow.processGitOperation(operation.id);
      } finally {
        step.mockRestore();
      }
      expect(saved?.connection).toMatchObject({ repository: 'other/docs', lastSyncStatus: 'IDLE' });
      expect(await snapshot()).toEqual(saved);
      const finished = await db.prisma.gitSyncOperation.findUniqueOrThrow({ where: { id: operation.id } });
      expect(finished).toMatchObject({ status: 'FAILED', error: 'git:settings-changed', completedAt: expect.any(Date) });
      await workflow.queueGitOperation(projectId, 'synthetic', input);
      await workflow.processGitOperation(operation.id);
      expect(jobs).not.toHaveBeenCalled();
      expect(await db.prisma.gitSyncOperation.findUniqueOrThrow({ where: { id: operation.id } })).toEqual(finished);
      expect(await snapshot()).toEqual(saved);
    });

    it.each(['claim', 'apply', 'completion'])('locks the connection before waiting on a child row during %s', async (phase) => {
      const setup = await connected({ [path]: INTRO });
      await importDocs(setup);
      await commit(setup);
      commitTo('nibleaf/docs', { [path]: mdx('Intro', 'Updated') });
      const operation = await workflow.queueGitOperation(setup.project.id, 'synthetic', {
        kind: 'PULL',
        sourceRef: 'nibleaf/docs',
        pullRequestNumber: 1,
        idempotencyKey: randomUUID(),
      });
      let sync: Promise<void> | undefined;
      try {
        await db.prisma.$transaction(
          async (tx) => {
            const holdOperation = async () => {
              await tx.$queryRaw`SELECT id FROM git_sync_operation WHERE id = ${operation.id} FOR UPDATE`;
            };
            if (phase === 'claim') await holdOperation();
            else if (phase === 'completion') remote.onceAnswered = holdOperation;
            else await tx.$queryRaw`SELECT id FROM git_file_state WHERE "connectionId" = ${operation.connectionId} AND path = ${path} FOR UPDATE`;
            sync = workflow.processGitOperation(operation.id);
            await expectConnectionLocked(tx, operation.connectionId);
          },
          { timeout: 15_000 },
        );
      } finally {
        remote.onceAnswered = null;
        await sync;
      }
      expect((await pageAt(setup, 'intro')).content).toBe('\nUpdated');
    });

    it('records a thousand changed agreements in batches and skips unchanged files', async () => {
      const { recordBranch } = await import('./branch-agreements');
      const setup = await connected({});
      const { id } = await db.prisma.gitConnection.findUniqueOrThrow({ where: { projectId: setup.project.id } });
      const previous = new Map<string, string | null>();
      const files = new Map<string, string | null>();
      for (let i = 0; i < 1000; i++) {
        const file = `docs/item-${i}.md`;
        previous.set(file, i % 2 ? null : 'before');
        files.set(file, i % 2 ? `updated ${i}` : null);
      }
      files.set("docs/writer's guide.md", '');
      await db.prisma.gitBranchAgreement.createMany({
        data: Array.from(previous, ([path, content]) => ({ connectionId: id, branch: 'main', path, content, deleted: content === null })),
      });
      let statements = 0;
      const counted = db.prisma.$extends({
        query: {
          $allOperations({ args, query }) {
            statements++;
            return query(args);
          },
        },
      });
      await counted.$transaction((tx) => recordBranch(tx, id, 'main', previous, files), { timeout: 60_000 });
      expect(statements).toBe(3);
      const saved = await db.prisma.gitBranchAgreement.findMany({ where: { connectionId: id, branch: 'main' } });
      expect(new Map(saved.map((row) => [row.path, row.content]))).toEqual(files);
      expect(saved.every((row) => row.deleted === (row.content === null))).toBe(true);
      statements = 0;
      await counted.$transaction((tx) => recordBranch(tx, id, 'main', files, files));
      expect(statements).toBe(0);
    });

    describe('agreements on separate Git branches (#1122)', () => {
      const start = async (waiting?: string) => {
        const setup = await connected({ [path]: INTRO });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        const { id, projectId } = await pageAt(setup, 'intro');
        if (waiting) await pages.updatePage(projectId, id, { content: waiting });
        const push = await commit(setup);
        expect(push.status).toBe('SUCCEEDED');
        return { setup, id, projectId, connectionId: push.connectionId };
      };
      const agreement = (connectionId: string, branch: string) =>
        db.prisma.gitBranchAgreement.findUnique({ where: { connectionId_branch_path: { connectionId, branch, path } } });
      const changed = mdx('Intro', 'Changed upstream');
      const pending = 'Waiting for review';

      const head = 'nibleaf/docs';
      describe('base-only files after reconnect', () => {
        const renamed = 'docs/start.mdx';
        const removed = { status: 'removed', filename: path, sha: blobSha(INTRO) };
        const rename = { status: 'renamed', filename: renamed, previous_filename: path, sha: blobSha(INTRO), deletions: 0, additions: 0, changes: 0 };
        const compared = (files: unknown[]) => remote.compare.mockImplementation(async () => Response.json({ files }));
        const reconnect = async (move = false) => {
          const setup = await connected({ [path]: INTRO });
          await importDocs(setup);
          const { id, projectId } = await pageAt(setup, 'intro');
          if (move) await db.prisma.page.update({ where: { id }, data: { slug: 'start', path: 'start' } });
          else await trash.deletePage(projectId, id);
          expect(await commit(setup)).toMatchObject({ status: 'SUCCEEDED' });
          expect(filesOn(head).has(path)).toBe(false);
          await workflow.disconnectGitHub(projectId, 'synthetic');
          await connect(setup);
          return { setup, id, sha: remote.repository?.heads.get(head) };
        };

        it.each([false, true])('keeps a clean removal across another sync and push (rename: %s)', async (move) => {
          const { setup, id, sha } = await reconnect(move);
          compared([move ? rename : removed]);
          for (let i = 0; i < 2; i++) expect((await importDocs(setup)).status).toBe('SUCCEEDED');
          expect(await pagesOf(setup)).toEqual(move ? ['start'] : []);
          expect((await commit(setup)).status).toBe('SUCCEEDED');
          expect(filesOn(head).has(path)).toBe(false);
          if (move) {
            expect((await pageAt(setup, 'start')).id).toBe(id);
            expect(filesOn(head).get(renamed)).toBe(INTRO);
          }
          expect(remote.compare).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`/compare/main-0...${sha}?`));
        });

        it('locks the connection before recording a conflict after comparison', async () => {
          const { setup } = await reconnect();
          const operation = await workflow.queueGitOperation(setup.project.id, 'synthetic', {
            kind: 'PULL',
            sourceRef: 'main',
            idempotencyKey: randomUUID(),
          });
          let sync: Promise<void> | undefined;
          try {
            await db.prisma.$transaction(
              async (tx) => {
                remote.compare.mockImplementationOnce(async () => {
                  await tx.$queryRaw`SELECT id FROM git_sync_operation WHERE id = ${operation.id} FOR UPDATE`;
                  return Response.json({}, { status: 404 });
                });
                sync = workflow.processGitOperation(operation.id);
                await expectConnectionLocked(tx, operation.connectionId);
              },
              { timeout: 15_000 },
            );
          } finally {
            await sync;
          }
          expect(await db.prisma.gitSyncOperation.findUnique({ where: { id: operation.id } })).toMatchObject({ status: 'CONFLICT' });
        });

        it('imports an upstream addition alongside a clean removal in one comparison', async () => {
          const { setup } = await reconnect();
          commitTo('main', { 'docs/new.mdx': mdx('New', 'Upstream') });
          compared([removed]);
          expect((await importDocs(setup)).status).toBe('SUCCEEDED');
          expect(await pagesOf(setup)).toEqual(['new']);
          expect((await commit(setup)).status).toBe('SUCCEEDED');
          expect(filesOn(head).has(path)).toBe(false);
          expect(filesOn(head).get('docs/new.mdx')).toBe(mdx('New', 'Upstream'));
          expect(remote.compare).toHaveBeenCalledTimes(1);
        });

        it.each([
          'changed base',
          'changed rename base',
          'absent provider method',
          'edited rename',
          'missing sha',
          'limit',
          'malformed',
          'failure',
          'no head',
          'same head',
        ])('asks before restoring an uncertain removal (%s)', async (kind) => {
          const { setup } = await reconnect(kind.includes('rename'));
          if (kind.startsWith('changed')) commitTo('main', { [path]: changed });
          remote.noCompare = kind === 'absent provider method';
          const skip = kind === 'no head' || kind === 'same head';
          if (skip)
            await db.prisma.gitConnection.update({
              where: { projectId: setup.project.id },
              data: { remoteHeadSha: kind === 'no head' ? null : 'main-0' },
            });
          if (kind === 'failure') remote.compare.mockImplementation(async () => Response.json({}, { status: 404 }));
          else if (kind === 'limit') compared(Array.from({ length: 300 }, (_, index) => ({ status: 'added', filename: String(index) })));
          else if (kind === 'malformed') compared([{}]);
          else if (kind === 'missing sha') compared([{ ...removed, sha: undefined }]);
          else if (kind === 'changed rename base') compared([rename]);
          else if (kind === 'edited rename') compared([{ ...rename, changes: 1 }]);
          else compared([removed]);
          const asked = await importDocs(setup);
          expect(asked).toMatchObject({
            status: 'CONFLICT',
            conflicts: [{ path, oursContent: null, theirsContent: kind.startsWith('changed') ? changed : INTRO }],
          });
          expect(remote.compare).toHaveBeenCalledTimes(skip || remote.noCompare ? 0 : 1);
          await answer(setup, asked, 'OURS');
          expect((await importDocs(setup)).status).toBe('SUCCEEDED');
          expect((await commit(setup)).status).toBe('SUCCEEDED');
          expect(filesOn(head).has(path)).toBe(false);
          expect(await pagesOf(setup)).not.toContain('intro');
        });

        it('keeps an explicit restoration when a failed comparison recovers before the answer', async () => {
          const { setup } = await reconnect();
          remote.compare.mockResolvedValueOnce(Response.json({}, { status: 404 }));
          const asked = await importDocs(setup);
          expect(asked.status).toBe('CONFLICT');
          compared([removed]);
          await answer(setup, asked, 'THEIRS');
          expect(await pagesOf(setup)).toEqual(['intro']);
          expect((await commit(setup)).status).toBe('SUCCEEDED');
          expect(filesOn(head).get(path)).toBe(INTRO);
        });

        it('uses the pinned branch before a later head sync restores the page', async () => {
          const { setup, sha } = await reconnect();
          commitTo(head, { [path]: changed });
          compared([removed]);
          expect((await importDocs(setup)).status).toBe('SUCCEEDED');
          expect(remote.compare).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`/compare/main-0...${sha}?`));
          expect(await pagesOf(setup)).toEqual([]);
          expect(filesOn(head).get(path)).toBe(changed);
          expect((await run(setup, { sourceRef: head })).status).toBe('SUCCEEDED');
          expect(content.serializeGitPage(await pageAt(setup, 'intro'))).toBe(changed);
          expect((await commit(setup)).status).toBe('SUCCEEDED');
          expect(filesOn(head).get(path)).toBe(changed);
        });

        it('does not compare a fork pull against our head', async () => {
          const { setup } = await reconnect();
          await run(setup, { sourceRef: 'feature', pullRequestNumber: 2, sourceSha: 'main-0', sourceRepository: 'fork/docs' });
          expect(remote.compare).not.toHaveBeenCalled();
        });

        it.each(['release-2', 'release'])('imports an unrelated upstream Markdown file beside %s without touching the draft', async (slug) => {
          const setup = await connected({});
          const page = await setup.createPage({ title: 'Release 2', slug, content: pending });
          await commit(setup);
          await workflow.disconnectGitHub(setup.project.id, 'synthetic');
          await connect(setup);
          commitTo('main', { 'docs/release.md': INTRO });
          compared([]);
          expect((await importDocs(setup)).status).toBe('SUCCEEDED');
          expect(remote.compare).toHaveBeenCalledTimes(1);
          expect(await pageAt(setup, slug)).toMatchObject({ id: page.id, content: pending });
          const other = slug === 'release' ? 'release-2' : 'release';
          expect((await pageAt(setup, other)).content).toContain('Hello');
          expect((await commit(setup)).status).toBe('SUCCEEDED');
          expect(filesOn(head).get(`docs/${slug}.mdx`)).toContain(pending);
          expect(filesOn(head).get('docs/release.md')).toContain('Hello');
        });

        it('leaves a linked draft at the old address alone when Markdown moved elsewhere', async () => {
          const file = 'docs/guide.md';
          const setup = await connected({ [file]: INTRO });
          await importDocs(setup);
          const { id, projectId } = await pageAt(setup, 'guide');
          await db.prisma.page.update({ where: { id }, data: { slug: 'start', path: 'start' } });
          const other = await setup.createPage({ title: 'Guide', slug: 'guide', content: pending });
          expect((await commit(setup)).status).toBe('SUCCEEDED');
          await workflow.disconnectGitHub(projectId, 'synthetic');
          await connect(setup);
          compared([{ ...rename, previous_filename: file }]);
          expect((await importDocs(setup)).status).toBe('SUCCEEDED');
          expect(await pageAt(setup, 'guide')).toMatchObject({ id: other.id, content: pending });
          expect((await pageAt(setup, 'start')).id).toBe(id);
          expect(await pagesOf(setup)).toEqual(['guide', 'start']);
        });

        it.each([false, true])('rechecks the linked draft choice when comparison recovers (edited: %s)', async (edited) => {
          const file = 'docs/guide.md';
          const setup = await connected({});
          const page = await setup.createPage({ title: 'Guide', slug: 'guide', content: pending });
          await commit(setup);
          await workflow.disconnectGitHub(setup.project.id, 'synthetic');
          await connect(setup);
          commitTo('main', { [file]: INTRO });
          remote.compare.mockResolvedValueOnce(Response.json({}, { status: 404 }));
          const asked = await importDocs(setup);
          expect(asked.conflicts).toMatchObject([{ path: file, oursContent: mdx('Guide', pending), theirsContent: INTRO }]);
          compared([]);
          if (edited) {
            await pages.updatePage(setup.project.id, page.id, { content: 'Revised' });
            await workflow.resolveGitConflict(setup.project.id, asked.conflicts[0]?.id ?? '', 'synthetic', 'OURS');
            await workflow.processGitOperation(asked.id);
            expect(await db.prisma.gitConflict.findMany({ where: { operationId: asked.id } })).toMatchObject([
              { status: 'OPEN', oursContent: mdx('Guide', 'Revised'), theirsContent: INTRO },
            ]);
          } else await answer(setup, asked, 'OURS');
          expect(await pagesOf(setup)).toEqual(['guide']);
          expect(await pageAt(setup, 'guide')).toMatchObject({ id: page.id, content: edited ? 'Revised' : pending });
        });

        it('does not guess that an unoccupied address caused a numbered page when comparison fails', async () => {
          const setup = await connected({});
          const page = await setup.createPage({ title: 'Release 2', slug: 'release-2', content: pending });
          await commit(setup);
          await workflow.disconnectGitHub(setup.project.id, 'synthetic');
          await connect(setup);
          commitTo('main', { 'docs/release.md': INTRO });
          remote.noCompare = true;
          const asked = await importDocs(setup);
          expect(asked.conflicts).toMatchObject([{ path: 'docs/release.md', oursContent: null }]);
          await answer(setup, asked, 'THEIRS');
          expect(await pageAt(setup, 'release-2')).toMatchObject({ id: page.id, content: pending });
          expect(await pagesOf(setup)).toEqual(['release', 'release-2']);
        });

        it('never links two paths to the same generated draft on comparison failure', async () => {
          const setup = await connected({});
          await setup.createPage({ title: 'Guide', slug: 'guide', content: pending });
          await commit(setup);
          await workflow.disconnectGitHub(setup.project.id, 'synthetic');
          await connect(setup);
          commitTo('main', { 'docs/guide.md': INTRO, 'docs/guide/index.md': changed });
          remote.noCompare = true;
          const asked = await importDocs(setup);
          expect(asked.conflicts).toMatchObject([{ oursContent: null }, { oursContent: null }]);
        });

        it.each([true, false])('handles a failed comparison on first connect (empty: %s)', async (empty) => {
          const setup = await fixture();
          if (!empty) await setup.createPage({ title: 'Other', slug: 'other', content: pending });
          repository({});
          remote.repository?.heads.set(head, 'main-0');
          commitTo('main', { [path]: INTRO });
          await connect(setup);
          remote.compare.mockResolvedValueOnce(Response.json({}, { status: 404 }));
          const operation = await importDocs(setup);
          expect(operation.status).toBe(empty ? 'SUCCEEDED' : 'CONFLICT');
          expect(await pagesOf(setup)).toEqual(empty ? ['intro'] : ['other']);
        });

        it('does not treat a previous head sync and last-page deletion as an empty first import', async () => {
          const setup = await fixture();
          repository({ [path]: INTRO });
          remote.repository?.heads.set(head, 'main-0');
          commitTo(head, { [path]: changed });
          await connect(setup);
          await run(setup, { sourceRef: head });
          await trash.deletePage(setup.project.id, (await pageAt(setup, 'intro')).id);
          await commit(setup);
          remote.noCompare = true;
          expect((await importDocs(setup)).status).toBe('CONFLICT');
          expect(await pagesOf(setup)).toEqual([]);
        });

        it('offers the real draft of an edited rename when the MDX changed before reconnect', async () => {
          const file = 'docs/guide.md';
          const setup = await connected({ [file]: INTRO });
          await importDocs(setup);
          const { id, projectId } = await pageAt(setup, 'guide');
          await legacyPush(setup);
          await pages.updatePage(projectId, id, { content: pending });
          commitTo(head, { 'docs/guide.mdx': changed });
          await workflow.disconnectGitHub(projectId, 'synthetic');
          await connect(setup);
          compared([{ ...rename, previous_filename: file, filename: 'docs/guide.mdx', sha: blobSha(changed), changes: 2 }]);
          const asked = await importDocs(setup);
          expect(asked.conflicts).toMatchObject([{ path: file, oursContent: mdx('Intro', pending), theirsContent: INTRO }]);
          await answer(setup, asked, 'THEIRS');
          expect(await pagesOf(setup)).toEqual(['guide']);
          expect(await pageAt(setup, 'guide')).toMatchObject({ id, content: '\nHello' });
        });

        it.each(['OURS', 'THEIRS', 'CUSTOM'] as const)('shows the linked MDX draft and keeps one page after choosing %s', async (choice) => {
          const file = 'docs/guide.md';
          const setup = await connected({ [file]: INTRO });
          await importDocs(setup);
          const { id, projectId } = await pageAt(setup, 'guide');
          await pages.updatePage(projectId, id, { content: pending });
          await legacyPush(setup);
          await workflow.disconnectGitHub(projectId, 'synthetic');
          await connect(setup);
          compared([{ ...removed, filename: file }]);
          const asked = await importDocs(setup);
          expect(asked).toMatchObject({ status: 'CONFLICT', conflicts: [{ path: file, oursContent: mdx('Intro', pending), theirsContent: INTRO }] });
          expect(remote.compare).toHaveBeenCalledTimes(1);
          if (choice === 'CUSTOM') {
            await workflow.resolveGitConflict(projectId, asked.conflicts[0]?.id ?? '', 'synthetic', choice, mdx('Intro', 'Combined'));
            await workflow.processGitOperation(asked.id);
          } else await answer(setup, asked, choice);
          expect((await importDocs(setup)).status).toBe('SUCCEEDED');
          expect((await commit(setup)).status).toBe('SUCCEEDED');
          expect(await pagesOf(setup)).toEqual(['guide']);
          expect((await pageAt(setup, 'guide')).id).toBe(id);
          expect(filesOn(head).has(file)).toBe(false);
          expect(filesOn(head).get('docs/guide.mdx')).toBe(
            choice === 'CUSTOM' ? mdx('Intro', 'Combined') : choice === 'OURS' ? mdx('Intro', pending) : INTRO,
          );
        });
      });

      const reconnectPending = async () => {
        const { setup, projectId, id } = await start(pending);
        await workflow.disconnectGitHub(projectId, 'synthetic');
        await connect(setup);
        return { setup, projectId, id };
      };

      it.each(['OURS', 'THEIRS'] as const)('asks about an edit awaiting review after reconnect and pushes the choice (%s)', async (choice) => {
        const { setup, id } = await reconnectPending();
        const draft = mdx('Intro', pending);
        expect(filesOn(head).get(path)).toBe(draft);
        const asked = await importDocs(setup);
        expect(asked).toMatchObject({ status: 'CONFLICT', conflicts: [{ path, oursContent: draft, theirsContent: INTRO }] });
        expect(await pageAt(setup, 'intro')).toMatchObject({ id, content: pending });
        await answer(setup, asked, choice);
        expect(await agreement(asked.connectionId, 'main')).toMatchObject({ content: INTRO, deleted: false });
        const expected = choice === 'OURS' ? draft : INTRO;
        expect(content.serializeGitPage(await pageAt(setup, 'intro'))).toBe(expected);
        expect((await commit(setup)).status).toBe('SUCCEEDED');
        expect(filesOn(head).get(path)).toBe(expected);
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect(content.serializeGitPage(await pageAt(setup, 'intro'))).toBe(expected);
      });

      it('asks about a restored draft after reconnect and a push that deleted the PR file', async () => {
        const { setup, projectId, id } = await reconnectPending();
        const { trashId } = await trash.deletePage(projectId, id);
        expect((await commit(setup)).status).toBe('SUCCEEDED');
        expect(filesOn(head).has(path)).toBe(false);
        await trash.restorePageTrashItem(projectId, trashId);
        expect(await importDocs(setup)).toMatchObject({ status: 'CONFLICT', conflicts: [{ path, theirsContent: INTRO }] });
        expect(await pageAt(setup, 'intro')).toMatchObject({ id, content: pending });
      });

      it('asks on the first base sync after reconnect even if a push ran first', async () => {
        const { setup } = await reconnectPending();
        expect((await commit(setup)).status).toBe('SUCCEEDED');
        expect(await importDocs(setup)).toMatchObject({ status: 'CONFLICT', conflicts: [{ path, theirsContent: INTRO }] });
        expect((await pageAt(setup, 'intro')).content).toBe(pending);
      });

      it('offers the draft edited after reconnect on the first base sync', async () => {
        const { setup, projectId, id } = await reconnectPending();
        await pages.updatePage(projectId, id, { content: 'Still editing' });
        const asked = await importDocs(setup);
        expect(asked).toMatchObject({ status: 'CONFLICT', conflicts: [{ path, oursContent: mdx('Intro', 'Still editing'), theirsContent: INTRO }] });
        await answer(setup, asked, 'OURS');
        expect((await pageAt(setup, 'intro')).content).toBe('Still editing');
      });

      it('honors Delete file after reconnect through a push and another base sync', async () => {
        const { setup, projectId, id } = await reconnectPending();
        const asked = await importDocs(setup);
        expect(asked).toMatchObject({ status: 'CONFLICT', conflicts: [{ path }] });
        await workflow.resolveGitConflict(projectId, asked.conflicts[0]?.id ?? '', 'synthetic', 'CUSTOM', null);
        await workflow.processGitOperation(asked.id);
        expect(await pagesOf(setup)).toEqual([]);
        expect((await commit(setup)).status).toBe('SUCCEEDED');
        expect(filesOn(head).has(path)).toBe(false);
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect(await pagesOf(setup)).toEqual([]);
        expect(await trash.listPageTrash(projectId)).toMatchObject([{ rootPageId: id }]);
      });

      it('imports a later base edit when both branches shared a commit at reconnect', async () => {
        const { setup, projectId, id } = await start();
        await workflow.disconnectGitHub(projectId, 'synthetic');
        remote.repository?.heads.set(head, 'main-0');
        await connect(setup);
        commitTo('main', { [path]: changed });
        expect(await importDocs(setup)).toMatchObject({ status: 'SUCCEEDED', conflicts: [] });
        expect(await pageAt(setup, 'intro')).toMatchObject({ id, content: '\nChanged upstream' });
      });

      it('keeps the pending edit after reconnect when the file disappeared from main', async () => {
        const { setup, projectId, id } = await start(pending);
        await workflow.disconnectGitHub(projectId, 'synthetic');
        commitTo('main', { [path]: null });
        await connect(setup);
        expect(await importDocs(setup)).toMatchObject({ status: 'SUCCEEDED', changedFiles: [] });
        expect(await pageAt(setup, 'intro')).toMatchObject({ id, content: pending });
      });

      it('does not ask about header formatting alone after reconnect', async () => {
        const { setup, projectId } = await start();
        await workflow.disconnectGitHub(projectId, 'synthetic');
        commitTo(head, { [path]: INTRO.replace('"Intro"', "'Intro'") });
        commitTo('main', { [path]: INTRO.replace('"Intro"', 'Intro') });
        await connect(setup);
        expect(await importDocs(setup)).toMatchObject({ status: 'SUCCEEDED', conflicts: [] });
        expect(content.serializeGitPage(await pageAt(setup, 'intro'))).toBe(INTRO);
      });

      it('shows every differing file after reconnect and waits for the last choice', async () => {
        const paths = Array.from({ length: 30 }, (_, i) => `docs/page-${i}.mdx`).sort();
        const setup = await connected(Object.fromEntries(paths.map((file) => [file, INTRO])));
        await importDocs(setup);
        await commit(setup);
        await workflow.disconnectGitHub(setup.project.id, 'synthetic');
        commitTo('main', Object.fromEntries(paths.map((file) => [file, changed])));
        await connect(setup);
        const asked = await importDocs(setup);
        expect(asked.status).toBe('CONFLICT');
        const status = async () => (await workflow.getGitWorkspaceStatus(setup.project.id))?.operations.find((op) => op.id === asked.id);
        expect((await status())?.conflicts.map((file) => file.path)).toEqual(paths);
        for (const conflict of asked.conflicts.slice(1)) {
          await workflow.resolveGitConflict(setup.project.id, conflict.id, 'synthetic', 'THEIRS');
        }
        expect((await status())?.status).toBe('CONFLICT');
        expect((await pageAt(setup, 'page-0')).content).toBe('\nHello');
        await answer(setup, asked, 'THEIRS');
        expect(await db.prisma.page.count({ where: { projectId: setup.project.id, content: '\nChanged upstream' } })).toBe(30);
      }, 60_000);

      const remove = async (setup: Fixture) => {
        commitTo('main', { [path]: null });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect(await pagesOf(setup)).toEqual([]);
      };
      const stale = (connectionId: string, content: string | null, branch = 'main') =>
        db.prisma.gitBranchAgreement.update({
          where: { connectionId_branch_path: { connectionId, branch, path } },
          data: { content, deleted: content === null },
        });
      const pushed = async (setup: Fixture, id: string) => {
        const result = await commit(setup);
        expect(result).toMatchObject({ status: 'SUCCEEDED', conflicts: [] });
        expect((await pageAt(setup, 'intro')).id).toBe(id);
        expect(filesOn(head).get(path)).toBe(INTRO);
        expect(await agreement(result.connectionId, head)).toMatchObject({ content: INTRO, deleted: false });
      };

      it('pushes a restored page immediately after both branches deleted the file', async () => {
        const { setup, id, projectId } = await start();
        commitTo(head, { [path]: null });
        await remove(setup);
        const [item] = await trash.listPageTrash(projectId);
        await trash.restorePageTrashItem(projectId, item?.id ?? '');
        await pushed(setup, id);
        expect(await trash.listPageTrash(projectId)).toEqual([]);
      });

      it('keeps the same page when Git moves it back to a path with stale PR text', async () => {
        const { setup, id, projectId, connectionId } = await start();
        const moved = 'docs/start.mdx';
        commitTo('main', { [path]: null, [moved]: INTRO });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect((await pageAt(setup, 'start')).id).toBe(id);
        expect((await commit(setup)).status).toBe('SUCCEEDED');
        expect(filesOn(head).has(path)).toBe(false);
        expect(filesOn(head).get(moved)).toBe(INTRO);
        expect(await db.prisma.gitFileState.findUnique({ where: { connectionId_path: { connectionId, path } } })).toBeNull();
        await stale(connectionId, INTRO, head);
        commitTo('main', { [path]: INTRO, [moved]: null });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect((await pageAt(setup, 'intro')).id).toBe(id);
        await pushed(setup, id);
        expect(filesOn(head).has(moved)).toBe(false);
        expect(await pagesOf(setup)).toEqual(['intro']);
        expect(await trash.listPageTrash(projectId)).toEqual([]);
        expect(await db.prisma.gitFileState.findMany({ where: { connectionId, pageId: id } })).toMatchObject([{ path }]);
      });

      it('refreshes vanished paths when rebuilding a deleted PR branch', async () => {
        const { setup, projectId, connectionId } = await start();
        remote.repository?.heads.delete(head);
        await remove(setup);
        await setup.createPage({ title: 'Another', slug: 'another' });
        expect((await commit(setup)).status).toBe('SUCCEEDED');
        expect(filesOn(head).has(path)).toBe(false);
        expect(await agreement(connectionId, head)).toMatchObject({ deleted: true, content: null });
        commitTo('main', { [path]: INTRO });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        await pushed(setup, (await pageAt(setup, 'intro')).id);
        expect(await trash.listPageTrash(projectId)).toHaveLength(1);
      });

      it.each(['head', 'both'])('keeps a base deletion after clearing %s agreements', async (kind) => {
        const { setup, projectId, connectionId, id } = await start();
        await db.prisma.gitBranchAgreement.deleteMany({ where: { connectionId, ...(kind === 'head' && { branch: head }) } });
        await remove(setup);
        expect((await commit(setup)).status).toBe('SUCCEEDED');
        expect(await pagesOf(setup)).toEqual([]);
        expect(filesOn(head).has(path)).toBe(false);
        expect(await trash.listPageTrash(projectId)).toMatchObject([{ rootPageId: id }]);
        expect(await agreement(connectionId, head)).toMatchObject({ deleted: true });
      });

      it('keeps restored text when the older server imported a newer base and pushed the restored text', async () => {
        const { setup, projectId, id, connectionId } = await start();
        commitTo('main', { [path]: changed });
        await importDocs(setup);
        await pages.updatePage(projectId, id, { content: '\nHello' });
        await commit(setup);
        await stale(connectionId, INTRO);
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect((await pageAt(setup, 'intro')).content).toBe('\nHello');
        expect(await agreement(connectionId, 'main')).toMatchObject({ content: changed });
        await pushed(setup, id);
      });

      it('preserves a new draft with the same bytes as a stale row for a deleted file', async () => {
        const { setup, projectId, connectionId } = await start();
        await remove(setup);
        await commit(setup);
        await stale(connectionId, INTRO, head);
        const created = await setup.createPage({ title: 'Intro', slug: 'intro', content: '\nHello' });
        await pushed(setup, created.id);
        expect(await trash.listPageTrash(projectId)).toHaveLength(1);
      });

      it('imports a revert even if older cached bytes equal the reverted file', async () => {
        const { setup, connectionId } = await start();
        commitTo('main', { [path]: changed });
        await importDocs(setup);
        await stale(connectionId, INTRO);
        commitTo('main', { [path]: INTRO });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect((await pageAt(setup, 'intro')).content).toBe('\nHello');
        expect((await commit(setup)).status).toBe('SUCCEEDED');
        expect(filesOn(head).get(path)).toBe(INTRO);
      });

      it('honors a new Git deletion despite a stale deletion marker', async () => {
        const { setup, projectId, connectionId, id } = await start();
        await stale(connectionId, null);
        await remove(setup);
        expect((await commit(setup)).status).toBe('SUCCEEDED');
        expect(filesOn(head).has(path)).toBe(false);
        expect(await trash.listPageTrash(projectId)).toMatchObject([{ rootPageId: id }]);
      });

      it('asks about a local deletion and an upstream edit despite a stale marker', async () => {
        const { setup, projectId, connectionId, id } = await start();
        await stale(connectionId, null);
        await trash.deletePage(projectId, id);
        commitTo('main', { [path]: changed });
        const result = await importDocs(setup);
        expect(result).toMatchObject({ status: 'CONFLICT', conflicts: [{ path, baseContent: INTRO, oursContent: null, theirsContent: changed }] });
        expect(await pagesOf(setup)).toEqual([]);
        expect(await trash.listPageTrash(projectId)).toMatchObject([{ rootPageId: id }]);
      });

      it('asks before importing an old file from a first PR after main deleted the page', async () => {
        const { setup, projectId, id } = await start();
        remote.repository?.heads.set('feature', 'main-0');
        await remove(setup);
        const result = await run(setup, { sourceRef: 'feature', pullRequestNumber: 2 });
        expect(result).toMatchObject({ status: 'CONFLICT', conflicts: [{ path, status: 'OPEN' }] });
        expect(await pagesOf(setup)).toEqual([]);
        expect(await trash.listPageTrash(projectId)).toMatchObject([{ rootPageId: id }]);
      });

      it('keeps a pending edit on the first read of another PR with unchanged text', async () => {
        const { setup } = await start(pending);
        remote.repository?.heads.set('feature', 'main-0');
        const result = await run(setup, { sourceRef: 'feature', pullRequestNumber: 2 });
        expect(result).toMatchObject({ status: 'SUCCEEDED', conflicts: [] });
        expect((await pageAt(setup, 'intro')).content).toBe(pending);
      });

      it('keeps a deletion after closing the PR and dropping its stored text', async () => {
        const { setup, connectionId, id, projectId } = await start();
        remote.pullState = 'closed';
        try {
          expect((await run(setup, { sourceRef: head, pullRequestNumber: 1 })).status).toBe('SUCCEEDED');
          expect(await agreement(connectionId, head)).toBeNull();
          expect(await agreement(connectionId, 'main')).toMatchObject({ content: INTRO });
          await remove(setup);
          expect((await run(setup, { kind: 'PUSH', commitMessage: 'Delete', authorName: 'Author', authorEmail: 'author@example.com' })).status).toBe(
            'SUCCEEDED',
          );
          expect(await agreement(connectionId, head)).toBeNull();
          expect(filesOn(head).has(path)).toBe(false);
          expect(await pagesOf(setup)).toEqual([]);
          expect(await trash.listPageTrash(projectId)).toMatchObject([{ rootPageId: id }]);
        } finally {
          remote.pullState = 'open';
        }
      });

      it('leaves an absent PR branch unrecorded on a no-op first push', async () => {
        const { setup, connectionId } = await start();
        commitTo('main', Object.fromEntries(filesOn(head)));
        await importDocs(setup);
        remote.repository?.heads.delete(head);
        await db.prisma.gitBranchAgreement.deleteMany({ where: { connectionId, branch: head } });
        const push = await run(setup, { kind: 'PUSH', commitMessage: 'No changes', authorName: 'Author', authorEmail: 'author@example.com' });
        expect(push.status).toBe('SUCCEEDED');
        expect(remote.repository?.heads.has(head)).toBe(false);
        expect(await agreement(connectionId, head)).toBeNull();
      });

      it('retries a transient error fetching previous file contents without saving an answer', async () => {
        const { setup, connectionId, projectId } = await start(pending);
        await db.prisma.gitBranchAgreement.deleteMany({ where: { connectionId } });
        commitTo('main', { [path]: changed });
        remote.timeoutRef = 'main-0';
        await expect(importDocs(setup)).rejects.toThrow();
        const failed = await db.prisma.gitSyncOperation.findFirstOrThrow({ where: { connectionId, status: 'FAILED' }, include: { conflicts: true } });
        expect(failed).toMatchObject({ error: 'git:timeout', conflicts: [] });
        expect(await agreement(connectionId, 'main')).toBeNull();
        expect((await pageAt(setup, 'intro')).content).toBe(pending);
        expect(await trash.listPageTrash(projectId)).toEqual([]);
        expect(filesOn(head).get(path)).toContain(pending);
        remote.timeoutRef = '';
        expect((await importDocs(setup)).status).toBe('CONFLICT');
      });

      it.each([undefined, 'another/docs'])('does not store a fork under a local branch of the same name (source %s)', async (sourceRepository) => {
        const { setup, connectionId } = await start();
        remote.repository?.heads.set('feature', 'main-0');
        commitTo('feature', { [path]: changed });
        const sourceSha = remote.repository?.heads.get('feature');
        const result = await run(setup, { sourceRef: 'feature', sourceSha, sourceRepository, pullRequestNumber: 2 });
        expect(result.status).toBe('SUCCEEDED');
        expect(await agreement(connectionId, 'feature')).toBeNull();
      });

      it.each(['modified', 'deleted', 'oversized'])('asks before replacing a pending edit (%s)', async (kind) => {
        const waiting = kind === 'oversized' ? 'x'.repeat(600_000) : pending;
        const { setup, id, projectId, connectionId } = await start(waiting);
        const theirs = kind === 'deleted' ? null : changed;
        const head = filesOn('nibleaf/docs').get(path);
        commitTo('main', { [path]: theirs });
        const result = await importDocs(setup);
        expect(result.status).toBe('CONFLICT');
        expect(result.conflicts).toMatchObject([{ path, status: 'OPEN', baseContent: INTRO, oursContent: head, theirsContent: theirs }]);
        expect((await pageAt(setup, 'intro')).id).toBe(id);
        expect((await pageAt(setup, 'intro')).content === waiting).toBe(true);
        expect(filesOn('nibleaf/docs').get(path) === head).toBe(true);
        expect(await trash.listPageTrash(projectId)).toEqual([]);
        expect(await agreement(connectionId, 'main')).toMatchObject({ content: INTRO });
      });

      it('retains the deletion when pushing after accepting a conflicting deletion', async () => {
        const { setup, id, projectId } = await start(pending);
        commitTo('main', { [path]: null });
        const asked = await importDocs(setup);
        expect(asked.status).toBe('CONFLICT');
        await answer(setup, asked, 'THEIRS');
        expect((await commit(setup)).status).toBe('SUCCEEDED');
        expect(await pagesOf(setup)).toEqual([]);
        expect(filesOn('nibleaf/docs').has(path)).toBe(false);
        expect(await trash.listPageTrash(projectId)).toMatchObject([{ rootPageId: id }]);
      });

      it('does not recreate a deleted page from the unchanged PR branch', async () => {
        const { setup, id, projectId, connectionId } = await start();
        commitTo('main', { [path]: null });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect(await pagesOf(setup)).toEqual([]);
        expect((await commit(setup)).status).toBe('SUCCEEDED');
        expect(await pagesOf(setup)).toEqual([]);
        expect(await trash.listPageTrash(projectId)).toMatchObject([{ rootPageId: id }]);
        for (const branch of ['main', 'nibleaf/docs']) expect(await agreement(connectionId, branch)).toMatchObject({ deleted: true, content: null });
      });

      it('advances the base only after an answer and leaves that answer in the draft on retry', async () => {
        const { setup, connectionId } = await start(pending);
        commitTo('main', { [path]: changed });
        const asked = await importDocs(setup);
        expect(asked.status).toBe('CONFLICT');
        await answer(setup, asked, 'OURS');
        expect(await agreement(connectionId, 'main')).toMatchObject({ content: changed });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect((await pageAt(setup, 'intro')).content).toBe(pending);
        expect((await commit(setup)).status).toBe('SUCCEEDED');
        expect(filesOn('nibleaf/docs').get(path)).toContain(pending);
      });

      it('records a merged PR without replacing a newer draft', async () => {
        const { setup, id, projectId, connectionId } = await start(pending);
        commitTo('main', Object.fromEntries(filesOn('nibleaf/docs')));
        await pages.updatePage(projectId, id, { content: 'Next edit' });
        expect((await importDocs(setup)).status).toBe('SUCCEEDED');
        expect((await pageAt(setup, 'intro')).content).toBe('Next edit');
        expect(await agreement(connectionId, 'main')).toMatchObject({ content: filesOn('main').get(path) });
        expect((await commit(setup)).status).toBe('SUCCEEDED');
        commitTo('main', { [path]: changed });
        expect((await importDocs(setup)).status).toBe('CONFLICT');
      });

      it.each([true, false])('checks an older connection against its previous commit (available: %s)', async (available) => {
        const { setup, connectionId } = await start(pending);
        await db.prisma.gitBranchAgreement.deleteMany({ where: { connectionId } });
        remote.versionsUnavailable = !available;
        commitTo('main', { [path]: changed });
        const result = await importDocs(setup);
        expect(result.status).toBe('CONFLICT');
        expect(result.conflicts).toMatchObject([{ path, status: 'OPEN', theirsContent: changed }]);
        if (available) expect(result.conflicts[0]?.baseContent).toBe(INTRO);
        expect((await pageAt(setup, 'intro')).content).toBe(pending);
      });

      it('asks when a legacy connection has no record of which revision it read', async () => {
        const { setup, connectionId } = await start(pending);
        await db.prisma.gitBranchAgreement.deleteMany({ where: { connectionId } });
        await db.prisma.gitAuditEvent.deleteMany({ where: { connectionId } });
        await db.prisma.gitSyncOperation.deleteMany({ where: { connectionId } });
        commitTo('main', { [path]: changed });
        const result = await importDocs(setup);
        expect(result.status).toBe('CONFLICT');
        expect(result.conflicts).toContainEqual(expect.objectContaining({ path, status: 'OPEN' }));
        expect((await pageAt(setup, 'intro')).content).toBe(pending);
      });

      describe('changing PR settings and preserving unsynced files', () => {
        const push = (setup: Fixture) =>
          run(setup, { kind: 'PUSH', commitMessage: 'Update', authorName: 'Writer', authorEmail: 'writer@example.com' });
        const switched = 'new-branch';
        const checkEdit = async (setup: Fixture, method: string, branch = switched) => {
          if (method === 'sync') expect((await importDocs(setup)).status).toBe('SUCCEEDED');
          expect((await push(setup)).status).toBe('SUCCEEDED');
          expect((await pageAt(setup, 'intro')).content).toContain('Changed upstream');
          expect(filesOn(branch).get(path)).toBe(changed);
        };

        it.each(['push', 'sync'])('protects an unseen edit on main after switching to a missing branch (%s)', async (method) => {
          const { setup } = await start();
          commitTo('main', { [path]: changed });
          await connect(setup, switched);
          await checkEdit(setup, method);
        });

        it.each(['push', 'sync'])('protects an upstream edit after local deletion and switching branches (%s)', async (method) => {
          const { setup, id, projectId } = await start();
          await trash.deletePage(projectId, id);
          commitTo('main', { [path]: changed });
          await connect(setup, switched);
          const result = await (method === 'push' ? push(setup) : importDocs(setup));
          expect(result).toMatchObject({ status: 'CONFLICT', conflicts: [{ path, oursContent: null, theirsContent: changed }] });
          expect(remote.repository?.heads.has(switched)).toBe(false);
          expect(await trash.listPageTrash(projectId)).toMatchObject([{ rootPageId: id }]);
        });

        it.each(['push', 'sync'])('imports a re-added file after switching PR branches (%s)', async (method) => {
          const { setup } = await start();
          await remove(setup);
          commitTo('main', { [path]: changed });
          await connect(setup, switched);
          await checkEdit(setup, method);
        });

        it.each(['push', 'sync'])('protects a reviewer edit after switching away and back (%s)', async (method) => {
          const { setup } = await start();
          await connect(setup, switched);
          commitTo(head, { [path]: changed });
          await connect(setup, head);
          if (method === 'push') expect(await push(setup)).toMatchObject({ status: 'CONFLICT', conflicts: [{ path, theirsContent: changed }] });
          else await checkEdit(setup, method, head);
          expect(filesOn(head).get(path)).toBe(changed);
        });

        it('asks when an older settings save recorded a new commit without linking its text', async () => {
          const { setup, connectionId, projectId } = await start();
          commitTo('main', { [path]: changed });
          await connect(setup, switched);
          await db.prisma.gitAuditEvent.create({
            data: {
              connectionId,
              projectId,
              action: 'connection.updated',
              metadata: { baseBranch: 'main', baseBranchSha: remote.repository?.heads.get('main') },
            },
          });
          expect(await importDocs(setup)).toMatchObject({ status: 'CONFLICT', conflicts: [{ path, theirsContent: changed }] });
          expect((await pageAt(setup, 'intro')).content).toBe('\nHello');
        });

        it('does not bypass an existing conflict by changing PR branches', async () => {
          const { setup } = await start(pending);
          commitTo('main', { [path]: changed });
          expect((await importDocs(setup)).status).toBe('CONFLICT');
          await connect(setup, switched);
          expect(await push(setup)).toMatchObject({ status: 'CONFLICT', conflicts: [{ path, theirsContent: changed }] });
          expect((await pageAt(setup, 'intro')).content).toBe(pending);
          expect(remote.repository?.heads.has(switched)).toBe(false);
        });

        it('syncs an unchanged Latin-1 file twice using the original Git blob id', async () => {
          remote.rawFile = Buffer.from('---\ntitle: Caf\u00e9\n---\n\nHello', 'latin1');
          const setup = await connected({ [path]: remote.rawFile.toString('utf8') });
          expect((await importDocs(setup)).status).toBe('SUCCEEDED');
          const page = await pageAt(setup, 'intro');
          expect(page.title).toBe('Caf\uFFFD');
          expect(await importDocs(setup)).toMatchObject({ status: 'SUCCEEDED', conflicts: [], changedFiles: [] });
          expect((await pageAt(setup, 'intro')).id).toBe(page.id);
        });

        it('keeps a Delete file resolution for a never-linked file until main catches up', async () => {
          const setup = await fixture();
          repository({ [path]: INTRO });
          remote.repository?.heads.set(head, 'main-0');
          const page = await setup.createPage({ title: 'Intro', slug: 'intro', content: 'Different' });
          await connect(setup);
          const asked = await commit(setup);
          expect(asked).toMatchObject({ status: 'CONFLICT', conflicts: [{ path }] });
          await workflow.resolveGitConflict(setup.project.id, asked.conflicts[0]?.id ?? '', 'synthetic', 'CUSTOM', null);
          await workflow.processGitOperation(asked.id);
          expect(filesOn(head).has(path)).toBe(false);
          expect(await pagesOf(setup)).toEqual([]);
          expect((await importDocs(setup)).status).toBe('SUCCEEDED');
          expect(await pagesOf(setup)).toEqual([]);
          expect((await commit(setup)).status).toBe('SUCCEEDED');
          expect(filesOn(head).has(path)).toBe(false);
          expect(await trash.listPageTrash(setup.project.id)).toMatchObject([{ rootPageId: page.id }]);
        });

        it('records new bytes when a close and reopen removed the PR copy during a push', async () => {
          const { setup, connectionId, projectId, id } = await start();
          await pages.updatePage(projectId, id, { content: pending });
          remote.onceAnswered = async () => {
            const where = { connectionId, headBranch: head };
            await db.prisma.gitPullRequest.updateMany({ where, data: { state: 'closed', lastSyncedAt: new Date() } });
            await db.prisma.gitBranchAgreement.deleteMany({ where: { connectionId, branch: head } });
            await db.prisma.gitPullRequest.updateMany({ where, data: { state: 'open', lastSyncedAt: new Date() } });
          };
          expect((await commit(setup)).status).toBe('SUCCEEDED');
          expect((await agreement(connectionId, head))?.content).toContain(pending);
        });
      });

      it('keeps the main agreement when switching the configured PR branch', async () => {
        const { setup } = await start(pending);
        remote.repository?.heads.set('feature', 'main-0');
        await connect(setup, 'feature');
        commitTo('main', { [path]: changed });
        const result = await importDocs(setup);
        expect(result.status).toBe('CONFLICT');
        expect(result.conflicts[0]?.baseContent).toBe(INTRO);
        expect((await pageAt(setup, 'intro')).content).toBe(pending);
      });

      it('asks before taking a divergent edit on the first sync of a second pull request', async () => {
        const { setup } = await start(pending);
        remote.repository?.heads.set('feature', 'main-0');
        commitTo('feature', { [path]: changed });
        const result = await run(setup, { sourceRef: 'feature', pullRequestNumber: 2 });
        expect(result.status).toBe('CONFLICT');
        expect((await pageAt(setup, 'intro')).content).toBe(pending);
      });

      it('compares two open pull requests against their own versions of the file', async () => {
        const { setup, id, projectId, connectionId } = await start();
        remote.repository?.heads.set('feature', 'main-0');
        const second = () =>
          run(setup, {
            sourceRef: 'feature',
            sourceRepository: 'Acme/Docs',
            sourceSha: remote.repository?.heads.get('feature'),
            pullRequestNumber: 2,
          });
        expect((await second()).status).toBe('SUCCEEDED');
        await pages.updatePage(projectId, id, { content: pending });
        expect((await commit(setup)).status).toBe('SUCCEEDED');
        commitTo('feature', { [path]: changed });
        const result = await second();
        expect(result.status).toBe('CONFLICT');
        expect(result.conflicts[0]?.baseContent).toBe(INTRO);
        expect(await agreement(connectionId, 'feature')).toMatchObject({ content: INTRO });
        expect((await agreement(connectionId, 'nibleaf/docs'))?.content).toContain(pending);
      });
    });

    it('keeps a page that only waits in the pull request when the repository is connected again', async () => {
      const setup = await connected({ 'docs/intro.mdx': INTRO });
      await importDocs(setup);
      await setup.createPage({ title: 'Draft', slug: 'draft', content: 'Not merged yet' });
      await commit(setup);
      await workflow.disconnectGitHub(setup.project.id, 'synthetic');
      await connect(setup);

      expect(await importDocs(setup)).toMatchObject({ status: 'SUCCEEDED', changedFiles: [] });
      expect(await pagesOf(setup)).toEqual(['draft', 'intro']);
    }, 60_000);

    it.each([false, true])(
      'proposes no deletion after another import replaces the draft (open PR %s)',
      async (open) => {
        const setup = await connected({ ...DOCS, 'docs/old.mdx': mdx('Old', 'Not needed') });
        await importDocs(setup);
        const agreements = { connection: { projectId: setup.project.id }, path: 'docs/intro.mdx' };
        if (open) {
          expect((await commit(setup)).status).toBe('SUCCEEDED');
          expect(await db.prisma.gitBranchAgreement.count({ where: agreements })).toBe(2);
        }
        await trash.deletePage(setup.project.id, (await pageAt(setup, 'old')).id);

        // What a GitBook, Mintlify or Ghost import with "Replace the draft" does.
        const replacement = await branches.createImportReplacementBranch(setup.project.id, 'gitbook', false);
        await db.prisma.page.create({
          data: {
            projectId: setup.project.id,
            branchId: replacement.id,
            languageId: setup.language.id,
            title: 'Welcome',
            slug: 'welcome',
            path: 'welcome',
            content: 'From GitBook',
          },
        });
        await branches.promoteImportReplacementBranch(setup.project.id, replacement.id);
        expect(await pagesOf(setup)).toEqual(['welcome']);
        expect(await db.prisma.gitBranchAgreement.count({ where: agreements })).toBe(0);
        expect((await commit(setup)).status).toBe('SUCCEEDED');
        const { deleted } = pullRequest();
        expect(deleted).not.toContain('docs/intro.mdx');
        expect(filesOn('nibleaf/docs').get('docs/guides/setup.md')).toContain('Install it.');
        expect(deleted).toContain('docs/old.mdx');
        expect(await pagesOf(setup)).toEqual(['guides/setup', 'intro', 'welcome']);
      },
      60_000,
    );

    it('still proposes deleting the file of a page that was deleted forever', async () => {
      const setup = await connected({ 'docs/intro.mdx': INTRO, 'docs/usage.mdx': mdx('Usage', 'Use it.') });
      await importDocs(setup);
      const { trashId } = await trash.deletePage(setup.project.id, (await pageAt(setup, 'usage')).id);
      await trash.purgePageTrashItem(setup.project.id, trashId);
      await commit(setup);
      expect(pullRequest().deleted).toEqual(['docs/usage.mdx']);
    }, 60_000);

    it('moves a page Git deleted to Trash, and proposes its file again once it is restored', async () => {
      const setup = await connected({ 'docs/intro.mdx': INTRO, 'docs/usage.mdx': mdx('Usage', 'Use it.') });
      await importDocs(setup);
      const { id } = await pageAt(setup, 'usage');
      await pages.updatePage(setup.project.id, id, { content: 'Waiting for review' });
      await commit(setup);
      commitTo('main', Object.fromEntries(filesOn('nibleaf/docs')));
      // Observe the merge before the independent deletion.
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      commitTo('main', { 'docs/usage.mdx': null });
      commitTo('nibleaf/docs', { 'docs/usage.mdx': null });

      expect(await importDocs(setup)).toMatchObject({ changedFiles: [{ path: 'docs/usage.mdx', status: 'deleted' }] });
      expect(await pagesOf(setup)).toEqual(['intro']);
      const [item, ...others] = await trash.listPageTrash(setup.project.id);
      expect(others).toEqual([]);
      expect(item).toMatchObject({ rootPageId: id, title: 'Usage' });

      await trash.restorePageTrashItem(setup.project.id, item?.id ?? '');
      expect(await pageAt(setup, 'usage')).toMatchObject({ id, content: 'Waiting for review' });
      await importDocs(setup);
      expect(await pagesOf(setup)).toEqual(['intro', 'usage']);
      await commit(setup);
      expect(pullRequest()).toEqual({ added: ['docs/usage.mdx'], changed: [], deleted: [] });
      expect(await pagesOf(setup)).toEqual(['intro', 'usage']);
    }, 60_000);

    it('blocks a concurrent comment on a deleted descendant before reading attachments', async () => {
      const setup = await fixture();
      const parent = await setup.createPage({ title: 'Guide', slug: 'guide' });
      const child = await setup.createPage({ title: 'Child', slug: 'child', parentId: parent.id, path: 'guide/child' });
      const user = await db.prisma.user.create({ data: { name: 'Writer', email: `${randomUUID()}@example.com` } });
      userIds.push(user.id);
      const remove = trash.deletePage;
      const spy = vi.spyOn(trash, 'deletePage').mockImplementationOnce((projectId, id, actor, options) =>
        remove(projectId, id, actor, {
          ...options,
          afterCommentsRead: async () => {
            await expect(
              db.prisma.$transaction(async (tx) => {
                await tx.$executeRaw`SET LOCAL lock_timeout = '300ms'`;
                await tx.comment.create({ data: { projectId, pageId: child.id, userId: user.id, body: 'During sync' } });
              }),
            ).rejects.toThrow(/lock timeout|timed out/i);
          },
        }),
      );
      try {
        await runApply(await observe(setup), [
          { type: 'delete', path: 'guide.mdx', pageId: parent.id },
          { type: 'delete', path: 'guide/child.mdx', pageId: child.id },
        ]);
        expect(spy).toHaveBeenCalledOnce();
      } finally {
        spy.mockRestore();
      }
    });

    it.each(['sync first', 'save first', 'selection changed'])('serializes project changes (%s)', async (order) => {
      const { updateAudience } = await import('../reader-access');
      const setup = await fixture();
      const projectId = setup.project.id;
      const page = await setup.createPage({ title: 'Guide', slug: 'guide' });
      const other = await setup.createPage({ title: 'News', slug: 'news' });
      const audience = await db.prisma.audience.create({
        data: { projectId, name: 'Readers', grants: { create: [{ projectId, pageId: page.id, scopeKey: `PAGE:${page.id}` }] } },
      });
      const context = await observe(setup);
      const sync = () => runApply(context, [{ type: 'delete', pageId: page.id, path: 'guide.mdx' }]);
      const save = () => updateAudience(projectId, audience.id, 'synthetic', { pageIds: [order === 'selection changed' ? page.id : other.id] });
      const [first, second] = order === 'save first' ? ([save, sync] as const) : ([sync, save] as const);
      const transaction = db.prisma.$transaction.bind(db.prisma);
      let pending: Promise<unknown> | undefined;
      const hold = vi.spyOn(db.prisma, '$transaction').mockImplementationOnce((work) =>
        transaction(
          async (tx) => {
            const result = await work(tx);
            // Hold the first transaction until PostgreSQL confirms that the other is queued.
            let finished = false;
            pending = second()
              .then(
                () => null,
                (error: unknown) => error,
              )
              .finally(() => {
                finished = true;
              });
            while (!finished) {
              const [row] = await tx.$queryRaw<{ waiting: boolean }[]>`
              SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))) AS waiting`;
              if (row?.waiting) return result;
              await new Promise((resolve) => setTimeout(resolve, 20));
            }
            throw new Error('Expected the second transaction to wait.');
          },
          { timeout: 15_000 },
        ),
      );
      try {
        await first();
      } finally {
        hold.mockRestore();
      }
      if (order === 'selection changed') {
        expect(await pending).toMatchObject({ status: 400 });
        return;
      }
      expect(await pending).toBeNull();
      const [item] = await trash.listPageTrash(projectId);
      await trash.restorePageTrashItem(projectId, item?.id ?? '');
      const grants = await db.prisma.audienceGrant.findMany({ where: { projectId, audienceId: audience.id } });
      expect(grants.map((grant) => grant.pageId).sort()).toEqual(order === 'save first' ? [other.id] : [other.id, page.id].sort());
    });

    it('saves settings when converting a blank page into a folder', async () => {
      const setup = await fixture();
      const parent = await setup.createPage({ title: 'Guide', slug: 'guide', content: '' });
      const config = { sidebarTitle: 'Read', seo: { metaTitle: 'Start here' } };
      await db.prisma.page.update({ where: { id: parent.id }, data: { config } });
      await setup.createPage({ title: 'Child', slug: 'child', parentId: parent.id, path: 'guide/child' });
      await runApply(await observe(setup), [{ type: 'delete', path: 'guide.mdx', pageId: parent.id }]);
      expect((await pageAt(setup, 'guide')).config).toEqual({ sidebarTitle: 'Read' });
      expect(await db.prisma.pageRevision.findMany({ where: { pageId: parent.id } })).toMatchObject([{ config }]);
    });

    it.each(['different bytes', 'two additions', 'two deletions'])('leaves the old identity in Trash for %s', async (kind) => {
      const setup = await connected({ [path]: INTRO, ...(kind === 'two deletions' && { 'docs/second.mdx': INTRO }) });
      await importDocs(setup);
      const { id, projectId } = await pageAt(setup, 'intro');
      commitTo('main', {
        [path]: null,
        'docs/new.mdx': kind === 'different bytes' ? INTRO.replace('"Intro"', 'Intro') : INTRO,
        ...(kind === 'two additions' && { 'docs/second.mdx': INTRO }),
        ...(kind === 'two deletions' && { 'docs/second.mdx': null }),
      });
      expect((await importDocs(setup)).status).toBe('SUCCEEDED');
      expect((await pageAt(setup, 'new')).id).not.toBe(id);
      expect(await trash.listPageTrash(projectId)).toContainEqual(expect.objectContaining({ rootPageId: id }));
    });

    it('counts an upstream deletion absorbed during a push', async () => {
      const setup = await connected({ [path]: INTRO, 'docs/other.mdx': mdx('Other', 'Keep') });
      await importDocs(setup);
      await commit(setup);
      commitTo('nibleaf/docs', { [path]: null });
      const result = await commit(setup);
      expect(await pagesOf(setup)).toEqual(['other']);
      expect(result.changedFiles).toContainEqual({ path, status: 'deleted', page: true });
      const audit = await db.prisma.gitAuditEvent.findFirstOrThrow({
        where: { projectId: setup.project.id, action: 'operation.push.succeeded', metadata: { path: ['operationId'], equals: result.id } },
      });
      expect(audit.metadata).toMatchObject({ changedFiles: 1 });
    });

    it('keeps the text of a page that becomes a folder in its history', async () => {
      const setup = await fixture();
      const parent = await setup.createPage({ title: 'Guide', slug: 'guide', content: 'How to start' });
      await setup.createPage({ title: 'Setup', slug: 'setup', parentId: parent.id, path: 'guide/setup' });
      await runApply(await observe(setup), [{ type: 'delete', path: 'guide.mdx', pageId: parent.id }]);
      expect(await db.prisma.page.findUniqueOrThrow({ where: { id: parent.id } })).toMatchObject({ kind: 'GROUP', content: '' });
      expect(await db.prisma.pageRevision.findMany({ where: { pageId: parent.id } })).toMatchObject([{ content: 'How to start' }]);
    }, 60_000);

    it('names a page whose earlier text is too long for its history', async () => {
      const setup = await connected({ 'docs/intro.mdx': mdx('Intro', 'x'.repeat(600_000)) });
      await importDocs(setup);
      commitTo('main', { 'docs/intro.mdx': INTRO });
      expect(await importDocs(setup)).toMatchObject({
        changedFiles: [{ path: 'docs/intro.mdx', status: 'modified', page: true, address: '/intro', withoutHistory: true }],
      });
    }, 60_000);

    it('names the new address of a file whose own address is taken', async () => {
      const setup = await fixture();
      await setup.createPage({ title: 'Usage', slug: 'usage', content: 'Written in Nibleaf' });
      repository({ 'docs/intro.md': INTRO, 'docs/usage.md': mdx('Usage', 'Use it.') });
      await connect(setup);
      expect((await importDocs(setup)).changedFiles).toEqual([
        { path: 'docs/intro.md', status: 'added', page: true },
        { path: 'docs/usage.md', status: 'added', page: true, address: '/usage-2' },
      ]);
    }, 60_000);

    it('links files with numbered names to their own pages when the repository is connected again', async () => {
      const same = mdx('Guide', 'The same text');
      const setup = await connected({
        'docs/guide.md': same,
        'docs/guide-2.md': same,
        'docs/release-1.md': same,
        'docs/release-2.md': same,
        'docs/🎉/🚀.md': same,
      });
      await importDocs(setup);
      const { id } = await pageAt(setup, 'release-1');
      await trash.deletePage(setup.project.id, id);
      await workflow.disconnectGitHub(setup.project.id, 'synthetic');
      await connect(setup);
      await importDocs(setup);

      const rows = await db.prisma.gitFileState.findMany({ where: { path: { endsWith: '.md' }, connection: { projectId: setup.project.id } } });
      const paths = new Map(
        (await db.prisma.page.findMany({ where: { projectId: setup.project.id }, select: { id: true, path: true } })).map((page) => [
          page.id,
          page.path,
        ]),
      );
      expect(Object.fromEntries(rows.map((row) => [row.path, paths.get(row.pageId ?? '')]))).toEqual({
        'docs/guide.md': 'guide',
        'docs/guide-2.md': 'guide-2',
        'docs/release-1.md': 'release-1',
        'docs/release-2.md': 'release-2',
        // Names with no letter or number.
        'docs/🎉/🚀.md': 'group/page',
      });
    }, 60_000);

    it('asks about a page that an older connection linked to a file with other text', async () => {
      for (const sync of [importDocs, commit]) {
        const setup = await fixture();
        await setup.createPage({ title: 'Intro', slug: 'intro', content: 'Sample text' });
        repository({ 'docs/intro.mdx': INTRO });
        await connect(setup);
        await recordAsBefore(setup);

        expect(await sync(setup)).toMatchObject({
          status: 'CONFLICT',
          conflicts: [{ path: 'docs/intro.mdx', baseContent: null, oursContent: mdx('Intro', 'Sample text'), theirsContent: INTRO }],
        });
        expect(remote.repository?.heads.has('nibleaf/docs')).toBe(false);
      }
    }, 60_000);

    it('never deletes the file when that page was renamed or deleted since', async () => {
      const setup = await fixture();
      const [renamed, deleted] = [
        await setup.createPage({ title: 'Intro', slug: 'intro', content: 'Sample text' }),
        await setup.createPage({ title: 'Usage', slug: 'usage', content: 'Sample text' }),
      ];
      repository({ 'docs/intro.mdx': INTRO, 'docs/usage.mdx': mdx('Usage', 'Use it.') });
      await connect(setup);
      await recordAsBefore(setup);
      await db.prisma.page.update({ where: { id: renamed.id }, data: { slug: 'start', path: 'start' } });
      await trash.deletePage(setup.project.id, deleted.id);

      await commit(setup);
      expect(pullRequest()).toMatchObject({ added: ['docs/start.mdx'], deleted: [] });
      expect(await pagesOf(setup)).toEqual(['intro', 'start', 'usage']);
    }, 60_000);

    it('keeps an older agreement that was true: an edit, a deletion and an unchanged page mean what they did', async () => {
      const files = { 'docs/intro.mdx': INTRO, 'docs/same.mdx': mdx('Same', 'Same'), 'docs/usage.mdx': mdx('Usage', 'Use it.') };
      const setup = await connected(files);
      await importDocs(setup);
      await recordAsBefore(setup);
      const user = await db.prisma.user.create({ data: { name: 'Writer', email: `${randomUUID()}@example.com` } });
      userIds.push(user.id);
      await pages.updatePage(setup.project.id, (await pageAt(setup, 'intro')).id, { content: 'Hello again' }, user.id);
      await trash.deletePage(setup.project.id, (await pageAt(setup, 'usage')).id);

      expect(await commit(setup)).toMatchObject({ status: 'SUCCEEDED' });
      expect(pullRequest()).toEqual({ added: [], changed: ['docs/intro.mdx'], deleted: ['docs/usage.mdx'] });
    }, 60_000);
  });
});
