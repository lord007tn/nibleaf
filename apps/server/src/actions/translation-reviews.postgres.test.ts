import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parseFrontmatter, serializeGitPage } from './importers/content';

vi.mock('./platform-events', () => ({ logFirstContentEdit: vi.fn() }));

/** Real PostgreSQL: the fingerprint, the conditional write and the copies between versions are SQL. */
describe.skipIf(process.env.TRANSLATION_REVIEW_POSTGRES !== '1')('translation reviews in PostgreSQL', () => {
  let db: typeof import('@nibleaf/database');
  let reviews: typeof import('./translation-reviews');
  let branches: typeof import('./branches');
  let pages: typeof import('./pages');
  const organizations: string[] = [];
  const users: string[] = [];

  const person = async (name = 'Fictional reviewer') => {
    const user = await db.prisma.user.create({ data: { name, email: `translation-${randomUUID()}@nibleaf.test` } });
    users.push(user.id);
    return user.id;
  };
  let reviewer: string;

  beforeAll(async () => {
    db = await import('@nibleaf/database');
    reviews = await import('./translation-reviews');
    branches = await import('./branches');
    pages = await import('./pages');
    reviewer = await person();
  }, 120_000);
  afterAll(async () => {
    await db?.prisma.project.deleteMany({ where: { organizationId: { in: organizations } } });
    await db?.prisma.organization.deleteMany({ where: { id: { in: organizations } } });
    await db?.prisma.user.deleteMany({ where: { id: { in: users } } });
    await db?.prisma.$disconnect();
  }, 60_000);

  /** English (default) and Arabic, each with a `guide` page at the same address. */
  const fixture = async (content = 'Kept for 7 days.') => {
    const org = await db.prisma.organization.create({ data: { name: 'Fictional translations' } });
    organizations.push(org.id);
    const project = await db.prisma.project.create({ data: { organizationId: org.id, name: 'Translations', slug: `translations-${randomUUID()}` } });
    const main = await db.prisma.branch.create({ data: { projectId: project.id, name: 'main', isDefault: true } });
    const english = await db.prisma.language.create({ data: { projectId: project.id, code: 'en', label: 'English', isDefault: true, position: 0 } });
    const arabic = await db.prisma.language.create({
      data: { projectId: project.id, code: 'ar', label: 'العربية', direction: 'RTL', position: 1 },
    });
    const add = (languageId: string, path: string, body: string) =>
      db.prisma.page.create({ data: { projectId: project.id, branchId: main.id, languageId, title: path, slug: path, path, content: body } });
    const source = await add(english.id, 'guide', content);
    const translation = await add(arabic.id, 'guide', 'تُحفظ لمدة 7 أيام.');
    return { projectId: project.id, main, english, arabic, source, translation, add };
  };
  const stateOf = async (projectId: string, pageId: string) => (await reviews.getPageTranslation(projectId, pageId)).state;
  /** Review the page as a person would: against the version the comparison shows. */
  const review = async (projectId: string, pageId: string, decision: 'reviewed' | 'intentional' = 'reviewed', userId = reviewer) => {
    const { sourcePageId, sourceHash } = await reviews.getTranslationChanges(projectId, pageId);
    return reviews.reviewTranslation(projectId, pageId, { decision, sourcePageId, expectedSourceHash: sourceHash }, userId);
  };
  const setContent = (id: string, content: string) => db.prisma.page.update({ where: { id }, data: { content } });

  it('goes from not reviewed to reviewed, out of date when the source changes, and back when the change is undone', async () => {
    const f = await fixture();
    expect(await reviews.getPageTranslation(f.projectId, f.source.id)).toEqual({ state: 'source', source: null, review: null });
    expect(await reviews.getPageTranslation(f.projectId, f.translation.id)).toEqual({
      state: 'unreviewed',
      source: { id: f.source.id, label: 'English', direction: 'LTR' },
      review: null,
    });
    expect(await reviews.getTranslationChanges(f.projectId, f.translation.id)).toMatchObject({ diff: { status: 'no-baseline' } });

    const reviewed = await review(f.projectId, f.translation.id);
    expect(reviewed).toMatchObject({ state: 'current', review: { decision: 'reviewed', reviewedBy: 'Fictional reviewer' } });
    // Stored in UTC, whatever the session's time zone is.
    expect(Math.abs(Date.now() - Date.parse(reviewed.review?.reviewedAt ?? ''))).toBeLessThan(60_000);
    expect((await reviews.getTranslationStatus(f.projectId)).total).toBe(0);

    // A plain write, as importers and Git sync do: nothing tells the reviews about it.
    await setContent(f.source.id, '# Backups\n\nKept for 14 days.');
    expect(await stateOf(f.projectId, f.translation.id)).toBe('outdated');
    expect(await reviews.getTranslationStatus(f.projectId)).toEqual({
      languages: [{ languageId: f.arabic.id, outdated: 1, unreviewed: 0 }],
      items: [{ pageId: f.translation.id, languageId: f.arabic.id, title: 'guide', state: 'outdated' }],
      total: 1,
    });
    const changes = await reviews.getTranslationChanges(f.projectId, f.translation.id);
    expect(changes.highlights?.numbers).toEqual({ removed: ['7'], added: ['14'], more: 0 });
    expect(changes).toMatchObject({ title: null, description: null, diff: { status: 'changed' } });

    await setContent(f.source.id, 'Kept for 7 days.');
    expect(await stateOf(f.projectId, f.translation.id)).toBe('current');
  });

  it('shows only the changed passages, each under its heading, with the title and description', async () => {
    const section = (name: string, days: number) => `## ${name}\n\n${'Filler.\n\n'.repeat(10)}Kept for ${days} days.\n`;
    const f = await fixture(`${section('First', 7)}\n${section('Second', 7)}\n${section('Third', 7)}`);
    await review(f.projectId, f.translation.id);
    await db.prisma.page.update({
      where: { id: f.source.id },
      data: { title: 'Guide 2', description: 'New', content: `${section('First', 14)}\n${section('Second', 7)}\n${section('Third', 30)}` },
    });
    const { diff, title, description } = await reviews.getTranslationChanges(f.projectId, f.translation.id);
    expect(title).toEqual({ before: 'guide', after: 'Guide 2' });
    expect(description).toEqual({ before: '', after: 'New' });
    if (diff.status !== 'changed') throw new Error(diff.status);
    expect(diff.hunks.map((hunk) => hunk.heading)).toEqual(['First', 'Third']);
    expect(diff.hunks.map((hunk) => hunk.lines.filter((line) => line.kind !== 'same'))).toEqual([
      [
        { kind: 'removed', text: 'Kept for 7 days.' },
        { kind: 'added', text: 'Kept for 14 days.' },
      ],
      [
        { kind: 'removed', text: 'Kept for 7 days.' },
        { kind: 'added', text: 'Kept for 30 days.' },
      ],
    ]);
  });

  it('ignores settings, address, icon, visibility and line endings', async () => {
    const f = await fixture('One\nTwo');
    await review(f.projectId, f.translation.id);
    await db.prisma.page.update({
      where: { id: f.source.id },
      data: { icon: 'book', hidden: true, position: 9, description: '', config: { sidebarTitle: 'Short' }, content: 'One\r\nTwo' },
    });
    expect(await stateOf(f.projectId, f.translation.id)).toBe('current');
    expect((await reviews.getTranslationChanges(f.projectId, f.translation.id)).diff).toEqual({ status: 'equal' });
  });

  it.each([
    ['blank lines around the text', 'One\nTwo', '\n \t\nOne\nTwo \n\n'],
    ['old Mac line endings', 'One\nTwo', 'One\rTwo\r'],
    ['blank lines before a code block, whose opening spaces stay', '    One\nTwo', '\n    One\nTwo\n'],
    ['blank lines on a page with no text', '', ' \n\n'],
  ])('ignores %s', async (_name, before, after) => {
    const f = await fixture(before);
    await review(f.projectId, f.translation.id);
    await db.prisma.page.update({ where: { id: f.source.id }, data: { content: after, title: ' guide ', description: ' \n' } });
    expect(await stateOf(f.projectId, f.translation.id)).toBe('current');
    expect((await reviews.getTranslationChanges(f.projectId, f.translation.id)).diff).toEqual({ status: 'equal' });
  });

  it.each([
    ['spaces that open the first line', '    One\nTwo'],
    ['spaces that end a line inside the text', 'One  \nTwo'],
    ['a blank line inside the text', 'One\n\nTwo'],
  ])('counts %s', async (_name, after) => {
    const f = await fixture('One\nTwo');
    await review(f.projectId, f.translation.id);
    await setContent(f.source.id, after);
    expect(await stateOf(f.projectId, f.translation.id)).toBe('outdated');
  });

  it('stays current when the source goes through Git sync with only a new icon', async () => {
    const f = await fixture('Kept for 7 days.');
    const source = await db.prisma.page.update({ where: { id: f.source.id }, data: { description: 'Backups: "daily"' } });
    await review(f.projectId, f.translation.id);
    // What a pull stores: the frontmatter's fields, and the rest of the file as it is.
    const pull = (content: string) => {
      const { meta, body } = parseFrontmatter(serializeGitPage({ ...source, content, icon: 'book' }));
      return db.prisma.page.update({
        where: { id: f.source.id },
        data: { title: meta.title, description: meta.description, icon: meta.icon, content: body },
      });
    };
    // The stored text does change on the way; that is what must not count.
    expect((await pull(source.content)).content).not.toBe(source.content);
    expect(await stateOf(f.projectId, f.translation.id)).toBe('current');

    // A real change in such a file shows only itself.
    await pull('Kept for 14 days.\n');
    const changes = await reviews.getTranslationChanges(f.projectId, f.translation.id);
    expect(changes).toMatchObject({ title: null, description: null });
    expect(changes.diff.status === 'changed' && changes.diff.hunks.map((hunk) => hunk.lines)).toEqual([
      [
        { kind: 'removed', text: 'Kept for 7 days.' },
        { kind: 'added', text: 'Kept for 14 days.' },
      ],
    ]);
  });

  it('refuses a review of text the source no longer has, and writes nothing', async () => {
    const f = await fixture();
    const shown = await reviews.getTranslationChanges(f.projectId, f.translation.id);
    const body = { decision: 'reviewed' as const, sourcePageId: shown.sourcePageId, expectedSourceHash: shown.sourceHash };
    await setContent(f.source.id, 'Kept for 14 days.');
    const refused = { status: 409, details: { reason: 'source_changed' } };
    await expect(reviews.reviewTranslation(f.projectId, f.translation.id, body, reviewer)).rejects.toMatchObject(refused);
    await expect(
      reviews.reviewTranslation(f.projectId, f.translation.id, { ...body, sourcePageId: f.translation.id }, reviewer),
    ).rejects.toMatchObject(refused);
    expect(await db.prisma.pageTranslationReview.count({ where: { projectId: f.projectId } })).toBe(0);

    // A save still in flight while the review is written: the page is out of date once it commits.
    await db.prisma.$transaction(async (tx) => {
      await tx.page.update({ where: { id: f.source.id }, data: { content: 'Kept for 30 days.' } });
      await review(f.projectId, f.translation.id);
    });
    expect(await stateOf(f.projectId, f.translation.id)).toBe('outdated');
  });

  it('keeps "different on purpose" only until the source changes', async () => {
    const f = await fixture();
    expect(await review(f.projectId, f.translation.id, 'intentional')).toMatchObject({ state: 'current', review: { decision: 'intentional' } });
    await setContent(f.source.id, 'Changed.');
    expect(await reviews.getPageTranslation(f.projectId, f.translation.id)).toMatchObject({
      state: 'outdated',
      review: { decision: 'intentional' },
    });
  });

  it('starts tracking only the unreviewed pages of one language, and names nobody', async () => {
    const f = await fixture();
    const french = await db.prisma.language.create({ data: { projectId: f.projectId, code: 'fr', label: 'Français', position: 2 } });
    await f.add(f.english.id, 'faq', 'Questions');
    const faq = await f.add(f.arabic.id, 'faq', 'أسئلة');
    const other = await f.add(french.id, 'faq', 'Questions');
    await review(f.projectId, f.translation.id);
    await setContent(f.source.id, 'Changed.');

    expect(await reviews.startTracking(f.projectId, f.arabic.id)).toEqual({ count: 1 });
    // The page that was out of date still is.
    expect(await stateOf(f.projectId, f.translation.id)).toBe('outdated');
    expect(await reviews.getPageTranslation(f.projectId, faq.id)).toMatchObject({
      state: 'current',
      review: { decision: 'baseline', reviewedBy: null },
    });
    expect(await stateOf(f.projectId, other.id)).toBe('unreviewed');
    expect(await reviews.startTracking(f.projectId, f.arabic.id)).toEqual({ count: 0 });
    await expect(reviews.startTracking(f.projectId, f.english.id)).rejects.toMatchObject({ status: 409 });
  });

  it('keeps reviews in a new version, and brings a newer one back when it is promoted', async () => {
    const f = await fixture();
    await f.add(f.english.id, 'faq', 'Questions');
    const faq = await f.add(f.arabic.id, 'faq', 'أسئلة');
    await review(f.projectId, f.translation.id);
    const version = await branches.createBranch(f.projectId, { name: 'v2' });
    const inVersion = (path: string, languageId: string) =>
      db.prisma.page.findFirstOrThrow({ where: { projectId: f.projectId, branchId: version.id, path, languageId } });
    const guideCopy = await inVersion('guide', f.arabic.id);
    const faqCopy = await inVersion('faq', f.arabic.id);
    expect(await stateOf(f.projectId, guideCopy.id)).toBe('current');
    expect(await stateOf(f.projectId, faqCopy.id)).toBe('unreviewed');
    // The copy's review follows the copy of the source.
    expect(await db.prisma.pageTranslationReview.findUniqueOrThrow({ where: { pageId: guideCopy.id } })).toMatchObject({
      sourcePageId: (await inVersion('guide', f.english.id)).id,
    });

    // Reviewed in the version: reaches main. Reviewed again on main since the fork: main's newer review stays.
    await review(f.projectId, faqCopy.id);
    // A page written in the version, whose source is a copy that folds into main's page.
    await db.prisma.page.create({
      data: {
        projectId: f.projectId,
        branchId: version.id,
        languageId: f.english.id,
        title: 'New',
        slug: 'new',
        path: 'new',
        content: 'New',
      },
    });
    const added = await db.prisma.page.create({
      data: { projectId: f.projectId, branchId: version.id, languageId: f.arabic.id, title: 'جديد', slug: 'new', path: 'new', content: 'جديد' },
    });
    await review(f.projectId, added.id);
    await review(f.projectId, f.translation.id, 'intentional');

    const preview = await branches.getMergePreview(f.projectId, version.id);
    await branches.mergeBranch(f.projectId, version.id, { confirmPreview: preview.fingerprint });
    expect(await stateOf(f.projectId, faq.id)).toBe('current');
    expect(await stateOf(f.projectId, added.id)).toBe('current');
    expect(await reviews.getPageTranslation(f.projectId, f.translation.id)).toMatchObject({ state: 'current', review: { decision: 'intentional' } });
    const sources = await db.prisma.pageTranslationReview.findMany({ where: { projectId: f.projectId }, select: { sourcePageId: true } });
    expect(sources).toHaveLength(3);
    // Every review names a page that still exists.
    expect(await db.prisma.page.count({ where: { id: { in: sources.map((row) => row.sourcePageId) } } })).toBe(3);
  });

  it.each(['version', 'main'])('keeps reviews through a promote when a linked page was renamed in the %s', async (renamedIn) => {
    const f = await fixture('See [setup](/setup).');
    const setup = await f.add(f.english.id, 'setup', 'Setup');
    const faqSource = await f.add(f.english.id, 'faq', 'Also [setup](/setup).');
    const faq = await f.add(f.arabic.id, 'faq', 'أسئلة');
    await review(f.projectId, f.translation.id);
    await review(f.projectId, faq.id);
    // Behind before the version exists: the promote must not hide that.
    await setContent(faqSource.id, 'New text, [setup](/setup).');
    const version = await branches.createBranch(f.projectId, { name: 'v2' });
    const setupCopy = await db.prisma.page.findFirstOrThrow({ where: { branchId: version.id, path: 'setup', languageId: f.english.id } });
    await pages.updatePage(f.projectId, renamedIn === 'version' ? setupCopy.id : setup.id, { slug: 'install' }, reviewer);

    const preview = await branches.getMergePreview(f.projectId, version.id);
    await branches.mergeBranch(f.projectId, version.id, { confirmPreview: preview.fingerprint });
    expect((await db.prisma.page.findUniqueOrThrow({ where: { id: f.source.id } })).content).toBe('See [setup](/install).');
    expect(await stateOf(f.projectId, f.translation.id)).toBe('current');
    expect(await stateOf(f.projectId, faq.id)).toBe('outdated');
  });

  it('promotes a version without reviews as before, and writes none', async () => {
    const f = await fixture();
    const version = await branches.createBranch(f.projectId, { name: 'v2' });
    await db.prisma.page.updateMany({ where: { branchId: version.id, languageId: f.english.id }, data: { content: 'Changed in v2.' } });
    const preview = await branches.getMergePreview(f.projectId, version.id);
    await branches.mergeBranch(f.projectId, version.id, { confirmPreview: preview.fingerprint });
    expect((await db.prisma.page.findUniqueOrThrow({ where: { id: f.source.id } })).content).toBe('Changed in v2.');
    expect(await db.prisma.pageTranslationReview.count({ where: { projectId: f.projectId } })).toBe(0);
  });

  it('does not call a translation out of date because a link in its source was rewritten', async () => {
    const f = await fixture('See [setup](/setup).');
    const setup = await f.add(f.english.id, 'setup', 'Setup');
    await f.add(f.english.id, 'faq', 'Also [setup](/setup).');
    const faq = await f.add(f.arabic.id, 'faq', 'أسئلة');
    await review(f.projectId, f.translation.id);
    await review(f.projectId, faq.id);
    await db.prisma.page.updateMany({
      where: { projectId: f.projectId, path: 'faq', languageId: f.english.id },
      data: { content: 'New text, [setup](/setup).' },
    });

    await pages.updatePage(f.projectId, setup.id, { slug: 'install' }, reviewer);
    expect((await db.prisma.page.findUniqueOrThrow({ where: { id: f.source.id } })).content).toBe('See [setup](/install).');
    expect(await stateOf(f.projectId, f.translation.id)).toBe('current');
    // Behind before the move, and still behind after it.
    expect(await stateOf(f.projectId, faq.id)).toBe('outdated');
    // The stored text moved with the hash, so the next comparison shows only the next change.
    await setContent(f.source.id, 'See [setup](/install) first.');
    expect((await reviews.getTranslationChanges(f.projectId, f.translation.id)).highlights?.links).toEqual({ removed: [], added: [], more: 0 });
  });

  it('answers 404 for a page of another site', async () => {
    const [mine, theirs] = [await fixture(), await fixture()];
    const body = { decision: 'reviewed' as const, sourcePageId: theirs.source.id, expectedSourceHash: '0'.repeat(32) };
    await expect(reviews.getPageTranslation(mine.projectId, theirs.translation.id)).rejects.toMatchObject({ status: 404 });
    await expect(reviews.getTranslationChanges(mine.projectId, theirs.translation.id)).rejects.toMatchObject({ status: 404 });
    await expect(reviews.reviewTranslation(mine.projectId, theirs.translation.id, body, reviewer)).rejects.toMatchObject({ status: 404 });
    await expect(reviews.startTracking(mine.projectId, theirs.arabic.id)).rejects.toMatchObject({ status: 404 });
    expect(await db.prisma.pageTranslationReview.count({ where: { projectId: theirs.projectId } })).toBe(0);
  });

  it('keeps a review when its reviewer is deleted, and removes it with its page', async () => {
    const f = await fixture();
    const leaving = await person('Fictional leaver');
    await review(f.projectId, f.translation.id, 'reviewed', leaving);
    await db.prisma.user.delete({ where: { id: leaving } });
    expect(await reviews.getPageTranslation(f.projectId, f.translation.id)).toMatchObject({ state: 'current', review: { reviewedBy: null } });
    await db.prisma.page.delete({ where: { id: f.translation.id } });
    expect(await db.prisma.pageTranslationReview.count({ where: { projectId: f.projectId } })).toBe(0);
  });

  it('tracks a source over 512 KB without comparing it', async () => {
    const f = await fixture('x'.repeat(512 * 1024 + 1));
    await review(f.projectId, f.translation.id);
    expect(await stateOf(f.projectId, f.translation.id)).toBe('current');
    await setContent(f.source.id, 'Short now.');
    expect(await stateOf(f.projectId, f.translation.id)).toBe('outdated');
    expect(await reviews.getTranslationChanges(f.projectId, f.translation.id)).toMatchObject({ diff: { status: 'too-large' }, highlights: null });
  });

  it('answers for 2,000 source pages of 20 KB in 3 languages', { timeout: 120_000 }, async () => {
    const f = await fixture();
    const targets = [f.arabic.id];
    for (const code of ['fr', 'de']) {
      targets.push((await db.prisma.language.create({ data: { projectId: f.projectId, code, label: code } })).id);
    }
    const fill = (languageId: string, repeats: number) => db.prisma.$executeRaw`
      INSERT INTO "page" ("id", "projectId", "branchId", "languageId", "title", "slug", "path", "content", "updatedAt")
      SELECT ${languageId}::text || '-' || n, ${f.projectId}, ${f.main.id}, ${languageId}, 'Page ' || n, 'p' || n, 'p' || n,
        (SELECT string_agg(md5(n || '-' || k), ' ') FROM generate_series(1, ${repeats}::int) k), now()
      FROM generate_series(1, 2000) n`;
    // 33 characters each: about 20 KB.
    await fill(f.english.id, 620);
    for (const languageId of targets) {
      await fill(languageId, 1);
      expect(await reviews.startTracking(f.projectId, languageId)).toEqual({ count: languageId === f.arabic.id ? 2001 : 2000 });
    }
    const started = performance.now();
    expect((await reviews.getTranslationStatus(f.projectId)).total).toBe(0);
    const elapsed = performance.now() - started;
    process.stdout.write(`translation status, 2,000 sources of 20 KB, 3 languages: ${Math.round(elapsed)} ms\n`);
    // A generous ceiling for a shared runner; the line above records the real time.
    expect(elapsed).toBeLessThan(10_000);
  });
});
