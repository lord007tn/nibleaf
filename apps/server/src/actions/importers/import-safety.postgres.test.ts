import { randomUUID } from 'node:crypto';
import { STARTER_GETTING_STARTED_CONTENT, STARTER_GETTING_STARTED_ICON, STARTER_GETTING_STARTED_TITLE } from '@nibleaf/auth/starter-content';
import type { Prisma } from '@nibleaf/database';
import { PAGE_REVISION_MAX_BYTES } from '@nibleaf/shared/page-history';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const source = vi.hoisted(() => ({ files: new Map<string, string>(), beforeRead: async () => undefined }));
vi.mock('./github', async () => {
  const { MAX_PAGE_CONTENT_BYTES } = await import('@nibleaf/shared/page-limits');
  const { ImportError } = await import('@/errors');
  return {
    getGitHubDefaultBranch: async () => 'main',
    getGitHubSnapshot: async () => ({ revision: 'pinned-source', files: [...source.files.keys()].map((path) => ({ path, type: 'blob' })) }),
    getGitHubTextFile: async (_owner: string, _repo: string, ref: string, path: string) => {
      expect(ref).toBe('pinned-source');
      await source.beforeRead();
      const text = source.files.get(path) ?? null;
      if (text !== null && Buffer.byteLength(text) > MAX_PAGE_CONTENT_BYTES)
        throw new ImportError({ code: 'import:limit', message: 'File too large.' });
      return text;
    },
    githubRawUrl: (_owner: string, _repo: string, ref: string, path: string) => `https://raw.githubusercontent.com/synthetic/docs/${ref}/${path}`,
  };
});

/** The pages the last GitBook preview built, which its report shows only in part. */
const previewed = vi.hoisted(() => ({ rows: (): Array<{ path: string; kind: string; hidden: boolean }> => [] }));
vi.mock('./import-store', async (original) => {
  const real = await original<typeof import('./import-store')>();
  return {
    ...real,
    createRehearsalStore: (...args: Parameters<typeof real.createRehearsalStore>) => {
      const store = real.createRehearsalStore(...args);
      previewed.rows = () => [...store.pages.values()];
      return store;
    },
  };
});

describe.skipIf(process.env.IMPORT_REHEARSAL !== '1')('import safety with PostgreSQL', () => {
  let db: typeof import('@nibleaf/database');
  let branches: typeof import('../branches');
  let mintlify: typeof import('./mintlify');
  let ghost: typeof import('./ghost');
  let gitbook: typeof import('./gitbook');
  let rehearsal: typeof import('./gitbook-rehearsal');
  let pageActions: typeof import('../pages');
  let pageHistory: typeof import('../page-history');
  let trash: typeof import('../page-trash');
  let persistence: typeof import('./persistence');
  const ownedOrgs: string[] = [];

  beforeAll(async () => {
    if (process.env.NIBLEAF_IMPORT_LOCAL_ONLY === '1') expect(Reflect.get(globalThis, Symbol.for('nibleaf.import-network-attempts'))).toEqual([]);
    db = await import('@nibleaf/database');
    branches = await import('../branches');
    mintlify = await import('./mintlify');
    ghost = await import('./ghost');
    gitbook = await import('./gitbook');
    rehearsal = await import('./gitbook-rehearsal');
    pageActions = await import('../pages');
    pageHistory = await import('../page-history');
    trash = await import('../page-trash');
    persistence = await import('./persistence');
  }, 60_000);
  afterAll(async () => {
    if (process.env.NIBLEAF_IMPORT_LOCAL_ONLY === '1') {
      expect(Reflect.get(globalThis, Symbol.for('nibleaf.import-network-attempts'))).toEqual([]);
      console.info('Import safety worker: outside transport attempts 0.');
    }
    if (!db) return;
    await db.prisma.project.deleteMany({ where: { organizationId: { in: ownedOrgs } } });
    await db.prisma.organization.deleteMany({ where: { id: { in: ownedOrgs } } });
    await db.prisma.$disconnect();
  });

  const fixture = async () => {
    source.beforeRead = async () => undefined;
    source.files = new Map([
      ['docs.json', JSON.stringify({ navigation: [{ group: 'Guides', pages: ['intro'] }] })],
      ['intro.mdx', '---\ntitle: Introduction\n---\n# Imported content'],
    ]);
    const org = await db.prisma.organization.create({ data: { name: 'Synthetic import rehearsal' } });
    ownedOrgs.push(org.id);
    const project = await db.prisma.project.create({ data: { organizationId: org.id, name: 'Import rehearsal', slug: `import-${randomUUID()}` } });
    const main = await db.prisma.branch.create({ data: { projectId: project.id, name: 'main', isDefault: true } });
    const language = await db.prisma.language.create({ data: { projectId: project.id, code: 'en', label: 'English', isDefault: true } });
    const run = (sourceUrl?: string) =>
      mintlify.mintlifyImporter.run({
        organizationId: org.id,
        projectId: project.id,
        input: { repo: 'synthetic/docs', replaceExisting: false, sourceUrl },
      });
    return { org, project, main, language, run };
  };

  it('promotes Mintlify video, divider and source/app links with per-occurrence fidelity rows', async () => {
    const { project, run } = await fixture();
    source.files.set(
      'intro.mdx',
      '---\ntitle: Tour\n---\nTour\n\n<iframe src="https://youtu.be/abcdefghijk" title="Tour"></iframe>\n\n/\n\n<p>---</p>\n\n[Next](https://nibleaf.com/pages/next?lang=ar#start)\n\n<iframe src="https://frame.example.test/tour"></iframe>\n\n[Missing](/missing)',
    );
    source.files.set('next.mdx', 'Next page');
    source.files.set('docs.json', JSON.stringify({ navigation: [{ group: 'Guides', pages: ['intro', 'next'] }] }));
    const report = await run();
    const page = await db.prisma.page.findFirstOrThrow({ where: { projectId: project.id, slug: 'intro' } });
    expect(page.content).toContain('<iframe src="https://www.youtube-nocookie.com/embed/abcdefghijk" title="Tour"></iframe>');
    expect(page.content).toContain('\n\n---\n\n');
    expect(page.content).not.toContain('\n/\n');
    expect(page.content).toContain('[Next](https://nibleaf.com/pages/next?lang=ar#start)');
    expect(report.fidelityIssues).toEqual(
      expect.arrayContaining([
        { kind: 'link', page: 'intro', reference: '/missing' },
        { kind: 'embed', page: 'intro', reference: 'https://frame.example.test/tour' },
        { kind: 'link', page: 'intro', reference: 'https://nibleaf.com/pages/next' },
      ]),
    );
  });

  it('promotes literal code and authored src video metadata without spurious reports', async () => {
    const { project, run } = await fixture();
    const literal = 'Example:\n\n    [Next](https://help.test/next)\n    [Missing](https://help.test/missing)\n    ![Missing](./missing.png)';
    const video = '<video src="https://cdn.test/a.mp4" poster="/poster.jpg" title="Original" width="640" controls></video>';
    source.files.set('intro.mdx', `${literal}\n\n${video}`);
    source.files.set('next.mdx', 'Next page');
    source.files.set('docs.json', JSON.stringify({ navigation: [{ group: 'Guides', pages: ['intro', 'next'] }] }));
    const report = await run('https://help.test');
    const page = await db.prisma.page.findFirstOrThrow({ where: { projectId: project.id, slug: 'intro' } });
    expect(page.content).toBe(`${literal}\n\n${video}`);
    expect(report.fidelityIssues ?? []).toEqual([]);
    expect(report.warnings).toEqual([expect.stringMatching(/Mintlify dashboard/)]);
  });

  it('keeps foreign-language discovery out of English and decodes HTML lang entities', async () => {
    const { project, run } = await fixture();
    source.files.set(
      'docs.json',
      JSON.stringify({
        navigation: {
          languages: [
            { language: 'en', pages: ['intro'] },
            { language: 'ar', pages: ['ar/intro'] },
          ],
        },
      }),
    );
    const foreign = 'https://help.test/ar/hidden?lang=ar';
    source.files.set(
      'intro.mdx',
      `[Arabic](${foreign})\n\n[English](https://help.test/en/hidden?lang=en)\n\n<a href="https://nibleaf.com/pages/intro?x=1&amp;lang=ar">Arabic introduction</a>`,
    );
    source.files.set('ar/intro.mdx', 'Arabic introduction.');
    source.files.set('ar/hidden.mdx', 'Arabic hidden content.');
    source.files.set('en/hidden.mdx', 'English hidden content.');
    const report = await run('https://help.test');
    const english = await db.prisma.page.findMany({ where: { projectId: project.id, language: { code: 'en' } } });
    expect(english.some((page) => page.content === 'Arabic hidden content.')).toBe(false);
    expect(english.some((page) => page.content === 'English hidden content.')).toBe(true);
    expect(english.find((page) => page.slug === 'intro')?.content).toContain('<a href="/intro?x=1&amp;lang=ar">Arabic introduction</a>');
    expect(report.fidelityIssues).toContainEqual({ kind: 'link', page: 'intro', reference: 'https://help.test/ar/hidden' });
  });

  it('promotes an explicit Arabic link to the Arabic route, without English fallback', async () => {
    const { project, run } = await fixture();
    source.files.set(
      'docs.json',
      JSON.stringify({
        navigation: {
          languages: [
            { language: 'en', groups: [{ group: 'English', pages: ['intro', 'en/next'] }] },
            { language: 'ar', groups: [{ group: 'Arabic', pages: ['ar/next'] }] },
          ],
        },
      }),
    );
    source.files.set('intro.mdx', '[Next](https://nibleaf.com/pages/next?lang=ar#start)\n\n[Missing](https://nibleaf.com/pages/missing?lang=ar)');
    source.files.set('en/next.mdx', 'English destination.');
    source.files.set('ar/next.mdx', 'Arabic destination.');
    const report = await run();
    const imported = await db.prisma.page.findFirstOrThrow({ where: { projectId: project.id, slug: 'intro' } });
    expect(imported.content).toContain('[Next](/arabic/next?lang=ar#start)');
    const arabic = await db.prisma.page.findFirstOrThrow({ where: { projectId: project.id, path: 'arabic/next' }, include: { language: true } });
    expect(arabic.language.code).toBe('ar');
    expect(report.fidelityIssues).toContainEqual({ kind: 'link', page: 'intro', reference: 'https://nibleaf.com/pages/missing' });
  });

  it('keeps page IDs on preserving re-import after a version was promoted', async () => {
    const { project, main, run } = await fixture();
    await run();
    const page = await db.prisma.page.findFirstOrThrow({ where: { projectId: project.id, branchId: main.id, kind: 'PAGE' } });
    const version = await branches.createBranch(project.id, { name: 'v2' });
    const copy = await db.prisma.page.findFirstOrThrow({ where: { branchId: version.id, kind: 'PAGE' } });
    await db.prisma.page.update({ where: { id: copy.id }, data: { content: '# Promoted content' } });
    await branches.mergeBranch(project.id, version.id);
    expect((await db.prisma.page.findUniqueOrThrow({ where: { id: page.id } })).content).toBe('# Promoted content');
    await run();
    const reimported = await db.prisma.page.findFirstOrThrow({ where: { projectId: project.id, branchId: main.id, kind: 'PAGE' } });
    expect(reimported.id).toBe(page.id);
    expect(reimported.content).toBe('# Imported content');
    const again = await run();
    expect(again).toMatchObject({ imported: 0, updated: 1 });
    expect(await db.prisma.page.count({ where: { projectId: project.id } })).toBe(2);
    expect(await db.prisma.branch.count({ where: { projectId: project.id } })).toBe(1);
  });

  it('retains an edit committed while the pinned source was downloading', async () => {
    const { project, main, run } = await fixture();
    await run();
    const page = await db.prisma.page.findFirstOrThrow({ where: { projectId: project.id, branchId: main.id, kind: 'PAGE' } });
    let edited = false;
    source.beforeRead = async () => {
      if (edited) return;
      edited = true;
      await db.prisma.page.update({ where: { id: page.id }, data: { content: '# Owner edit during download' } });
    };
    await expect(run()).rejects.toMatchObject({ status: 409 });
    expect((await db.prisma.page.findUniqueOrThrow({ where: { id: page.id } })).content).toBe('# Owner edit during download');
    expect(await db.prisma.branch.count({ where: { projectId: project.id } })).toBe(1);
  });

  it('preserves comments and page identity when Ghost is re-imported', async () => {
    const { org, project, main } = await fixture();
    const input = { posts: [{ id: 'post', title: 'Welcome', slug: 'welcome', html: '<p>First</p>' }] };
    const run = () => ghost.ghostImporter.run({ organizationId: org.id, projectId: project.id, input });
    await run();
    const page = await db.prisma.page.findFirstOrThrow({ where: { projectId: project.id, branchId: main.id, kind: 'PAGE' } });
    const user = await db.prisma.user.create({ data: { name: 'Synthetic writer', email: `${randomUUID()}@example.test` } });
    try {
      const comment = await db.prisma.comment.create({
        data: { projectId: project.id, pageId: page.id, userId: user.id, body: 'Keep this discussion' },
      });
      input.posts = [{ id: 'post', title: 'Welcome', slug: 'welcome', html: '<p>Second</p>' }];
      await run();
      expect((await db.prisma.page.findUniqueOrThrow({ where: { id: page.id } })).content).toBe('Second');
      expect((await db.prisma.comment.findUniqueOrThrow({ where: { id: comment.id } })).pageId).toBe(page.id);
    } finally {
      await db.prisma.user.delete({ where: { id: user.id } });
    }
  });

  /** A site imported once from GitBook, with a comment, a page history entry, an
   *  audience grant and a second version hanging off its pages. */
  const importedGitBook = async () => {
    const { org, project, main, language } = await fixture();
    source.files = new Map([
      ['SUMMARY.md', '* [Home](README.md)\n\n## Guides\n\n* [Setup](setup/README.md)\n  * [Install](setup/install.md)\n'],
      ['README.md', '# Home\n\nFirst home.'],
      ['setup/README.md', '# Setup\n\nFirst setup.'],
      ['setup/install.md', '# Install\n\nFirst install.'],
    ]);
    const run = (replaceExisting?: boolean) =>
      gitbook.gitbookImporter.run({ organizationId: org.id, projectId: project.id, input: { repo: 'synthetic/docs', replaceExisting } });
    const pages = () =>
      db.prisma.page.findMany({
        where: { projectId: project.id, branchId: main.id },
        orderBy: { path: 'asc' },
        select: { id: true, path: true, content: true },
      });
    await run();
    const before = await pages();
    const install = before.find((page) => page.path === 'setup/install');
    if (!install) throw new Error('The GitBook fixture did not import its nested page.');
    const user = await db.prisma.user.create({ data: { name: 'Synthetic writer', email: `${randomUUID()}@example.test` } });
    const audience = await db.prisma.audience.create({ data: { projectId: project.id, name: 'Partners' } });
    /** Hangs a comment, a history entry and an audience grant on a page, and
     *  returns a reader of the page each one is on now. */
    const hangOn = async (pageId: string) => {
      const owned = { projectId: project.id, pageId };
      const comment = await db.prisma.comment.create({ data: { ...owned, userId: user.id, body: 'Keep this discussion' } });
      const revision = await db.prisma.pageRevision.create({
        data: { ...owned, userId: user.id, title: 'Earlier', content: 'Earlier text', contentBytes: 19, reason: 'autosave' },
      });
      const grant = await db.prisma.audienceGrant.create({ data: { ...owned, audienceId: audience.id, scopeKey: `PAGE:${pageId}` } });
      return async () => ({
        comment: (await db.prisma.comment.findUnique({ where: { id: comment.id } }))?.pageId,
        revision: (await db.prisma.pageRevision.findUnique({ where: { id: revision.id } }))?.pageId,
        grant: (await db.prisma.audienceGrant.findUnique({ where: { id: grant.id } }))?.pageId,
      });
    };
    const attached = await hangOn(install.id);
    const version = await branches.createBranch(project.id, { name: 'v2' });
    const versionKnowsItsSource = async () => (await branches.getMergePreview(project.id, version.id)).baselineComplete;
    return { project, main, language, before, install, user, run, pages, hangOn, attached, versionKnowsItsSource };
  };

  it.each([undefined, false])('keeps GitBook pages and what hangs off them on an ordinary re-import (replace=%s)', async (replaceExisting) => {
    const { before, install, user, run, pages, attached, versionKnowsItsSource } = await importedGitBook();
    try {
      source.files.set('setup/install.md', '# Install\n\nSecond install.');
      expect(await run(replaceExisting)).toMatchObject({ imported: 0, updated: 3 });
      const after = await pages();
      expect(after.map(({ id, path }) => ({ id, path }))).toEqual(before.map(({ id, path }) => ({ id, path })));
      expect(after.find((page) => page.id === install.id)?.content).toBe('Second install.');
      expect(await attached()).toEqual({ comment: install.id, revision: install.id, grant: install.id });
      expect(await versionKnowsItsSource()).toBe(true);
    } finally {
      await db.prisma.user.delete({ where: { id: user.id } });
    }
  });

  it('keeps what hangs off pages the GitBook repository does not have', async () => {
    const { project, main, language, install, user, run, hangOn, attached } = await importedGitBook();
    try {
      const own = await db.prisma.page.create({
        data: {
          projectId: project.id,
          branchId: main.id,
          languageId: language.id,
          title: 'Our notes',
          slug: 'our-notes',
          path: 'our-notes',
          content: 'Ours.',
        },
      });
      const ownAttached = await hangOn(own.id);
      // The repository drops Install, which has its own comment, history and grant.
      source.files.set('SUMMARY.md', '* [Home](README.md)\n\n## Guides\n\n* [Setup](setup/README.md)\n');
      source.files.delete('setup/install.md');
      source.files.set('setup/README.md', '# Setup\n\nSecond setup.');
      expect(await run()).toMatchObject({ imported: 0, updated: 2 });
      expect(await ownAttached()).toEqual({ comment: own.id, revision: own.id, grant: own.id });
      expect(await attached()).toEqual({ comment: install.id, revision: install.id, grant: install.id });
      const kept = await db.prisma.page.findMany({ where: { id: { in: [own.id, install.id] }, branchId: main.id }, select: { content: true } });
      expect(kept.map((page) => page.content).sort()).toEqual(['First install.', 'Ours.']);
    } finally {
      await db.prisma.user.delete({ where: { id: user.id } });
    }
  });

  it('still replaces every page when a GitBook import is asked to replace the draft', async () => {
    const { project, install, before, user, run, pages, attached, versionKnowsItsSource } = await importedGitBook();
    try {
      source.files.set('SUMMARY.md', '* [Home](README.md)\n');
      expect(await run(true)).toMatchObject({ imported: 1, updated: 0 });
      const after = await pages();
      expect(after.map((page) => page.path)).toEqual(['home']);
      expect(before.map((page) => page.id)).not.toContain(after[0]?.id);
      expect(await attached()).toEqual({ comment: undefined, revision: undefined, grant: undefined });
      expect(await versionKnowsItsSource()).toBe(false);
      const item = await db.prisma.pageTrash.findFirstOrThrow({ where: { projectId: project.id } });
      await trash.restorePageTrashItem(project.id, item.id);
      expect(await attached()).toEqual({ comment: install.id, revision: install.id, grant: install.id });
    } finally {
      await db.prisma.user.delete({ where: { id: user.id } });
    }
  });

  /** A site and a GitBook repository, with a preview that fails if it changed anything. */
  const previewable = async () => {
    const { org, project, main, language } = await fixture();
    source.files = new Map([
      ['.gitbook.yaml', 'redirects:\n  old-setup: setup/README.md\n'],
      ['SUMMARY.md', '* [Home](README.md)\n\n## Guides\n\n* [Setup](setup/README.md "Set up")\n  * [Install](setup/install.md)\n'],
      ['README.md', '---\ndescription: Start here\n---\n\n# Home\n\nSee [install](setup/install.md#steps).'],
      ['setup/README.md', '# Setup\n\n{% hint style="info" %}\nRead this.\n{% endhint %}'],
      ['setup/install.md', '---\nicon: rocket\nhidden: true\n---\n\n# Install\n\n## Steps\n\nRun it.'],
    ]);
    const scope = { organizationId: org.id, projectId: project.id };
    const pages = () => db.prisma.page.findMany({ where: { projectId: project.id }, orderBy: { id: 'asc' } });
    const state = async () => ({
      draft: await branches.captureImportDraft(project.id),
      pages: await pages(),
      branches: await db.prisma.branch.findMany({ where: { projectId: project.id }, orderBy: { id: 'asc' } }),
      assets: await db.prisma.asset.count({ where: { projectId: project.id } }),
      project: await db.prisma.project.findUniqueOrThrow({ where: { id: project.id } }),
    });
    const preview = async (replaceExisting = false) => {
      const before = await state();
      const report = await rehearsal.rehearseGitBookImport({ ...scope, input: { repo: 'synthetic/docs', replaceExisting } });
      expect(await state()).toEqual(before);
      return report;
    };
    const run = ({ guard, target }: Awaited<ReturnType<typeof preview>>) =>
      gitbook.gitbookImporter.run({
        ...scope,
        input: { repo: 'synthetic/docs', replaceExisting: target.replaceExisting, expected: guard },
      });
    const seed = (
      slug: string,
      fields: { title: string; kind?: 'PAGE' | 'GROUP'; content?: string; parentId?: string; path?: string; hidden?: boolean },
    ) => db.prisma.page.create({ data: { projectId: project.id, branchId: main.id, languageId: language.id, slug, path: slug, ...fields } });
    /** Saves a page the way the dashboard does, as a new writer. */
    const editAs = async (writer: string, path: string, content: string, branchId = main.id) => {
      const page = await db.prisma.page.findFirstOrThrow({ where: { projectId: project.id, branchId, path } });
      await pageActions.updatePage(project.id, page.id, { content }, writer);
    };
    /** The pages whose edits the import would overwrite. */
    const lost = async () => (await preview()).pages.filter(({ editedAt }) => editedAt).map(({ path }) => path);
    return { org, project, main, pages, preview, run, seed, editAs, lost };
  };
  type Previewable = Awaited<ReturnType<typeof previewable>>;

  it.each<[string, (site: Previewable) => Promise<unknown>, boolean]>([
    ['a first import', async () => undefined, false],
    [
      'another import after an edit',
      async ({ preview, run, project }) => {
        await run(await preview());
        await db.prisma.page.updateMany({ where: { projectId: project.id, slug: 'install' }, data: { content: 'Edited here.', title: 'Mine' } });
      },
      false,
    ],
    [
      'addresses that are taken',
      async ({ seed }) => {
        const group = await seed('setup', { title: 'Something else', kind: 'GROUP' });
        await seed('setup-2', { title: 'Another page' });
        await seed('install', { title: 'Existing install', parentId: group.id, path: 'setup/install' });
      },
      false,
    ],
    [
      'a draft it replaces',
      async ({ seed }) => {
        await seed('home', { title: 'Home', content: 'Old home.' });
        await seed('old', { title: 'Old page' });
      },
      true,
    ],
    [
      'Arabic titles and file names',
      async ({ seed }) => {
        source.files = new Map([
          ['SUMMARY.md', '* [البداية](README.md)\n* [دليل التثبيت](التثبيت.md)\n'],
          ['README.md', '# البداية\n\nراجع [التثبيت](التثبيت.md).'],
          ['التثبيت.md', '# دليل التثبيت\n\nشغّله.'],
        ]);
        await seed('البداية', { title: 'صفحة موجودة' });
      },
      false,
    ],
  ])('a GitBook preview writes nothing and predicts the import: %s', async (_case, prepare, replaceExisting) => {
    const site = await previewable();
    await prepare(site);
    const before = await site.pages();
    const report = await site.preview(replaceExisting);
    const summary = await site.run(report);
    const after = await site.pages();
    const byPath = new Map(after.map((page) => [`/${page.path}`, page]));
    expect(report.pages.length).toBeGreaterThan(1);
    for (const page of report.pages) expect(byPath.get(page.path)?.title).toBe(page.title);
    expect(summary.imported + summary.updated).toBe(report.pages.length);
    if (!replaceExisting) expect(summary.imported).toBe(report.pages.filter(({ status }) => status === 'new').length);
    const gone = before.filter((page) => page.kind === 'PAGE' && !byPath.has(`/${page.path}`)).map((page) => `/${page.path}`);
    expect(report.removed.map(({ path }) => path).sort()).toEqual(gone.sort());

    const again = await site.preview();
    if (report.pages.some(({ path, plannedPath }) => path !== plannedPath)) {
      // A page that had to take another address is added once more by the next import, and the preview says so.
      expect((await site.run(again)).imported).toBe(again.pages.filter(({ status }) => status === 'new').length);
    } else {
      // Nothing is left to change, so every field the preview compares was written as predicted.
      expect(again.pages.filter(({ status }) => status !== 'identical')).toEqual([]);
    }
  });

  const withWriter = async (work: (writer: string) => Promise<void>) => {
    const user = await db.prisma.user.create({ data: { name: 'Synthetic writer', email: `${randomUUID()}@example.test` } });
    try {
      await work(user.id);
    } finally {
      await db.prisma.user.delete({ where: { id: user.id } });
    }
  };

  it('lists an edit as lost until an import has replaced it, and only a later edit after that', async () => {
    await withWriter(async (writer) => {
      const { preview, run, editAs, lost } = await previewable();
      await run(await preview());
      await editAs(writer, 'setup', 'Edited here.');
      expect(await lost()).toEqual(['/setup']);
      await run(await preview());

      source.files.set('setup/README.md', '# Setup\n\nNewer text.');
      const newer = await preview();
      expect(newer.pages.find(({ path }) => path === '/setup')).toMatchObject({ status: 'changed', changes: ['text'] });
      expect(newer.pages.filter(({ editedAt }) => editedAt)).toEqual([]);

      // The repository catches up with an edit: the import changes nothing, and nothing is lost later.
      await editAs(writer, 'setup', 'Newer text.');
      await run(await preview());
      source.files.set('setup/README.md', '# Setup\n\nNewest text.');
      expect(await lost()).toEqual([]);

      await editAs(writer, 'setup', 'Edited again.');
      expect(await lost()).toEqual(['/setup']);
    });
  });

  it('lists an image replaced in the dashboard as an edit that would be lost', async () => {
    await withWriter(async (writer) => {
      const { preview, run, editAs } = await previewable();
      // Not in the repository, so nothing is downloaded and the reference stays as written.
      source.files.set('setup/README.md', '# Setup\n\n![Screen](screen.png)');
      await run(await preview());
      await editAs(writer, 'setup', '![Screen](https://images.example.test/mine.png)');
      const setup = (await preview()).pages.find(({ path }) => path === '/setup');
      expect(setup).toMatchObject({ status: 'changed', changes: ['images'], editedAt: expect.any(String) });
    });
  });

  it('lists an edit made in a version and promoted, and keeps the next save there in the page history', async () => {
    await withWriter(async (writer) => {
      const { project, main, preview, run, editAs, lost } = await previewable();
      await run(await preview());
      const setup = await db.prisma.page.findFirstOrThrow({ where: { projectId: project.id, branchId: main.id, path: 'setup' } });
      const version = await branches.createBranch(project.id, { name: 'v2' });
      await editAs(writer, 'setup', 'Edited in the version.', version.id);
      const copyRevision = await db.prisma.pageRevision.findFirstOrThrow({
        where: { projectId: project.id, page: { branchId: version.id, path: 'setup' } },
        select: { id: true, content: true },
      });
      expect(await lost()).toEqual([]);
      await branches.mergeBranch(project.id, version.id);
      expect(await lost()).toEqual(['/setup']);

      await editAs(writer, 'setup', 'Edited on main.');
      const history = await db.prisma.pageRevision.findMany({ where: { pageId: setup.id }, select: { id: true, content: true } });
      expect(history).toContainEqual(copyRevision);
      // The pre-promotion snapshot and the next save on main are separate from the version's own revision.
      expect(
        history
          .filter(({ id }) => id !== copyRevision.id)
          .map(({ content }) => content)
          .sort(),
      ).toEqual([setup.content, 'Edited in the version.'].sort());
      await run(await preview());
      source.files.set('setup/README.md', '# Setup\n\nNewer text.');
      expect(await lost()).toEqual([]);
    });
  });

  it('refuses a previewed GitBook import after the draft changed, and leaves the draft alone', async () => {
    const { pages, preview, run, seed } = await previewable();
    const page = await seed('home', { title: 'Home', content: 'Before.' });
    const report = await preview();
    await db.prisma.page.update({ where: { id: page.id }, data: { content: 'Written after the preview.' } });
    const edited = await pages();
    await expect(run(report)).rejects.toMatchObject({ code: 'import:rehearsal_outdated', status: 409 });
    expect(await pages()).toEqual(edited);
    expect(await db.prisma.branch.count({ where: { projectId: page.projectId } })).toBe(1);
  });

  /** What a person can leave on a page, all of it deleted with the page. */
  const ATTACHMENTS = ['comment', 'reader access grant', 'translation review', 'page history entry'] as const;
  type Attachment = (typeof ATTACHMENTS)[number];
  /** Leaves one thing on a page and returns a reader of the page it is on now. */
  const attach = async (projectId: string, pageId: string, userId: string, kind: Attachment): Promise<() => Promise<string | null | undefined>> => {
    const owned = { projectId, pageId };
    if (kind === 'comment') {
      const { id } = await db.prisma.comment.create({ data: { ...owned, userId, body: 'Keep this discussion' } });
      return async () => (await db.prisma.comment.findUnique({ where: { id } }))?.pageId;
    }
    if (kind === 'reader access grant') {
      const audience = await db.prisma.audience.create({ data: { projectId, name: `Partners ${randomUUID()}` } });
      const { id } = await db.prisma.audienceGrant.create({ data: { ...owned, audienceId: audience.id, scopeKey: `PAGE:${pageId}` } });
      return async () => (await db.prisma.audienceGrant.findUnique({ where: { id } }))?.pageId;
    }
    if (kind === 'translation review') {
      await db.prisma.pageTranslationReview.create({
        data: { ...owned, sourcePageId: 'source', sourceHash: 'hash', sourceTitle: 'Source', decision: 'reviewed', reviewedAt: new Date() },
      });
      return async () => (await db.prisma.pageTranslationReview.findUnique({ where: { pageId } }))?.pageId;
    }
    const { id } = await db.prisma.pageRevision.create({
      data: { ...owned, userId, title: 'Earlier', content: 'Earlier text', contentBytes: 19, reason: 'autosave' },
    });
    return async () => (await db.prisma.pageRevision.findUnique({ where: { id } }))?.pageId;
  };

  /** The page sign-up creates, untouched, on the site's default version and language. */
  const seedStarter = async (projectId: string) => {
    const scope = { projectId, isDefault: true };
    const branch = await db.prisma.branch.findFirstOrThrow({ where: scope });
    const language = await db.prisma.language.findFirstOrThrow({ where: scope });
    return db.prisma.page.create({
      data: {
        projectId,
        branchId: branch.id,
        languageId: language.id,
        slug: 'getting-started',
        path: 'getting-started',
        title: STARTER_GETTING_STARTED_TITLE,
        icon: STARTER_GETTING_STARTED_ICON,
        content: STARTER_GETTING_STARTED_CONTENT,
      },
    });
  };
  const pageExists = async (id: string) => (await db.prisma.page.count({ where: { id } })) === 1;

  const IMPORTERS = ['GitBook', 'Mintlify', 'Ghost'] as const;
  /** Imports one page into the site. */
  const importInto = async (
    importer: (typeof IMPORTERS)[number],
    scope: { organizationId: string; projectId: string; userId?: string },
    replaceExisting = false,
  ) => {
    if (importer === 'Ghost') {
      const input = { posts: [{ id: 'post', title: 'Welcome', slug: 'welcome', html: '<p>First</p>' }] };
      return ghost.ghostImporter.run({ ...scope, input });
    }
    const input = { repo: 'synthetic/docs', replaceExisting };
    if (importer === 'Mintlify') return mintlify.mintlifyImporter.run({ ...scope, input });
    source.files = new Map([
      ['SUMMARY.md', '* [Home](README.md)\n'],
      ['README.md', '# Home\n\nImported home.'],
    ]);
    return gitbook.gitbookImporter.run({ ...scope, input });
  };

  it.each(['GitBook', 'Mintlify'] as const)('%s moves removed pages to Trash on replace and keeps them through another replace', async (importer) => {
    const { org, project, main, language } = await fixture();
    const scope = { organizationId: org.id, projectId: project.id };
    const draft = { projectId: project.id, branchId: main.id, languageId: language.id };
    const group = await db.prisma.page.create({ data: { ...draft, kind: 'GROUP', slug: 'old', path: 'old', title: 'Old' } });
    const page = await db.prisma.page.create({
      data: {
        ...draft,
        parentId: group.id,
        title: 'Notes',
        slug: 'notes',
        path: 'old/notes',
        content: 'Our notes.',
        hidden: true,
        translationKey: 'notes',
      },
    });
    await db.prisma.pageRevision.create({
      data: { projectId: project.id, pageId: page.id, title: 'Earlier', content: 'Earlier text', contentBytes: 12, reason: 'autosave' },
    });
    const first = await importInto(importer, scope, true);
    expect(await pageExists(page.id)).toBe(false);
    const items = () => db.prisma.pageTrash.findMany({ where: { projectId: project.id }, select: { id: true, rootPageId: true, pageCount: true } });
    const removed = await items();
    expect(removed).toMatchObject([{ rootPageId: group.id, pageCount: 2 }]);
    expect(first).toMatchObject({ trashed: 1 });
    await importInto(importer, scope, true);
    expect(await items()).toEqual(removed);
    await trash.restorePageTrashItem(project.id, removed[0]?.id ?? '');
    expect(await db.prisma.page.findUnique({ where: { id: page.id } })).toMatchObject({
      ...draft,
      parentId: group.id,
      content: page.content,
      hidden: true,
      translationKey: page.translationKey,
      path: page.path,
    });
    expect(await revisionsOf(page.id)).toMatchObject([{ content: 'Earlier text' }]);
  });

  it.each([
    ['page', 1],
    ['group with children', 2],
    ['hidden page', 1],
    ['empty group', 0],
  ] as const)('counts the same removed pages in preview and result for a %s', async (kind, count) => {
    const { seed, preview, run } = await previewable();
    if (kind === 'page' || kind === 'hidden page') await seed('old', { title: 'Old', hidden: kind === 'hidden page' });
    else {
      const group = await seed('old', { kind: 'GROUP', title: 'Old' });
      for (const slug of ['one', 'two'].slice(0, count)) await seed(slug, { title: slug, parentId: group.id, path: `old/${slug}` });
    }
    const report = await preview(true);
    expect(report.removed).toHaveLength(count);
    expect((await run(report)).trashed).toBe(report.removed.length);
  });

  it.each([true, false])('restores guides/old after replacement (parent address kept=%s)', async (keepParent) => {
    const { project, main, seed, preview, run } = await previewable();
    const group = await seed('guides', { title: 'Guides', kind: 'GROUP' });
    await seed('a', { title: 'A', parentId: group.id, path: 'guides/a' });
    const old = await seed('old', { title: 'Old', parentId: group.id, path: 'guides/old' });
    source.files = new Map([['guides/a.md', '# A']]);
    await run(await preview(true));
    const parent = await db.prisma.page.findFirstOrThrow({ where: { projectId: project.id, branchId: main.id, path: 'guides' } });
    expect(parent.id).not.toBe(group.id);
    if (!keepParent) await trash.deletePage(project.id, parent.id);
    const item = await db.prisma.pageTrash.findFirstOrThrow({ where: { projectId: project.id, rootPageId: old.id } });
    expect(await trash.restorePageTrashItem(project.id, item.id)).toMatchObject({
      movedToTopLevel: !keepParent,
      page: { id: old.id, parentId: keepParent ? parent.id : null, path: keepParent ? 'guides/old' : 'old' },
    });
  });

  it('splits a Trash write on payload bytes before the 20-page limit', { timeout: 30_000 }, async () => {
    const { project, main, language } = await fixture();
    const draft = { projectId: project.id, branchId: main.id, languageId: language.id };
    await db.prisma.page.createMany({
      data: Array.from({ length: 14 }, (_, i) => ({ ...draft, title: 'Chapter', path: `p${i}`, slug: `p${i}` })),
    });
    await db.prisma.$executeRaw`UPDATE "page" SET content = repeat('x', 1900000) WHERE "projectId" = ${project.id}`;
    await db.prisma.$transaction(
      async (tx) => {
        const rows = await tx.page.findMany({ where: draft, select: { id: true, parentId: true } });
        const writes = vi.spyOn(tx.pageTrash, 'createMany');
        await trash.trashRemovedPages(tx, project.id, rows);
        expect(writes).toHaveBeenCalledTimes(2);
        expect(await tx.pageTrash.count({ where: draft })).toBe(14);
      },
      { timeout: 30_000 },
    );
  });

  it('discards staging and rolls back Trash when a statement times out during promotion', async () => {
    const { project, seed, preview, run } = await previewable();
    const original = await seed('old', { title: 'Old' });
    const report = await preview(true);
    const save = trash.trashRemovedPages;
    const timeout = vi.spyOn(trash, 'trashRemovedPages').mockImplementationOnce(async (tx, ...args) => {
      await save(tx, ...args);
      expect(await tx.pageTrash.count({ where: { projectId: project.id } })).toBe(1);
      await tx.$executeRaw`SET LOCAL statement_timeout = '10ms'`;
      await tx.$queryRaw`SELECT 1 FROM pg_sleep(1)`;
    });
    try {
      await expect(run(report)).rejects.toMatchObject({ code: 'import:timed_out' });
      expect(await pageExists(original.id)).toBe(true);
      expect(await db.prisma.pageTrash.count({ where: { projectId: project.id } })).toBe(0);
      expect(await db.prisma.branch.count({ where: { projectId: project.id } })).toBe(1);
    } finally {
      timeout.mockRestore();
    }
  });

  it('keeps the old language and lets Trash suffix a restored address the next import took', async () => {
    const { org, project, main, language } = await fixture();
    const scope = { organizationId: org.id, projectId: project.id };
    const arabic = await db.prisma.language.create({ data: { projectId: project.id, code: 'ar', label: 'Arabic' } });
    const draft = { projectId: project.id, branchId: main.id, title: 'Old', translationKey: 'old' };
    const original = await db.prisma.page.create({ data: { ...draft, languageId: language.id, slug: 'home', path: 'home' } });
    const translation = await db.prisma.page.create({ data: { ...draft, languageId: arabic.id, slug: 'intro', path: 'intro' } });
    await db.prisma.pageGitImportSource.create({
      data: { projectId: project.id, branchId: main.id, languageId: arabic.id, pageId: translation.id, path: 'ar/intro.md' },
    });
    await importInto('Mintlify', scope, true);
    await importInto('GitBook', scope, true);
    const restore = async (rootPageId: string) => {
      const item = await db.prisma.pageTrash.findFirstOrThrow({ where: { projectId: project.id, rootPageId } });
      return trash.restorePageTrashItem(project.id, item.id);
    };
    expect(await restore(original.id)).toMatchObject({ slugChanged: true, page: { id: original.id, path: 'home-2' } });
    expect(await db.prisma.pageGitImportSource.count({ where: { projectId: project.id } })).toBe(0);
    expect(await restore(translation.id)).toMatchObject({ page: { languageId: arabic.id, translationKey: 'old' } });
    expect(await db.prisma.pageGitImportSource.findFirst({ where: { projectId: project.id } })).toMatchObject({
      pageId: translation.id,
      path: 'ar/intro.md',
    });
    expect(await db.prisma.page.findFirst({ where: { projectId: project.id, path: 'home' } })).toMatchObject({ title: 'Home' });
  });

  it('rolls back earlier Trash batches and names a section too large for Trash', { timeout: 30_000 }, async () => {
    const { org, project, main, language } = await fixture();
    const draft = { projectId: project.id, branchId: main.id, languageId: language.id };
    // The first batch sorts before the oversized subtree.
    await db.prisma.page.createMany({
      data: Array.from({ length: 20 }, (_, i) => ({ ...draft, id: `a-${randomUUID()}`, title: 'Small', path: `old-${i}`, slug: `old-${i}` })),
    });
    const root = await db.prisma.page.create({ data: { ...draft, title: 'Manual', kind: 'GROUP', path: 'manual', slug: 'manual' } });
    await db.prisma.page.createMany({
      data: Array.from({ length: 14 }, (_, i) => ({ ...draft, parentId: root.id, title: 'Chapter', path: `manual/p${i}`, slug: `p${i}` })),
    });
    await db.prisma.$executeRaw`UPDATE "page" SET content = repeat('x', 1900000) WHERE "projectId" = ${project.id} AND "parentId" = ${root.id}`;
    const { importFailure } = await import('./import-failure');
    const error = await importInto('GitBook', { organizationId: org.id, projectId: project.id }, true).catch((cause) =>
      importFailure(cause, { projectId: project.id, importer: 'gitbook', progress: { stage: 'promote', mayHaveChanged: false } }),
    );
    expect(error).toMatchObject({ code: 'page:trash_too_large', details: { path: 'manual' } });
    expect(await db.prisma.pageTrash.count({ where: { projectId: project.id } })).toBe(0);
    expect(await db.prisma.page.count({ where: draft })).toBe(35);
    expect(await db.prisma.branch.count({ where: { projectId: project.id } })).toBe(1);
  });

  it.each(IMPORTERS)('%s removes an untouched starter page with nothing on it', async (importer) => {
    const { org, project } = await fixture();
    const starter = await seedStarter(project.id);
    expect((await importInto(importer, { organizationId: org.id, projectId: project.id })).imported).toBe(1);
    expect(await pageExists(starter.id)).toBe(false);
  });

  it.each(IMPORTERS.flatMap((importer) => ATTACHMENTS.map((kind) => [importer, kind] as const)))(
    '%s keeps an untouched starter page that has a %s',
    async (importer, kind) => {
      await withWriter(async (writer) => {
        const { org, project } = await fixture();
        const starter = await seedStarter(project.id);
        const on = await attach(project.id, starter.id, writer, kind);
        expect((await importInto(importer, { organizationId: org.id, projectId: project.id })).imported).toBe(1);
        expect(await pageExists(starter.id)).toBe(true);
        expect(await on()).toBe(starter.id);
        expect(await db.prisma.page.count({ where: { projectId: project.id, slug: 'getting-started' } })).toBe(1);
      });
    },
  );

  it('predicts in a GitBook preview that a starter page with a comment stays', async () => {
    await withWriter(async (writer) => {
      const { project, preview, run } = await previewable();
      const starter = await seedStarter(project.id);
      expect((await preview()).removed.map(({ path }) => path)).toEqual(['/getting-started']);
      const on = await attach(project.id, starter.id, writer, 'comment');
      const report = await preview();
      expect(report.removed).toEqual([]);
      await run(report);
      expect(await on()).toBe(starter.id);
    });
  });

  it.each(ATTACHMENTS)('refuses to delete a starter page that got a %s after the import had set it aside', async (kind) => {
    await withWriter(async (writer) => {
      const { project, language } = await fixture();
      const starter = await seedStarter(project.id);
      const draft = await branches.captureImportDraft(project.id);
      const staging = await branches.createImportReplacementBranch(project.id, 'mintlify', true);
      expect(await persistence.removeImportPlaceholders({ projectId: project.id, branchId: staging.id, languageId: language.id })).toBe(1);
      const on = await attach(project.id, starter.id, writer, kind);
      await expect(branches.promoteImportReplacementBranch(project.id, staging.id, undefined, draft, true)).rejects.toMatchObject({ status: 409 });
      expect(await on()).toBe(starter.id);
    });
  });

  // A page history entry is only ever written with its page, which the guard already covers.
  it.each(['comment', 'reader access grant', 'translation review'] as const)(
    'refuses a previewed GitBook import that replaces the draft once a page has a new %s',
    async (kind) => {
      await withWriter(async (writer) => {
        const { project, pages, preview, run, seed } = await previewable();
        const page = await seed('home', { title: 'Home', content: 'Before.' });
        const report = await preview(true);
        const on = await attach(project.id, page.id, writer, kind);
        const before = await pages();
        await expect(run(report)).rejects.toMatchObject({ code: 'import:rehearsal_outdated', status: 409 });
        expect(await pages()).toEqual(before);
        expect(await on()).toBe(page.id);
        expect(await db.prisma.branch.count({ where: { projectId: project.id } })).toBe(1);
        // The person previews again, sees it in the list, and may still go ahead.
        const again = await preview(true);
        await run(again);
        expect(await on()).toBeUndefined();
      });
    },
  );

  it('still runs a previewed GitBook import that keeps the draft after a comment', async () => {
    await withWriter(async (writer) => {
      const { project, preview, run, seed } = await previewable();
      const page = await seed('home', { title: 'Home', content: 'Before.' });
      const report = await preview();
      const on = await attach(project.id, page.id, writer, 'comment');
      await run(report);
      expect(await on()).toBe(page.id);
    });
  });

  it.each(['GitBook', 'Mintlify'] as const)('refuses a replacing %s import when a comment arrives while it downloads', async (importer) => {
    await withWriter(async (writer) => {
      const { org, project } = await fixture();
      const page = await seedStarter(project.id);
      if (importer === 'GitBook') source.files = new Map([['README.md', '# Home\n\nImported home.']]);
      let on: Awaited<ReturnType<typeof attach>> | undefined;
      source.beforeRead = async () => {
        on ??= await attach(project.id, page.id, writer, 'comment');
      };
      const scope = { organizationId: org.id, projectId: project.id, input: { repo: 'synthetic/docs', replaceExisting: true } };
      await expect(importer === 'GitBook' ? gitbook.gitbookImporter.run(scope) : mintlify.mintlifyImporter.run(scope)).rejects.toMatchObject({
        status: 409,
      });
      expect(await on?.()).toBe(page.id);
      expect(await db.prisma.pageTrash.count({ where: { projectId: project.id } })).toBe(0);
      expect(await db.prisma.branch.count({ where: { projectId: project.id } })).toBe(1);
    });
  });

  /** Starts `act` while `write` is done but not committed, commits once `act` waits for a lock, and returns what `act` threw. */
  const committedDuring = async <T>(write: (tx: Prisma.TransactionClient) => Promise<T>, act: () => Promise<unknown>) => {
    let done: (value: T) => void = () => undefined;
    let release: () => void = () => undefined;
    const uncommitted = new Promise<T>((resolve) => {
      done = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const writing = db.prisma.$transaction(
      async (tx) => {
        done(await write(tx));
        await gate;
      },
      { timeout: 30_000 },
    );
    const written = await Promise.race([uncommitted, writing.then(() => uncommitted)]);
    const outcome = act().then(
      (value) => ({ value, error: null as unknown }),
      (error: unknown) => ({ value: undefined, error }),
    );
    try {
      const waiting = async () => {
        const rows = await db.prisma.$queryRaw<Array<{ waiting: boolean }>>`
          SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock') AS waiting`;
        return rows[0]?.waiting;
      };
      await vi.waitFor(async () => expect(await waiting()).toBe(true), { timeout: 10_000, interval: 20 });
    } finally {
      release();
      await writing;
    }
    return { written, ...(await outcome) };
  };

  // The comment is written but not committed when the promotion takes its snapshot,
  // so no read inside the promotion can see it: the delete itself has to fail.
  it.each([
    ['replacing the draft', false],
    ['removing a starter page', true],
  ])('loses no comment committed at the same moment as an import %s', async (_case, preserveExisting) => {
    await withWriter(async (writer) => {
      const { project, language } = await fixture();
      const page = await seedStarter(project.id);
      const draft = await branches.captureImportDraft(project.id);
      const staging = await branches.createImportReplacementBranch(project.id, 'gitbook', preserveExisting);
      if (preserveExisting) {
        const target = { projectId: project.id, branchId: staging.id, languageId: language.id };
        expect(await persistence.removeImportPlaceholders(target)).toBe(1);
      }
      const { written, error } = await committedDuring(
        (tx) => tx.comment.create({ data: { projectId: project.id, pageId: page.id, userId: writer, body: 'Just now' } }),
        () => branches.promoteImportReplacementBranch(project.id, staging.id, undefined, draft, preserveExisting),
      );
      expect(error).toMatchObject({ status: 409 });
      expect((await db.prisma.comment.findUnique({ where: { id: written.id } }))?.pageId).toBe(page.id);
      expect(await pageExists(page.id)).toBe(true);
    });
  });

  // The promotion's first statement waits for the site's row, which has changed by
  // the time it gets it: PostgreSQL fails that raw query with 40001.
  it.each([
    ['replaces', false],
    ['keeps', true],
  ])('answers 409 when the site changes just as an import that %s the draft starts to promote', async (_verb, preserveExisting) => {
    const { project } = await fixture();
    const page = await seedStarter(project.id);
    const draft = await branches.captureImportDraft(project.id);
    const staging = await branches.createImportReplacementBranch(project.id, 'gitbook', preserveExisting);
    const { error } = await committedDuring(
      (tx) => tx.project.update({ where: { id: project.id }, data: { name: 'Renamed just now' } }),
      () => branches.promoteImportReplacementBranch(project.id, staging.id, undefined, draft, preserveExisting),
    );
    expect(error).toMatchObject({ status: 409 });
    expect(await pageExists(page.id)).toBe(true);
  });

  /** The one page an importer writes with `importInto`, on the site's default version. */
  const importedPage = (projectId: string, importer: (typeof IMPORTERS)[number]) =>
    db.prisma.page.findFirstOrThrow({
      where: { projectId, kind: 'PAGE', slug: { GitBook: 'home', Mintlify: 'intro', Ghost: 'welcome' }[importer], branch: { isDefault: true } },
    });
  const revisionsOf = (pageId: string) =>
    db.prisma.pageRevision.findMany({
      where: { pageId },
      orderBy: { createdAt: 'desc' },
      select: { title: true, content: true, hidden: true, userId: true },
    });
  /** Every way to import again. Ghost has no replacing import. */
  const AGAIN = [...IMPORTERS.map((importer) => [importer, false] as const), ['GitBook', true] as const, ['Mintlify', true] as const];

  it.each(AGAIN)('%s keeps a page hidden that was hidden in Nibleaf (replace=%s)', async (importer, replaceExisting) => {
    const { org, project } = await fixture();
    const scope = { organizationId: org.id, projectId: project.id };
    await importInto(importer, scope);
    await db.prisma.page.update({ where: { id: (await importedPage(project.id, importer)).id }, data: { hidden: true } });
    await importInto(importer, scope, replaceExisting);
    expect((await importedPage(project.id, importer)).hidden).toBe(true);
  });

  it.each([false, true])('previews a page hidden in Nibleaf as it will be after the import (replace=%s)', async (replaceExisting) => {
    const { project, preview, run } = await previewable();
    await run(await preview());
    const setup = { projectId: project.id, path: 'setup' };
    await db.prisma.page.updateMany({ where: setup, data: { hidden: true } });
    const report = await preview(replaceExisting);
    expect(report.pages.find(({ path }) => path === '/setup')).toMatchObject({ status: 'identical' });
    await run(report);
    expect(await db.prisma.page.findFirstOrThrow({ where: setup })).toMatchObject({ hidden: true });
  });

  // Without a SUMMARY.md a folder is a page when it has a README, and a group when it has none.
  it.each([
    ['group', 'page', 'guides/README.md'],
    ['page', 'group', 'guides/start.md'],
  ] as const)('keeps an address hidden when a replacing import turns its %s into a %s, and previews it so', async (was, becomes, file) => {
    const { project, main, preview, run, seed } = await previewable();
    const kind = { group: 'GROUP', page: 'PAGE' } as const;
    const guides = await seed('guides', { title: 'Guides', kind: kind[was] });
    await db.prisma.page.update({ where: { id: guides.id }, data: { hidden: true } });
    source.files = new Map([
      ['README.md', '# Home'],
      ['guides/start.md', '# Start'],
      [file, '# Guides'],
    ]);
    const report = await preview(true);
    const seen = (rows: ReturnType<typeof previewed.rows>) =>
      rows.map(({ path, kind, hidden }) => ({ path, kind, hidden })).sort((a, b) => a.path.localeCompare(b.path));
    const expected = seen(previewed.rows());
    await run(report);
    const imported = seen(await db.prisma.page.findMany({ where: { projectId: project.id, branchId: main.id } }));
    expect(imported).toContainEqual({ path: 'guides', kind: kind[becomes], hidden: true });
    expect(await db.prisma.pageRevision.count({ where: { page: { projectId: project.id, branchId: main.id, path: 'guides' } } })).toBe(0);
    expect(await db.prisma.pageTrash.findFirst({ where: { projectId: project.id, rootPageId: guides.id } })).toMatchObject({
      kind: kind[was],
      pageCount: 1,
    });
    expect(expected).toEqual(imported);
  });

  it('hides a page on a re-import once its GitBook file says hidden, and shows no page again by itself', async () => {
    const { project, preview, run } = await previewable();
    await run(await preview());
    const setup = () => db.prisma.page.findFirstOrThrow({ where: { projectId: project.id, path: 'setup' } });
    expect((await setup()).hidden).toBe(false);
    source.files.set('setup/README.md', '---\nhidden: true\n---\n\n# Setup');
    await run(await preview());
    expect((await setup()).hidden).toBe(true);
    source.files.set('setup/README.md', '# Setup');
    await run(await preview());
    expect((await setup()).hidden).toBe(true);
  });

  it.each(['GitBook', 'Mintlify'] as const)('%s keeps a replaced group’s settings in History for restore', async (importer) => {
    await withWriter(async (writer) => {
      const { org, project, main, language } = await fixture();
      if (importer === 'GitBook') source.files = new Map([['guides/start.md', '# Start']]);
      const scope = { organizationId: org.id, projectId: project.id, userId: writer, input: { repo: 'synthetic/docs', replaceExisting: true } };
      const replace = () => (importer === 'GitBook' ? gitbook.gitbookImporter.run(scope) : mintlify.mintlifyImporter.run(scope));
      const group = () =>
        db.prisma.page.findFirstOrThrow({ where: { projectId: project.id, branchId: main.id, languageId: language.id, kind: 'GROUP' } });
      await replace();
      await replace();
      const before = await group();
      expect(await revisionsOf(before.id)).toEqual([]);
      const settings = { title: 'Our guides', description: 'Start here', icon: 'Book', hidden: true, config: { hideToc: true } };
      await db.prisma.page.update({ where: { id: before.id }, data: settings });
      await replace();
      const after = await group();
      expect(after.id).not.toBe(before.id);
      expect(after).toMatchObject({ path: before.path, title: before.title, hidden: true });
      const revisions = await db.prisma.pageRevision.findMany({ where: { pageId: after.id } });
      expect(revisions).toMatchObject([{ ...settings, userId: writer }]);
      const selection = { source: 'revision' as const, entryId: revisions[0]?.id ?? '' };
      const { expectedUpdatedAt } = await pageHistory.comparePageHistory(project.id, after.id, selection);
      await pageHistory.restorePageHistory(project.id, after.id, { ...selection, expectedUpdatedAt }, writer);
      expect(await group()).toMatchObject({ ...settings, id: after.id, path: before.path });
    });
  });

  it.each(AGAIN)('%s leaves the text it overwrites in the page history, and it can be restored (replace=%s)', async (importer, replaceExisting) => {
    await withWriter(async (writer) => {
      const { org, project } = await fixture();
      const scope = { organizationId: org.id, projectId: project.id, userId: writer };
      await importInto(importer, scope);
      const before = await importedPage(project.id, importer);
      // Written without a history entry of its own, as every save between two entries is.
      await db.prisma.page.update({ where: { id: before.id }, data: { title: 'Our title', content: 'Our text.' } });
      await importInto(importer, scope, replaceExisting);
      const after = await importedPage(project.id, importer);
      expect(after.content).toBe(before.content);
      expect(await revisionsOf(after.id)).toMatchObject([{ title: 'Our title', content: 'Our text.', userId: writer }]);

      const { entries } = await pageHistory.listPageHistory(project.id, after.id, { source: 'revision' });
      const selection = { source: 'revision' as const, entryId: entries[0]?.id ?? '' };
      const { expectedUpdatedAt } = await pageHistory.comparePageHistory(project.id, after.id, selection);
      await pageHistory.restorePageHistory(project.id, after.id, { ...selection, expectedUpdatedAt }, writer);
      expect(await importedPage(project.id, importer)).toMatchObject({ id: after.id, title: 'Our title', content: 'Our text.' });
    });
  });

  it.each(IMPORTERS)('%s adds nothing to the history of a page it does not change', async (importer) => {
    const { org, project } = await fixture();
    const scope = { organizationId: org.id, projectId: project.id };
    await importInto(importer, scope);
    await importInto(importer, scope);
    expect(await revisionsOf((await importedPage(project.id, importer)).id)).toEqual([]);
  });

  it.each(AGAIN)(
    '%s names a page whose text is too large for the page history, and still imports (replace=%s)',
    async (importer, replaceExisting) => {
      const { org, project } = await fixture();
      const scope = { organizationId: org.id, projectId: project.id };
      await importInto(importer, scope);
      const before = await importedPage(project.id, importer);
      await db.prisma.page.update({ where: { id: before.id }, data: { content: 'x'.repeat(PAGE_REVISION_MAX_BYTES + 1) } });
      const summary = await importInto(importer, scope, replaceExisting);
      const after = await importedPage(project.id, importer);
      expect(after.content).toBe(before.content);
      expect(await revisionsOf(after.id)).toEqual([]);
      expect(summary.warnings).toContainEqual(expect.stringMatching(new RegExp(`512 KB.*/${before.path}`)));
    },
  );

  it('keeps one history entry of a page a Mintlify import overwrites in another version', async () => {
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
    source.files.set('old.mdx', '---\ntitle: Old\n---\nImported old.');
    await run();
    const old = await db.prisma.page.findFirstOrThrow({ where: { projectId: project.id, slug: 'old', branch: { name: 'v1' } } });
    expect(await revisionsOf(old.id)).toEqual([]);
    await db.prisma.page.update({ where: { id: old.id }, data: { title: 'Our old', content: 'Our old text.' } });
    await run();
    expect(await db.prisma.page.findUniqueOrThrow({ where: { id: old.id } })).toMatchObject({ title: 'Old', content: 'Imported old.' });
    expect(await revisionsOf(old.id)).toMatchObject([{ title: 'Our old', content: 'Our old text.' }]);
  });

  // A Mintlify import writes a page of another version twice: its title first, its text once every address is known.
  it.each(['old', 'added'])('refuses a Mintlify import that would replace text saved in another version while it ran (page %s)', async (slug) => {
    await withWriter(async (writer) => {
      const { org, project, run } = await fixture();
      const versions = (pages: string[]) =>
        JSON.stringify({
          navigation: {
            versions: [
              { version: 'v2', default: true, pages: ['intro'] },
              { version: 'v1', pages },
            ],
          },
        });
      source.files.set('docs.json', versions(['old', 'last']));
      for (const name of ['old', 'added', 'last']) source.files.set(`${name}.mdx`, `---\ntitle: ${name}\n---\nImported ${name}.`);
      await run();
      const inVersion = (name: string) => db.prisma.page.findFirst({ where: { projectId: project.id, slug: name, branch: { name: 'v1' } } });
      const old = await inVersion('old');
      await pageActions.updatePage(project.id, old?.id ?? '', { title: 'Our old', content: 'Our old text.' }, writer);

      source.files.set('docs.json', versions(['old', 'added', 'last']));
      const again = () =>
        mintlify.mintlifyImporter.run({
          organizationId: org.id,
          projectId: project.id,
          userId: writer,
          input: { repo: 'synthetic/docs', replaceExisting: true },
        });
      let saved = false;
      // Source reads can finish before any title is written. Edit between reservation and the deferred content write.
      const reserve = persistence.reserveImportPage;
      const reservation = vi.spyOn(persistence, 'reserveImportPage').mockImplementation(async (target, page) => {
        const result = await reserve(target, page);
        if (!saved && page.slug === slug && old) {
          expect(target.branchId).not.toBe(old.branchId);
          const live =
            slug === 'old'
              ? old
              : await pageActions.createPage(project.id, { branchId: old.branchId, languageId: old.languageId, title: 'Added', slug }, writer);
          await pageActions.updatePage(project.id, live.id, { content: 'Saved during the import.' }, writer);
          saved = true;
        }
        return result;
      });
      try {
        await expect(again()).rejects.toMatchObject({ status: 409 });
      } finally {
        reservation.mockRestore();
      }
      expect(saved).toBe(true);
      const kept = await inVersion(slug);
      expect(kept?.content).toBe('Saved during the import.');

      // The next import replaces it, and leaves it in the history.
      await again();
      expect((await inVersion(slug))?.content).toBe(`Imported ${slug}.`);
      expect((await revisionsOf(kept?.id ?? '')).map(({ content }) => content)).toContain('Saved during the import.');
    });
  });

  it.each([
    [false, true],
    [true, false],
  ])('refuses a GitBook import with another choice than the previewed one (previewed replace=%s, sent replace=%s)', async (previewed, sent) => {
    const { org, project, pages, preview, seed } = await previewable();
    await seed('home', { title: 'Home', content: 'Before.' });
    const { guard } = await preview(previewed);
    const before = await pages();
    const input = { repo: 'synthetic/docs', replaceExisting: sent, expected: guard };
    await expect(gitbook.gitbookImporter.run({ organizationId: org.id, projectId: project.id, input })).rejects.toMatchObject({
      code: 'import:rehearsal_outdated',
      status: 409,
      details: { reason: 'preview_mismatch' },
    });
    expect(await pages()).toEqual(before);
    expect(await db.prisma.branch.count({ where: { projectId: project.id } })).toBe(1);
  });
});
