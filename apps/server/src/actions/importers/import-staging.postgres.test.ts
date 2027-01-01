import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const source = vi.hoisted(() => ({
  files: new Map<string, string>(),
  beforeConfig: async (): Promise<void> => undefined,
  beforePage: async (): Promise<void> => undefined,
}));
vi.mock('./github', () => ({
  getGitHubDefaultBranch: async () => 'main',
  getGitHubSnapshot: async () => ({ revision: 'pinned-source', files: [...source.files.keys()].map((path) => ({ path, type: 'blob' })) }),
  getGitHubTextFile: async (_owner: string, _repo: string, _ref: string, path: string) => {
    if (path === 'docs.json') await source.beforeConfig();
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
  let pages: typeof import('../pages');
  let trash: typeof import('../page-trash');
  let reviews: typeof import('../translation-reviews');
  let access: typeof import('../reader-access');
  let links: typeof import('../page-inbound-links');
  let history: typeof import('../page-history');
  let openapi: typeof import('../openapi');
  const ownedOrgs: string[] = [];
  const ownedUsers: string[] = [];

  beforeAll(async () => {
    db = await import('@nibleaf/database');
    branches = await import('../branches');
    deployments = await import('../deployments');
    mintlify = await import('./mintlify');
    pages = await import('../pages');
    trash = await import('../page-trash');
    reviews = await import('../translation-reviews');
    access = await import('../reader-access');
    links = await import('../page-inbound-links');
    history = await import('../page-history');
    openapi = await import('../openapi');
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
    source.beforeConfig = async () => undefined;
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
    const run = (replaceExisting = false, signal?: AbortSignal) =>
      mintlify.mintlifyImporter.run({
        signal,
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

  const existingSite = async () => {
    const site = await fixture();
    const projectId = site.project.id;
    await db.prisma.language.create({ data: { projectId, code: 'fr', label: 'French', position: 1 } });
    const other = await branches.createBranch(projectId, { name: 'stable' });
    const query = { where: { projectId }, orderBy: { id: 'asc' } } as const;
    const snapshot = async () => ({
      languages: await db.prisma.language.findMany(query),
      translations: await db.prisma.projectTranslation.findMany({ where: { projectId } }),
      versions: await db.prisma.branch.findMany(query),
      pages: await db.prisma.page.findMany(query),
    });
    return { ...site, other, snapshot, before: await snapshot() };
  };

  it.each([false, true])('rolls back language changes after a missing page (replace=%s)', async (replace) => {
    const { run, snapshot, before } = await existingSite();
    const languages = [
      { language: 'ar', default: true, pages: ['intro'] },
      { language: 'en', hidden: true, pages: ['missing'] },
    ];
    source.files.set('docs.json', JSON.stringify({ navigation: { languages } }));
    await expect(run(replace)).rejects.toMatchObject({ code: 'import:incomplete' });
    expect(await snapshot()).toEqual(before);
  });

  it.each(['default', 'translation', 'new translation', 'early label'])('preserves a concurrent %s edit and refuses promotion', async (change) => {
    const { project, language, run, snapshot, before } = await existingSite();
    const projectId = project.id;
    const { updateLanguage } = await import('../languages');
    const translation = { projectId, languageId: language.id };
    if (change === 'translation') await db.prisma.projectTranslation.create({ data: { ...translation, name: 'Original' } });
    const languages = [
      {
        language: change === 'default' ? 'ar' : 'en',
        default: true,
        pages: ['intro'],
        'x-nibleaf': { translation: { name: 'Source name', description: 'Source description' } },
      },
    ];
    source.files.set('docs.json', JSON.stringify({ navigation: { languages } }));
    const edit = async () => {
      if (change === 'default') {
        const french = before.languages.find((row) => row.code === 'fr');
        if (!french) throw new Error('Missing French fixture');
        await updateLanguage(projectId, french.id, { isDefault: true });
      } else if (change === 'early label') {
        await updateLanguage(projectId, language.id, { label: 'My label' });
      } else {
        await updateLanguage(projectId, language.id, { translation: { name: 'Mine', description: 'My description' } });
      }
      const edited = await snapshot();
      before.languages = edited.languages;
      before.translations = edited.translations;
    };
    if (change === 'early label') source.beforeConfig = edit;
    else source.beforePage = edit;
    await expect(run()).rejects.toMatchObject({ status: 409 });
    expect(await snapshot()).toEqual(before);
  });

  it('keeps languages and pages together on cancellation and retry', async () => {
    const { run, before, snapshot, page } = await existingSite();
    const languages = [{ language: 'ar', default: true, pages: ['intro'], 'x-nibleaf': { translation: { name: 'Arabic docs' } } }];
    source.files.set('docs.json', JSON.stringify({ navigation: { languages } }));
    const abort = new AbortController();
    source.beforePage = async () => abort.abort();
    await expect(run(false, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(await snapshot()).toEqual(before);
    const report = await run();
    const after = await snapshot();
    const ar = after.languages.find((row) => row.code === 'ar');
    expect(ar).toMatchObject({ isDefault: true, direction: 'RTL' });
    expect(after.translations).toMatchObject([{ name: 'Arabic docs', languageId: ar?.id }]);
    expect(after.pages).toContainEqual(page);
    expect(after.pages.find((row) => row.slug === 'intro')?.languageId).toEqual(ar?.id);
    expect(report.warnings).toContain('Imported language settings for ar. The default language is ar.');
  });

  it.each(['main', 'stable'])('keeps the existing %s version intact if a later page is missing', async (version) => {
    const { run, snapshot, before } = await existingSite();
    const versions = [{ version, default: true, pages: ['welcome', 'intro', 'missing'] }];
    source.files.set('docs.json', JSON.stringify({ navigation: { versions } }));
    source.files.set('welcome.mdx', '# Changed');
    await expect(run()).rejects.toMatchObject({ code: 'import:incomplete' });
    expect(await snapshot()).toEqual(before);
  });

  it.each([false, true])('lands main and stable only after both are ready (replace=%s)', async (replace) => {
    const { run, snapshot, before, main, other, page } = await existingSite();
    const versions = [
      { version: 'main', default: true, pages: ['intro'] },
      { version: 'stable', pages: ['welcome'] },
    ];
    source.files.set('docs.json', JSON.stringify({ navigation: { versions } }));
    source.files.set('welcome.mdx', '# Changed');
    const report = await run(replace);
    const after = await snapshot();
    expect(after.languages).toEqual(before.languages);
    expect(after.versions.map((v) => v.id)).toEqual(before.versions.map((v) => v.id));
    expect(after.pages.find((row) => row.branchId === other.id)).toMatchObject({
      id: before.pages.find((row) => row.branchId === other.id)?.id,
      content: '# Changed',
    });
    expect(after.pages.some((row) => row.id === page.id)).toBe(!replace);
    expect(after.pages.find((row) => row.slug === 'intro')?.branchId).toBe(main.id);
    expect(report).toMatchObject({ imported: 1, updated: 1 });
    expect(JSON.stringify(report)).not.toContain('import-mintlify-');
  });

  it('separates a non-default source main from the source default', async () => {
    const { run, snapshot, main, page } = await existingSite();
    const versions = [
      { version: 'next', default: true, pages: ['intro'] },
      { version: 'main', pages: ['old'] },
    ];
    source.files.set('docs.json', JSON.stringify({ navigation: { versions } }));
    source.files.set('old.mdx', 'Old');
    await run();
    const after = await snapshot();
    expect(after.pages).toContainEqual(page);
    expect(after.pages.find((row) => row.slug === 'old')?.branchId).toBe(main.id);
    expect(after.pages.find((row) => row.slug === 'intro')?.branchId).toBe(after.versions.find((row) => row.name === 'next')?.id);
  });

  it('keeps main when only a named version receives pages, even with replace on', async () => {
    const { run, snapshot, before, main, other } = await existingSite();
    source.files.set('docs.json', JSON.stringify({ navigation: { versions: [{ version: 'stable', pages: ['intro'] }] } }));
    const report = await run(true);
    expect(report.warnings.join(' ')).not.toContain('Replaced the existing draft navigation');
    const after = await snapshot();
    expect(after.pages.filter((row) => row.branchId === main.id)).toEqual(before.pages.filter((row) => row.branchId === main.id));
    expect(after.pages.find((row) => row.slug === 'intro')?.branchId).toBe(other.id);
  });

  it.each([false, true])('reports replacement only when it replaced the draft (replace=%s)', async (replace) => {
    const { run, snapshot, before, page, other } = await existingSite();
    const report = await run(replace);
    const after = await snapshot();
    expect(after.languages).toEqual(before.languages);
    expect(after.pages.filter((row) => row.branchId === other.id)).toEqual(before.pages.filter((row) => row.branchId === other.id));
    expect(after.pages.some((row) => row.id === page.id)).toBe(!replace);
    expect(report.warnings.some((warning) => warning.includes('Replaced the existing draft navigation'))).toBe(replace);
  });

  it.each([false, true])('excludes linked .mintignore files from the draft (replace=%s)', async (replace) => {
    const { run, snapshot, before, main, page } = await existingSite();
    source.files.set('intro.mdx', '[Internal](/internal)\n\n[Public](/public)');
    source.files.set('.mintignore', 'internal.mdx');
    source.files.set('internal.mdx', 'Internal notes');
    source.files.set('public.mdx', 'Public notes');
    const report = await run(replace);
    const after = await snapshot();
    expect(after.languages).toEqual(before.languages);
    expect(after.pages.filter((row) => row.branchId !== main.id)).toEqual(before.pages.filter((row) => row.branchId !== main.id));
    expect(after.pages.some((row) => row.id === page.id)).toBe(!replace);
    expect(after.pages.some((row) => row.slug === 'internal')).toBe(false);
    expect(after.pages.some((row) => row.slug === 'public')).toBe(!replace);
    expect(report.imported).toBe(replace ? 1 : 2);
  });

  it.each([false, true])('stops before replacing anything when navigation requires an ignored page (replace=%s)', async (replace) => {
    const { run, snapshot, before } = await existingSite();
    source.files.set('.mintignore', 'intro.mdx');
    await expect(run(replace)).rejects.toMatchObject({ code: 'import:incomplete', details: { sourceFile: '.mintignore', path: 'intro' } });
    expect(await snapshot()).toEqual(before);
  });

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

  const versionedSource = () => {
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
  };
  const rows = (projectId: string) =>
    db.prisma.branch.findMany({ where: { projectId, isDefault: false }, select: { id: true, name: true, importStagingAt: true } });
  /** As if the import last reported this long ago. */
  const lastReported = (projectId: string, minutes: number) =>
    db.prisma.branch.updateMany({
      where: { projectId, importStagingAt: { not: null } },
      data: { importStagingAt: new Date(Date.now() - minutes * 60_000) },
    });

  it('refuses every way to work in a staging version', async () => {
    const { project, page, language, user } = await fixture();
    const staging = await branches.createImportReplacementBranch(project.id, 'gitbook', true);
    const staged = await db.prisma.page.findFirstOrThrow({ where: { branchId: staging.id } });
    const refused = { status: 409, code: 'branch:importing' };
    const attempts: Record<string, () => Promise<unknown>> = {
      open: () => pages.getPage(project.id, staged.id),
      list: () => pages.listPages(project.id, undefined, staging.id),
      edit: () => pages.updatePage(project.id, staged.id, { content: 'Mine' }, user.id),
      create: () => pages.createPage(project.id, { title: 'Mine', branchId: staging.id }, user.id),
      createInside: () => pages.createPage(project.id, { title: 'Mine', parentId: staged.id }, user.id),
      duplicate: () => pages.duplicatePage(project.id, staged.id),
      move: () => pages.reorderPages(project.id, { pageId: staged.id, parentId: null, beforeId: null } as never),
      reorder: () => pages.reorderPages(project.id, { items: [{ id: staged.id, parentId: null, position: 3 }] }),
      delete: () => trash.deletePage(project.id, staged.id, user.id),
      review: () =>
        reviews.reviewTranslation(project.id, staged.id, { sourcePageId: page.id, expectedSourceHash: '', decision: 'updated' } as never, user.id),
      grant: () => access.createAudience(project.id, user.id, { name: 'Team', pageIds: [staged.id] }),
      links: () => links.getPageInboundLinks(project.id, staged.id),
      promote: () => branches.mergeBranch(project.id, staging.id),
      copy: () => branches.createBranch(project.id, { name: 'copy', fromBranchId: staging.id }),
      remove: () => branches.deleteBranch(project.id, staging.id),
    };
    for (const [name, attempt] of Object.entries(attempts)) await expect(attempt(), name).rejects.toMatchObject(refused);
    // The same work on the site's own version still goes through.
    await expect(pages.updatePage(project.id, page.id, { content: 'Mine' }, user.id)).resolves.toMatchObject({ content: 'Mine' });
    await expect(pages.createPage(project.id, { title: 'New', languageId: language.id }, user.id)).resolves.toMatchObject({ slug: 'new' });
    expect(await db.prisma.page.count({ where: { branchId: staging.id } })).toBe(1);
  });

  it('leaves a staging version out of the Markdown export', async () => {
    const { project } = await fixture();
    await branches.createImportReplacementBranch(project.id, 'gitbook', true);
    const { unzipSync } = await import('fflate');
    const { data } = await (await import('../export')).exportProjectMarkdown(project.id);
    expect(Object.keys(unzipSync(data)).sort()).toEqual(['main/en/welcome.md', 'project.json']);
  });

  it.each([true, false])('releases imported versions under the source name (replaceExisting: %s)', async (replaceExisting) => {
    const { project, run } = await fixture();
    versionedSource();
    await run(replaceExisting);
    const [version, ...others] = await rows(project.id);
    expect(others).toEqual([]);
    expect(version).toMatchObject({ name: 'v1', importStagingAt: null });
    expect((await branches.listBranches(project.id)).map(({ name }) => name)).toEqual(['main', 'v1']);
    // A second import writes into the same version instead of adding another.
    await run(replaceExisting);
    expect(await rows(project.id)).toEqual([version]);
  });

  it('removes every staging version of a failed import', async () => {
    const { project, run } = await fixture();
    versionedSource();
    source.files.delete('old.mdx');
    await expect(run()).rejects.toMatchObject({ code: 'import:incomplete' });
    expect(await rows(project.id)).toEqual([]);
  });

  it('refuses the import when someone makes a version with an imported name meanwhile', async () => {
    const { project, run } = await fixture();
    versionedSource();
    let made = false;
    source.beforePage = async () => {
      if (made || !(await db.prisma.branch.count({ where: { projectId: project.id, isDefault: false } }))) return;
      if ((await rows(project.id)).length < 2) return;
      made = true;
      await branches.createBranch(project.id, { name: 'v1' });
    };
    await expect(run()).rejects.toMatchObject({ status: 409 });
    expect(made).toBe(true);
    expect((await rows(project.id)).map(({ name }) => name)).toEqual(['v1']);
    expect(await db.prisma.page.count({ where: { projectId: project.id, title: { in: ['Old', 'Introduction'] } } })).toBe(0);
  });

  it('rolls back language and named-version writes when a name is taken at promotion', async () => {
    const { project, run, before, snapshot } = await existingSite();
    const versions = [
      { version: 'main', default: true, pages: ['intro'] },
      { version: 'stable', pages: ['intro'] },
      { version: 'v1', pages: ['intro'] },
    ];
    source.files.set('docs.json', JSON.stringify({ navigation: { languages: [{ language: 'ar', versions }] } }));
    let created = false;
    source.beforePage = async () => {
      if (created) return;
      await db.prisma.branch.create({ data: { projectId: project.id, name: 'v1' } });
      created = true;
    };
    await expect(run(true)).rejects.toMatchObject({ status: 409 });
    const after = await snapshot();
    expect(after.versions.filter((version) => version.name === 'v1')).toHaveLength(1);
    expect({ ...after, versions: after.versions.filter((version) => version.name !== 'v1') }).toEqual(before);
  });

  it('removes what a stopped server left at the next import, and never a version that is still reported', async () => {
    const { project, run } = await fixture();
    const person = await branches.createBranch(project.id, { name: 'import-gitbook-notes' });
    const running = await branches.createImportReplacementBranch(project.id, 'gitbook', true);
    // Another process runs this import: all this one sees is a recent report.
    await lastReported(project.id, 23 * 60);
    await run();
    expect((await rows(project.id)).map(({ id }) => id).sort()).toEqual([person.id, running.id].sort());
    await lastReported(project.id, 25 * 60);
    await run();
    expect((await rows(project.id)).map(({ id }) => id)).toEqual([person.id]);
  });

  it('removes what a stopped server left on a site that never imports again', async () => {
    const { project } = await fixture();
    await branches.createImportReplacementBranch(project.id, 'ghost', true);
    await lastReported(project.id, 23 * 60);
    await db.removeAbandonedImports();
    expect(await rows(project.id)).toHaveLength(1);
    await lastReported(project.id, 25 * 60);
    await db.removeAbandonedImports();
    expect(await rows(project.id)).toEqual([]);
    expect(await db.prisma.page.count({ where: { projectId: project.id } })).toBe(1);
  });

  it('keeps reporting a running import until it is promoted', async () => {
    const { project, main } = await fixture();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const staging = await branches.createImportReplacementBranch(project.id, 'gitbook', true);
      const second = await branches.createImportVersionBranch(project.id, staging.id, 'mintlify');
      await lastReported(project.id, 50);
      vi.advanceTimersByTime(60_000);
      await vi.waitFor(async () => {
        const reported = await rows(project.id);
        expect(reported).toHaveLength(2);
        for (const { importStagingAt } of reported) expect(Math.abs(Date.now() - (importStagingAt?.getTime() ?? 0))).toBeLessThan(5 * 60_000);
      });
      await branches.promoteImportReplacementBranch(project.id, staging.id, undefined, undefined, true, [], undefined, new Map([['v1', second.id]]));
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
    expect((await branches.listBranches(project.id)).map(({ id }) => id)[0]).toBe(main.id);
    expect((await rows(project.id)).map(({ name, importStagingAt }) => [name, importStagingAt])).toEqual([['v1', null]]);
  });

  /** Runs `work` on a server whose clock is two days behind the database's. */
  const withSlowClock = async <T>(work: () => Promise<T>): Promise<T> => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 48 * 60 * 60_000 });
    try {
      return await work();
    } finally {
      vi.useRealTimers();
    }
  };
  /** From now on no report of a running import reaches the database. Other raw statements do. */
  const failReports = () => {
    const execute = db.prisma.$executeRaw;
    return vi.spyOn(db.prisma, '$executeRaw').mockImplementation(function (this: unknown, ...args: Parameters<typeof execute>) {
      if ([...(args[0] as TemplateStringsArray)].join('').includes('"importStagingAt" IS NOT NULL'))
        return Promise.reject(new Error('no connection')) as never;
      return Reflect.apply(execute, this, args);
    } as typeof execute);
  };

  it.each([true, false])('dates a new staging version by the database clock (preserveExisting: %s)', async (preserveExisting) => {
    const { project } = await fixture();
    const reports = failReports();
    try {
      await withSlowClock(async () => {
        const staging = await branches.createImportReplacementBranch(project.id, 'gitbook', preserveExisting);
        await branches.createImportVersionBranch(project.id, staging.id, 'mintlify');
      });
      // A clean-up that runs before the import reported anything.
      await db.removeAbandonedImports();
      const marked = await rows(project.id);
      expect(marked).toHaveLength(2);
      for (const { importStagingAt } of marked) expect(Math.abs(Date.now() - (importStagingAt?.getTime() ?? 0))).toBeLessThan(5 * 60_000);
    } finally {
      reports.mockRestore();
    }
  });

  it('reports a version as soon as it joins a running import', async () => {
    const { project } = await fixture();
    const staging = await branches.createImportReplacementBranch(project.id, 'mintlify', true);
    await lastReported(project.id, 50);
    await branches.createImportVersionBranch(project.id, staging.id, 'mintlify');
    for (const { importStagingAt } of await rows(project.id))
      expect(Math.abs(Date.now() - (importStagingAt?.getTime() ?? 0))).toBeLessThan(5 * 60_000);
  });

  const mainPages = (branchId: string) => db.prisma.page.findMany({ where: { branchId }, orderBy: { id: 'asc' } });

  it.each([true, false])('promotes nothing when the last report fails (replaceExisting: %s)', async (replaceExisting) => {
    const { project, main, run } = await fixture();
    versionedSource();
    const before = await mainPages(main.id);
    let reports: ReturnType<typeof failReports> | undefined;
    source.beforePage = async () => {
      reports ??= failReports();
    };
    try {
      await expect(run(replaceExisting)).rejects.toMatchObject({ code: 'import:busy' });
    } finally {
      reports?.mockRestore();
    }
    expect(reports).toBeDefined();
    expect(await mainPages(main.id)).toEqual(before);
    expect(await rows(project.id)).toEqual([]);
  });

  it.each([true, false])('leaves main alone when its staging version is removed during the import (replaceExisting: %s)', async (replaceExisting) => {
    const { project, main, run } = await fixture();
    versionedSource();
    const before = await mainPages(main.id);
    source.beforePage = async () => {
      await db.prisma.branch.deleteMany({ where: { projectId: project.id, isDefault: false } });
    };
    await expect(run(replaceExisting)).rejects.toThrow();
    expect(await mainPages(main.id)).toEqual(before);
    expect(await rows(project.id)).toEqual([]);
  });

  it.each([
    ['main version', true, 'gone'],
    ['main version', false, 'gone'],
    ['main version', true, 'unmarked'],
    ['main version', false, 'unmarked'],
    ['added version', true, 'gone'],
    ['added version', false, 'gone'],
    ['added version', true, 'unmarked'],
    ['added version', false, 'unmarked'],
  ] as const)(
    'refuses to promote when the staging of the %s is no longer its own (preserveExisting: %s, %s)',
    async (which, preserveExisting, state) => {
      const { project, main } = await fixture();
      const before = await mainPages(main.id);
      const staging = await branches.createImportReplacementBranch(project.id, 'mintlify', preserveExisting);
      const added = await branches.createImportVersionBranch(project.id, staging.id, 'mintlify');
      const id = which === 'main version' ? staging.id : added.id;
      if (state === 'gone') await db.prisma.branch.delete({ where: { id } });
      else await db.prisma.branch.update({ where: { id }, data: { importStagingAt: null } });
      await expect(
        branches.promoteImportReplacementBranch(
          project.id,
          staging.id,
          { theme: 'new' },
          undefined,
          preserveExisting,
          [],
          undefined,
          new Map([['v1', added.id]]),
        ),
      ).rejects.toMatchObject({ code: 'import:busy' });
      expect(await mainPages(main.id)).toEqual(before);
      expect((await db.prisma.project.findUniqueOrThrow({ where: { id: project.id } })).config).toEqual(project.config);
      expect((await branches.listBranches(project.id)).map(({ name }) => name)).not.toContain('v1');
    },
  );

  it('refuses to promote staging that a clean-up removes while the promote waits for the site', async () => {
    const { project, main } = await fixture();
    const before = await mainPages(main.id);
    const staging = await branches.createImportReplacementBranch(project.id, 'gitbook', false);
    let promoting: Promise<unknown> = Promise.resolve();
    await db.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "project" WHERE "id" = ${project.id} FOR NO KEY UPDATE`;
        promoting = branches.promoteImportReplacementBranch(project.id, staging.id).then(
          () => 'promoted',
          (error: { status?: number }) => error.status,
        );
        await vi.waitFor(
          async () => {
            const [waiting] = await db.prisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM pg_stat_activity
              WHERE wait_event_type = 'Lock' AND query LIKE '%"project"%FOR NO KEY UPDATE%'`;
            expect(waiting?.n).toBeGreaterThan(0);
          },
          { timeout: 10_000 },
        );
        await tx.branch.delete({ where: { id: staging.id } });
      },
      { timeout: 20_000 },
    );
    expect([409, 503]).toContain(await promoting);
    expect(await mainPages(main.id)).toEqual(before);
  }, 30_000);

  it('keeps an address an import is about to use from the API Reference', async () => {
    const { org, project, language } = await fixture();
    const staging = await branches.createImportReplacementBranch(project.id, 'mintlify', false);
    await db.prisma.page.create({
      data: {
        projectId: project.id,
        branchId: staging.id,
        languageId: language.id,
        title: 'API',
        slug: 'api-reference',
        path: 'api-reference',
        content: 'Imported',
      },
    });
    const save = (path: string) =>
      openapi.upsertOpenApiDocument(org.id, project.id, {
        title: 'API Reference',
        path,
        source: { type: 'upload', content: JSON.stringify({ openapi: '3.1.0', info: { title: 'API', version: '1' }, paths: {} }) },
      });
    // The import puts its page on main; readers would get that page instead of the API Reference.
    await expect(save('api-reference')).rejects.toMatchObject({ status: 400 });
    expect(await db.prisma.openApiDocument.count({ where: { projectId: project.id } })).toBe(0);
    await expect(save('api')).resolves.toMatchObject({ path: 'api' });
  });

  it.each(['search description', 'edit history', 'published history', 'history comparison'])(
    'does not show the %s of a staged page',
    async (what) => {
      const { project, page } = await fixture();
      const staging = await branches.createImportReplacementBranch(project.id, 'gitbook', true);
      const staged = await db.prisma.page.findFirstOrThrow({ where: { branchId: staging.id } });
      const read = async (pageId: string) => {
        if (what === 'search description') return pages.getPageSearchDescription(project.id, pageId);
        if (what === 'edit history') return history.listPageHistory(project.id, pageId, { source: 'revision' });
        if (what === 'published history') return history.listPageHistory(project.id, pageId, { source: 'published' });
        const entry = await db.prisma.pageRevision.create({
          data: { projectId: project.id, pageId, title: 'Before', content: 'Before', contentBytes: 6, reason: 'autosave' },
        });
        return history.comparePageHistory(project.id, pageId, { source: 'revision', entryId: entry.id });
      };
      await expect(read(staged.id)).rejects.toMatchObject({ status: 409, code: 'branch:importing' });
      await expect(read(page.id)).resolves.toBeTruthy();
    },
  );
});
