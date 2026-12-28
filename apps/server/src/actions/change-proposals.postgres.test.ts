import { randomUUID } from 'node:crypto';
import { MemberRole } from '@nibleaf/shared/constants';
import type { SiteSnapshot } from '@nibleaf/shared/site';
import { Hono } from 'hono';
import { contextStorage } from 'hono/context-storage';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@nibleaf/bullmq', () => ({ createJob: vi.fn(async () => undefined), QueueNames: { PUBLISH: 'publish', SEARCH: 'search' } }));
vi.mock('../../../worker/src/lib/publish-activation', () => ({ recordPublishReady: vi.fn(async () => undefined) }));
vi.mock('../../../worker/src/lib/notify', () => ({ notifyDeployment: vi.fn(async () => undefined) }));

// Runs inside an approval that holds the project lock, just before it settles
// what the draft becomes.
const hooks = vi.hoisted(() => ({ beforeMerge: undefined as (() => Promise<void>) | undefined }));
vi.mock('@/lib/page-history', async (original) => {
  const actual = await original<typeof import('@/lib/page-history')>();
  return {
    ...actual,
    snapshotPage: async (...args: Parameters<typeof actual.snapshotPage>) => {
      const hook = hooks.beforeMerge;
      hooks.beforeMerge = undefined;
      await hook?.();
      return actual.snapshotPage(...args);
    },
  };
});

const CONTENT = 'Intro for {{product}}.\n\nOpen teh settings.\n\nThe end.';
const FIXED = CONTENT.replace('teh', 'the');
const LIVE_FIXED = 'Intro for Acme.\n\nOpen the settings.\n\nThe end.';

/** Opt in only against a migrated test database. Every row is synthetic and
 *  cleanup is limited to the ids this suite created. */
describe.skipIf(process.env.CHANGE_PROPOSALS_POSTGRES !== '1')('change proposals in PostgreSQL', () => {
  let db: typeof import('@nibleaf/database');
  let proposals: typeof import('./change-proposals');
  let deployments: typeof import('./deployments');
  let pages: typeof import('./pages');
  let publicSites: typeof import('./sites');
  let worker: {
    handlePublishJobs: (job: {
      data: { deploymentId: string; projectId: string; auto: false; skipGrammarChecks?: boolean };
      opts: { attempts: number };
      attemptsMade: number;
    }) => Promise<{ pages: number }>;
  };
  const sites: string[] = [];
  const users: string[] = [];

  beforeAll(async () => {
    vi.stubEnv('ANALYTICS_MODE', 'disabled');
    db = await import('@nibleaf/database');
    proposals = await import('./change-proposals');
    deployments = await import('./deployments');
    pages = await import('./pages');
    publicSites = await import('./sites');
    // Resolve at runtime: server declaration builds must not emit worker declarations beside its sources.
    worker = await import(new URL('../../../worker/src/processors/publish.ts', import.meta.url).href);
  }, 120_000);
  afterEach(() => {
    hooks.beforeMerge = undefined;
  });
  afterAll(async () => {
    await db?.prisma.notification.deleteMany({ where: { userId: { in: users } } });
    await db?.prisma.project.deleteMany({ where: { organizationId: { in: sites } } });
    await db?.prisma.platformEvent.deleteMany({ where: { projectId: { in: sites } } });
    await db?.prisma.organization.deleteMany({ where: { id: { in: sites } } });
    await db?.prisma.user.deleteMany({ where: { id: { in: users } } });
    await db?.prisma.$disconnect();
    vi.unstubAllEnvs();
  }, 60_000);

  /** Run the real publish worker on one publish. */
  const build = (siteId: string, deploymentId: string) =>
    worker.handlePublishJobs({
      data: { deploymentId, projectId: siteId, auto: false, skipGrammarChecks: true },
      opts: { attempts: 1 },
      attemptsMade: 0,
    });

  const publishAll = async (siteId: string, userId: string) => {
    const { id } = await deployments.createDeployment(siteId, siteId, userId, {});
    await build(siteId, id);
    return id;
  };

  const snapshotOf = async (deploymentId: string) =>
    (await db.prisma.deployment.findUniqueOrThrow({ where: { id: deploymentId } })).snapshot as unknown as SiteSnapshot;

  /** A published site in two languages, with a member at each role. */
  const site = async () => {
    const id = `proposals-${randomUUID()}`;
    sites.push(id);
    await db.prisma.organization.create({ data: { id, name: id, slug: id } });
    await db.prisma.project.create({
      data: { id, name: 'Acme docs', slug: id, organizationId: id, config: { variables: [{ key: 'product', value: 'Acme' }] } },
    });
    const team = {} as Record<'owner' | 'editor' | 'editor2' | 'viewer', { id: string; name: string; role: string }>;
    for (const [key, role] of [
      ['owner', MemberRole.OWNER],
      ['editor', MemberRole.MEMBER],
      ['editor2', MemberRole.MEMBER],
      ['viewer', MemberRole.VIEWER],
    ] as const) {
      const user = await db.prisma.user.create({ data: { name: key, email: `${key}-${id}@example.invalid`, emailVerified: true } });
      users.push(user.id);
      await db.prisma.member.create({
        data: { organizationId: id, userId: user.id, role: key === 'owner' ? 'owner' : 'viewer', orgRole: key === 'owner' ? 'owner' : 'member' },
      });
      if (key !== 'owner') await db.prisma.projectMember.create({ data: { organizationId: id, projectId: id, userId: user.id, role } });
      team[key] = { id: user.id, name: key, role };
    }
    const branch = await db.prisma.branch.create({ data: { projectId: id, name: 'main', isDefault: true } });
    const english = await db.prisma.language.create({ data: { projectId: id, code: 'en', label: 'English', isDefault: true } });
    const arabic = await db.prisma.language.create({ data: { projectId: id, code: 'ar', label: 'العربية', direction: 'RTL', position: 1 } });
    const page = (slug: string, content: string, languageId: string) =>
      db.prisma.page.create({ data: { projectId: id, branchId: branch.id, languageId, title: slug, slug, path: slug, content } });
    const guide = await page('guide', CONTENT, english.id);
    const other = await page('other', 'Live other', english.id);
    const dalil = await page('dalil', 'نص منشور', arabic.id);
    const liveId = await publishAll(id, team.owner.id);
    return { id, team, guide, other, dalil, liveId };
  };
  type Site = Awaited<ReturnType<typeof site>>;

  const propose = async (
    s: Site,
    change: { page?: 'guide' | 'other' | 'dalil'; title?: string; content?: string; by?: keyof Site['team']; reviewer?: keyof Site['team'] } = {},
  ) => {
    const pageId = s[change.page ?? 'guide'].id;
    const { title, description, content } = await proposals.getProposalBase(s.id, pageId);
    const created = await proposals.createChangeProposal(s.id, s.team[change.by ?? 'viewer'], {
      pageId,
      base: { title, description, content },
      title: change.title ?? title,
      description,
      content: change.content ?? content.replace('teh', 'the'),
      reviewerId: s.team[change.reviewer ?? 'editor'].id,
    });
    return created.id;
  };
  const review = async (s: Site, id: string) => {
    const { revision, scopeHash } = await proposals.getChangeProposal(s.id, id, s.team.editor);
    if (!scopeHash) throw new Error('nothing to approve');
    return { revision, scopeHash };
  };
  const approve = async (s: Site, id: string, by: keyof Site['team'] = 'editor', body?: { revision: number; scopeHash: string }) =>
    proposals.approveChangeProposal(s.id, s.id, id, s.team[by], body ?? (await review(s, id)));
  const draftOf = (pageId: string) => db.prisma.page.findUniqueOrThrow({ where: { id: pageId } });
  const publishes = (s: Site) => db.prisma.deployment.count({ where: { projectId: s.id } });
  /** Until another session waits for a lock with a statement like this one. */
  const untilWaiting = async (statement: string) => {
    for (const deadline = Date.now() + 5000; Date.now() < deadline; ) {
      const [row] = await db.prisma.$queryRaw<Array<{ waiting: number }>>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE ${statement}`;
      if ((row?.waiting ?? 0) > 0) return true;
    }
    return false;
  };
  /** The changelog as someone signed out reads it. */
  const changelog = async (siteId: string) => {
    const app = new Hono();
    app.use(contextStorage());
    app.get('/', async (ctx) =>
      ctx.json({ entries: await publicSites.getSiteChangelog(siteId), feed: (await publicSites.getSiteChangelogRss(siteId)).body }),
    );
    return (await (await app.request('/')).json()) as { entries: Array<{ version: number; title: string }>; feed: string };
  };
  /** Run with shorter limits on the publish lock. */
  const withBounds = async (bounds: Partial<typeof deployments.publishLockBounds>, run: () => Promise<void>) => {
    const usual = { ...deployments.publishLockBounds };
    Object.assign(deployments.publishLockBounds, bounds);
    try {
      await run();
    } finally {
      Object.assign(deployments.publishLockBounds, usual);
    }
  };
  /** Run while another change, such as a page move, holds the site. */
  const whileHeld = (siteId: string, run: () => Promise<void>) =>
    db.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "project" WHERE id = ${siteId} FOR NO KEY UPDATE`;
        await run();
      },
      { timeout: 20_000 },
    );

  it('puts one page live, without any other page, language, setting or navigation change', async () => {
    const s = await site();
    const before = await snapshotOf(s.liveId);
    // Unpublished work everywhere else, and in the proposed page itself.
    await db.prisma.page.update({ where: { id: s.other.id }, data: { content: 'UNPUBLISHED other', title: 'UNPUBLISHED title', hidden: true } });
    await db.prisma.page.update({ where: { id: s.dalil.id }, data: { content: 'مسودة غير منشورة' } });
    await db.prisma.page.update({
      where: { id: s.guide.id },
      data: { content: `${CONTENT}\n\nUNPUBLISHED ending.`, config: { sidebarTitle: 'UNPUBLISHED' }, position: 9 },
    });
    await db.prisma.page.create({
      data: {
        projectId: s.id,
        branchId: s.guide.branchId,
        languageId: s.guide.languageId,
        title: 'UNPUBLISHED new',
        slug: 'new',
        path: 'new',
        content: 'UNPUBLISHED new',
      },
    });
    await db.prisma.project.update({
      where: { id: s.id },
      data: {
        name: 'UNPUBLISHED name',
        config: { variables: [{ key: 'product', value: 'UNPUBLISHED' }], redirects: [{ from: '/a', to: '/guide' }] },
      },
    });

    const { deploymentId } = await approve(s, await propose(s));
    await build(s.id, deploymentId);

    const after = await snapshotOf(deploymentId);
    expect(JSON.stringify(after)).not.toMatch(/UNPUBLISHED|مسودة/);
    expect(after.project).toEqual(before.project);
    expect(after.openapi).toEqual(before.openapi);
    const changed = (snapshot: SiteSnapshot) => snapshot.pages.find((page) => page.id === s.guide.id);
    expect(after.pages.filter((page) => page.id !== s.guide.id)).toEqual(before.pages.filter((page) => page.id !== s.guide.id));
    expect(changed(after)).toEqual({ ...changed(before), content: LIVE_FIXED, updatedAt: expect.any(String) });
    // Every draft is still there.
    expect((await draftOf(s.other.id)).content).toBe('UNPUBLISHED other');
    expect((await draftOf(s.dalil.id)).content).toBe('مسودة غير منشورة');
    expect((await draftOf(s.guide.id)).content).toBe(`${FIXED}\n\nUNPUBLISHED ending.`);
  }, 60_000);

  it('keeps the correction in the next full publish, with the variables as written', async () => {
    const s = await site();
    const id = await propose(s);
    const { deploymentId } = await approve(s, id);
    await build(s.id, deploymentId);
    expect((await draftOf(s.guide.id)).content).toBe(FIXED);
    expect(await proposals.getChangeProposal(s.id, id, s.team.viewer)).toMatchObject({ state: 'published', deployment: { version: 2 } });
    const history = await db.prisma.pageRevision.findMany({ where: { pageId: s.guide.id } });
    expect(history.map(({ content, reason }) => ({ content, reason }))).toEqual([{ content: CONTENT, reason: 'before-restore' }]);
    await db.prisma.page.update({ where: { id: s.other.id }, data: { content: 'New other' } });
    const next = await snapshotOf(await publishAll(s.id, s.team.owner.id));
    expect(next.pages.map(({ content }) => content)).toEqual(expect.arrayContaining([LIVE_FIXED, 'New other']));
  }, 60_000);

  it("never shows the author another person's unpublished text", async () => {
    const s = await site();
    expect((await proposals.getProposalBase(s.id, s.guide.id)).content).toBe(CONTENT);
    await db.prisma.page.update({ where: { id: s.guide.id }, data: { content: `${CONTENT}\n\nUNPUBLISHED` } });
    expect((await proposals.getProposalBase(s.id, s.guide.id)).content).toBe('Intro for Acme.\n\nOpen teh settings.\n\nThe end.');
  }, 60_000);

  it('refuses the author, other people, a Viewer and an approver who lost their role', async () => {
    const s = await site();
    const id = await propose(s);
    const body = await review(s, id);
    const own = await propose(s, { by: 'owner' });
    const ownBody = await review(s, own);
    const refused = { code: 'proposal:not_reviewer' };
    for (const by of ['viewer', 'editor2', 'owner'] as const) await expect(approve(s, id, by, body)).rejects.toMatchObject(refused);
    await expect(approve(s, own, 'owner', ownBody)).rejects.toMatchObject(refused);
    // Even when the stored approver is the author.
    await db.prisma.changeProposal.update({ where: { id: own }, data: { reviewerId: s.team.owner.id } });
    await expect(approve(s, own, 'owner', ownBody)).rejects.toMatchObject(refused);
    await db.prisma.projectMember.updateMany({ where: { projectId: s.id, userId: s.team.editor.id }, data: { role: MemberRole.VIEWER } });
    await expect(approve(s, id, 'editor', body)).rejects.toMatchObject(refused);
    await db.prisma.projectMember.updateMany({ where: { projectId: s.id, userId: s.team.editor.id }, data: { role: MemberRole.MEMBER } });
    await db.prisma.user.update({ where: { id: s.team.editor.id }, data: { suspendedAt: new Date() } });
    await expect(approve(s, id, 'editor', body)).rejects.toMatchObject(refused);
    expect(await publishes(s)).toBe(1);
    expect((await draftOf(s.guide.id)).content).toBe(CONTENT);
  }, 60_000);

  // Hiding a language works without a publish, so the live snapshot still lists it.
  it('tells readers nothing about an approved change in the changelog, not even the title of a page in a hidden language', async () => {
    const s = await site();
    await build(s.id, (await approve(s, await propose(s, { title: 'Install {{product}}' }))).deploymentId);
    await db.prisma.language.updateMany({ where: { projectId: s.id, code: 'ar' }, data: { enabled: false } });
    await build(s.id, (await approve(s, await propose(s, { page: 'dalil', title: 'SECRET' }))).deploymentId);
    const { entries, feed } = await changelog(s.id);
    expect(entries.map(({ version, title }) => [version, title])).toEqual([
      [3, 'Published v3'],
      [2, 'Published v2'],
      [1, 'Published v1'],
    ]);
    expect(feed.match(/<item>\s*<title>.*<\/title>/g)).toHaveLength(3);
    expect(feed).toContain('<title>Published v3</title>');
    expect(JSON.stringify(entries) + feed).not.toMatch(/SECRET|Install|viewer|editor|owner|undefined|<title><\/title>/);
  }, 60_000);

  it('refuses an edit made between reading and approving, without creating a publish', async () => {
    const s = await site();
    const id = await propose(s);
    const body = await review(s, id);
    await proposals.updateChangeProposal(s.id, id, s.team.viewer, {
      expectedRevision: 1,
      title: 'guide',
      description: null,
      content: `${FIXED}\n\nNot reviewed.`,
      reviewerId: s.team.editor.id,
    });
    await expect(approve(s, id, 'editor', body)).rejects.toMatchObject({ code: 'proposal:revision_changed' });
    await expect(approve(s, id, 'editor', { ...body, revision: 2 })).rejects.toMatchObject({ code: 'proposal:revision_changed' });
    expect(await publishes(s)).toBe(1);
    expect((await draftOf(s.guide.id)).content).toBe(CONTENT);
  }, 60_000);

  it('writes nothing when the draft changed the same lines', async () => {
    const s = await site();
    const id = await propose(s);
    await db.prisma.page.update({ where: { id: s.guide.id }, data: { content: CONTENT.replace('teh', 'your') } });
    const draft = await draftOf(s.guide.id);
    await expect(approve(s, id)).rejects.toMatchObject({ code: 'proposal:draft_conflict' });
    expect(await draftOf(s.guide.id)).toEqual(draft);
    expect(await publishes(s)).toBe(1);
    expect(await db.prisma.pageRevision.count({ where: { pageId: s.guide.id } })).toBe(0);
    expect((await db.prisma.changeProposal.findUniqueOrThrow({ where: { id } })).status).toBe('OPEN');
  }, 60_000);

  it('waits for a running publish, and two approvals at once create one', async () => {
    const s = await site();
    const id = await propose(s);
    const running = await deployments.createDeployment(s.id, s.id, s.team.owner.id, {});
    await expect(approve(s, id)).rejects.toMatchObject({ code: 'publish:busy' });
    await build(s.id, running.id);
    const body = await review(s, id);
    const results = await Promise.allSettled([approve(s, id, 'editor', body), approve(s, id, 'editor', body)]);
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(results.find(({ status }) => status === 'rejected')).toMatchObject({ reason: { code: 'proposal:closed' } });
    expect(await publishes(s)).toBe(3);
    expect(await db.prisma.changeProposalEvent.count({ where: { proposalId: id, type: 'approved' } })).toBe(1);
  }, 60_000);

  it('makes a full publish that starts during an approval wait for it, so it includes the correction', async () => {
    const s = await site();
    const id = await propose(s);
    let full: Promise<{ id: string }> | undefined;
    hooks.beforeMerge = async () => {
      full = deployments.createDeployment(s.id, s.id, s.team.owner.id, {});
      // It waits for the project row this approval holds.
      expect(await untilWaiting('%FROM "project"%FOR NO KEY UPDATE%')).toBe(true);
    };
    const { version } = await approve(s, id);
    const next = await db.prisma.deployment.findUniqueOrThrow({ where: { id: (await full)?.id ?? '' } });
    expect(next.version).toBe(version + 1);
    expect(JSON.stringify(next.approvedSnapshot)).toContain('Open the settings.');
  }, 60_000);

  // Both used to report success, and the approval put the content just rolled back live again.
  it('makes a rollback that starts during an approval wait for it, so the rollback is what ends up live', async () => {
    const s = await site();
    await db.prisma.page.update({ where: { id: s.other.id }, data: { content: 'Bad other' } });
    await publishAll(s.id, s.team.owner.id);
    const id = await propose(s);
    let rollback: ReturnType<typeof deployments.rollbackDeployment> | undefined;
    let waited = false;
    hooks.beforeMerge = async () => {
      rollback = deployments.rollbackDeployment(s.id, s.id, s.liveId, s.team.owner.id);
      waited = await untilWaiting('%FROM "project"%FOR NO KEY UPDATE%');
    };
    const approved = await approve(s, id);
    const restored = await rollback;
    expect(waited).toBe(true);
    expect(restored?.version).toBe(approved.version + 1);
    await build(s.id, approved.deploymentId);
    await build(s.id, restored?.id ?? '');
    const newest = await deployments.getLatestReadyDeployment(s.id);
    expect(newest?.id).toBe(restored?.id);
    expect((await snapshotOf(newest?.id ?? '')).pages.map(({ content }) => content)).toContain('Live other');
  }, 60_000);

  it('stops an older build at activation, including redelivery, without indexing it', async () => {
    const s = await site();
    const { createJob } = await import('@nibleaf/bullmq');
    const full = await deployments.createDeployment(s.id, s.id, s.team.owner.id, {});
    const queued = await deployments.createDeployment(s.id, s.id, s.team.owner.id, {});
    await db.prisma.deployment.update({ where: { id: queued.id }, data: { status: 'FAILED', completedAt: null } });
    const dimensions = await import(new URL('../../../worker/src/lib/publish-image-dimensions.ts', import.meta.url).href);
    const pause = vi.spyOn(dimensions, 'addPublishedImageDimensions').mockImplementationOnce(async () => {
      const restored = await deployments.rollbackDeployment(s.id, s.id, s.liveId, s.team.owner.id);
      await build(s.id, restored.id);
    });
    try {
      expect(await build(s.id, full.id)).toEqual({ pages: 0 });
      expect(pause).toHaveBeenCalledOnce();
      for (const id of [full.id, queued.id]) {
        expect(await build(s.id, id)).toEqual({ pages: 0 });
        expect(await deployments.getDeployment(s.id, id)).toMatchObject({
          status: 'FAILED',
          completedAt: expect.any(Date),
          snapshot: null,
          errorDetails: { reason: 'rollback' },
        });
        expect(createJob).not.toHaveBeenCalledWith(
          'search',
          expect.objectContaining({ data: { projectId: s.id, deploymentId: id } }),
          expect.anything(),
        );
      }
      expect((await deployments.getLatestReadyDeployment(s.id))?.version).toBe(4);
      const next = await publishAll(s.id, s.team.owner.id);
      expect((await deployments.getLatestReadyDeployment(s.id))?.id).toBe(next);
    } finally {
      pause.mockRestore();
    }
  }, 60_000);

  it('keeps the live version if queueing a rollback fails, without reviving the cancelled input', async () => {
    const s = await site();
    const other = await site();
    const full = await deployments.createDeployment(s.id, s.id, s.team.owner.id, {});
    const independent = await deployments.createDeployment(other.id, other.id, other.team.owner.id, {});
    const { createJob } = await import('@nibleaf/bullmq');
    vi.mocked(createJob).mockRejectedValueOnce(new Error('Queue unavailable'));
    await expect(deployments.rollbackDeployment(s.id, s.id, s.liveId, s.team.owner.id)).rejects.toMatchObject({ code: 'http:internal' });
    expect(await build(s.id, full.id)).toEqual({ pages: 0 });
    expect((await deployments.getLatestReadyDeployment(s.id))?.id).toBe(s.liveId);
    await expect(deployments.createDeployment(s.id, s.id, s.team.owner.id, { reviewedDeploymentId: full.id })).rejects.toMatchObject({
      code: 'mcp:preview_stale',
    });
    await build(other.id, independent.id);
    expect((await deployments.getLatestReadyDeployment(other.id))?.id).toBe(independent.id);
  }, 60_000);

  it('refuses an approval while a rollback is on its way', async () => {
    const s = await site();
    const id = await propose(s);
    const body = await review(s, id);
    await deployments.rollbackDeployment(s.id, s.id, s.liveId, s.team.owner.id);
    await expect(approve(s, id, 'editor', body)).rejects.toMatchObject({ code: 'publish:busy' });
    expect((await draftOf(s.guide.id)).content).toBe(CONTENT);
  }, 60_000);

  it('rolls back as before without a proposal: the next version, the same content, beside a foreign key check', async () => {
    const s = await site();
    await db.prisma.page.update({ where: { id: s.other.id }, data: { content: 'Newer other' } });
    await publishAll(s.id, s.team.owner.id);
    // A foreign key check can still reference the site while it rolls back.
    const restored = await db.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "project" WHERE id = ${s.id} FOR KEY SHARE`;
      return deployments.rollbackDeployment(s.id, s.id, s.liveId, s.team.owner.id);
    });
    expect(restored).toMatchObject({ version: 3, status: 'PENDING', commitMessage: 'Rollback to v1', createdById: s.team.owner.id });
    await build(s.id, restored.id);
    expect((await snapshotOf(restored.id)).pages).toEqual((await snapshotOf(s.liveId)).pages);
    // Two at once still get two versions.
    const both = await Promise.all([1, 2].map(() => deployments.rollbackDeployment(s.id, s.id, s.liveId, s.team.owner.id)));
    expect(both.map(({ version }) => version).toSorted()).toEqual([4, 5]);
  }, 60_000);

  // A rollback is what people reach for in an emergency. It waits past both
  // PostgreSQL limits of a publish: a statement limit ends a lock wait too.
  it('lets a rollback wait for a change that a publish gives up on', async () => {
    const s = await site();
    let restored: Promise<unknown> = Promise.resolve();
    await withBounds({ lockTimeoutMs: 300, statementTimeoutMs: 300 }, () =>
      whileHeld(s.id, async () => {
        restored = deployments.rollbackDeployment(s.id, s.id, s.liveId, s.team.owner.id).catch((error: unknown) => error);
        expect(await untilWaiting('%FROM "project"%FOR NO KEY UPDATE%')).toBe(true);
        // It starts later and gives up, so the rollback has outwaited the same limit.
        await expect(deployments.createDeployment(s.id, s.id, s.team.owner.id, {})).rejects.toMatchObject({ code: 'publish:busy' });
      }),
    );
    expect(await restored).toMatchObject({ version: 2, status: 'PENDING' });
  }, 60_000);

  it('refuses a rollback that waits past the overall limit, writes nothing, and accepts the next try', async () => {
    const s = await site();
    const rollback = () => deployments.rollbackDeployment(s.id, s.id, s.liveId, s.team.owner.id);
    await withBounds({ totalMs: 500 }, () => whileHeld(s.id, () => expect(rollback()).rejects.toMatchObject({ code: 'publish:busy', status: 409 })));
    expect(await publishes(s)).toBe(1);
    expect(await rollback()).toMatchObject({ version: 2, status: 'PENDING' });
    expect(await publishes(s)).toBe(2);
  }, 60_000);

  it('never drops one of two fixes approved at once on different pages', async () => {
    const s = await site();
    const ids = [await propose(s), await propose(s, { page: 'other', content: 'Fixed other' })];
    const bodies = await Promise.all(ids.map((id) => review(s, id)));
    const results = await Promise.allSettled(ids.map((id, index) => approve(s, id, 'editor', bodies[index])));
    const lost = results.findIndex(({ status }) => status === 'rejected');
    const [won] = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(['publish:busy', 'proposal:revision_changed']).toContain((results[lost] as PromiseRejectedResult).reason.code);
    await build(s.id, won?.deploymentId ?? '');
    // What the second approver read no longer holds, so they review again.
    await expect(approve(s, ids[lost] ?? '', 'editor', bodies[lost])).rejects.toMatchObject({ code: 'proposal:revision_changed' });
    const second = await approve(s, ids[lost] ?? '');
    await build(s.id, second.deploymentId);
    expect((await snapshotOf(second.deploymentId)).pages.map(({ content }) => content)).toEqual(expect.arrayContaining([LIVE_FIXED, 'Fixed other']));
  }, 60_000);

  it('never drops one of two fixes approved at once on the same page', async () => {
    const s = await site();
    const ending = CONTENT.replace('The end.', 'Goodbye.');
    const ids = [await propose(s), await propose(s, { content: ending })];
    const bodies = await Promise.all(ids.map((id) => review(s, id)));
    const results = await Promise.allSettled(ids.map((id, index) => approve(s, id, 'editor', bodies[index])));
    const lost = results.findIndex(({ status }) => status === 'rejected');
    const [won] = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(['publish:busy', 'proposal:revision_changed']).toContain((results[lost] as PromiseRejectedResult).reason.code);
    await build(s.id, won?.deploymentId ?? '');
    // Its page changed under it, so the author proposes again from the current page.
    await expect(approve(s, ids[lost] ?? '', 'editor', bodies[lost])).rejects.toMatchObject({ code: 'proposal:live_changed' });
    const current = (await proposals.getProposalBase(s.id, s.guide.id)).content;
    const again = await propose(s, { content: lost === 0 ? current.replace('teh', 'the') : current.replace('The end.', 'Goodbye.') });
    const second = await approve(s, again);
    await build(s.id, second.deploymentId);
    const published = (await snapshotOf(second.deploymentId)).pages.find((page) => page.id === s.guide.id);
    expect(published?.content).toBe(LIVE_FIXED.replace('The end.', 'Goodbye.'));
  }, 60_000);

  it('makes someone who withdraws or edits during an approval wait, and then refuses them', async () => {
    const s = await site();
    const id = await propose(s);
    let withdrawn: Promise<unknown> | undefined;
    let waited = false;
    hooks.beforeMerge = async () => {
      withdrawn = proposals.withdrawChangeProposal(s.id, id, s.team.viewer).then(
        () => 'withdrawn',
        (error: { code?: string }) => error.code,
      );
      waited = await untilWaiting('%FROM "change_proposal"%FOR UPDATE%');
    };
    await approve(s, id);
    expect(await withdrawn).toBe('proposal:closed');
    expect(waited).toBe(true);
    expect((await db.prisma.changeProposal.findUniqueOrThrow({ where: { id } })).status).toBe('APPROVED');
  }, 60_000);

  it('makes a save of the same page during an approval wait, and then asks its writer to review', async () => {
    const s = await site();
    const id = await propose(s);
    const { updatedAt } = await draftOf(s.guide.id);
    let saved: Promise<unknown> | undefined;
    let waited = false;
    hooks.beforeMerge = async () => {
      const body = { content: `${CONTENT}\n\nTyped meanwhile.`, expectedUpdatedAt: updatedAt.toISOString() };
      saved = pages.updatePage(s.id, s.guide.id, body, s.team.owner.id).then(
        () => 'saved',
        (error: { code?: string }) => error.code,
      );
      waited = await untilWaiting('%FROM "page"%FOR NO KEY UPDATE%');
    };
    await approve(s, id);
    expect(await saved).toBe('page:revision_conflict');
    expect(waited).toBe(true);
    expect((await draftOf(s.guide.id)).content).toBe(FIXED);
  }, 60_000);

  it('is published once a full publish carries the change its own publish failed to', async () => {
    const s = await site();
    const id = await propose(s);
    const { deploymentId } = await approve(s, id);
    await db.prisma.deployment.update({ where: { id: deploymentId }, data: { status: 'FAILED', completedAt: new Date() } });
    expect((await proposals.getChangeProposal(s.id, id, s.team.viewer)).state).toBe('publish_failed');
    await publishAll(s.id, s.team.owner.id);
    expect(await proposals.getChangeProposal(s.id, id, s.team.viewer)).toMatchObject({ state: 'published', deployment: null, blocker: null });
    expect((await proposals.listChangeProposals(s.id, { status: 'closed' })).items).toMatchObject([{ id, state: 'published' }]);
  }, 60_000);

  it('recognizes Publish anyway even when search delivery fails after READY', async () => {
    const s = await site();
    const id = await propose(s);
    const { deploymentId } = await approve(s, id);
    await db.prisma.deployment.update({ where: { id: deploymentId }, data: { status: 'FAILED', completedAt: new Date() } });
    const retry = await deployments.createDeployment(s.id, s.id, s.team.owner.id, { reviewedDeploymentId: deploymentId, skipGrammarChecks: true });
    const { createJob } = await import('@nibleaf/bullmq');
    vi.mocked(createJob).mockRejectedValueOnce(new Error('Search unavailable'));
    await expect(build(s.id, retry.id)).rejects.toThrow('Search unavailable');
    expect((await deployments.getLatestReadyDeployment(s.id))?.id).toBe(retry.id);
    expect(await proposals.getChangeProposal(s.id, id, s.team.editor)).toMatchObject({
      state: 'published',
      deployment: null,
      blocker: null,
      can: { approve: false },
    });
    await build(s.id, retry.id);
    expect((await proposals.listChangeProposals(s.id, { status: 'closed' })).items).toMatchObject([{ id, state: 'published' }]);
    expect((await deployments.getDeployment(s.id, deploymentId)).status).toBe('FAILED');
    expect(await publishes(s)).toBe(3);
  }, 60_000);

  it('can be tried again after its publish failed, changing the draft only once', async () => {
    const s = await site();
    const id = await propose(s);
    const { deploymentId } = await approve(s, id);
    await db.prisma.deployment.update({ where: { id: deploymentId }, data: { status: 'FAILED', completedAt: new Date() } });
    const draft = await draftOf(s.guide.id);
    const retried = await approve(s, id);
    expect(await draftOf(s.guide.id)).toEqual(draft);
    await build(s.id, retried.deploymentId);
    expect((await snapshotOf(retried.deploymentId)).pages.find((page) => page.id === s.guide.id)?.content).toBe(LIVE_FIXED);
    expect(await db.prisma.pageRevision.count({ where: { pageId: s.guide.id } })).toBe(1);
  }, 60_000);

  it('refuses "Publish anyway" on a failed publish from before the approval', async () => {
    const s = await site();
    const old = await deployments.createDeployment(s.id, s.id, s.team.owner.id, {});
    await db.prisma.deployment.update({ where: { id: old.id }, data: { status: 'FAILED', completedAt: new Date() } });
    const { deploymentId } = await approve(s, await propose(s));
    const again = () => deployments.createDeployment(s.id, s.id, s.team.owner.id, { reviewedDeploymentId: old.id, skipGrammarChecks: true });
    await expect(again()).rejects.toMatchObject({ code: 'mcp:preview_stale' });
    await build(s.id, deploymentId);
    await expect(again()).rejects.toMatchObject({ code: 'mcp:preview_stale' });
    expect(await publishes(s)).toBe(3);
  }, 60_000);

  it('goes with its site', async () => {
    const s = await site();
    const id = await propose(s);
    await db.prisma.project.delete({ where: { id: s.id } });
    expect(await db.prisma.changeProposal.findUnique({ where: { id } })).toBeNull();
    expect(await db.prisma.changeProposalEvent.count({ where: { proposalId: id } })).toBe(0);
  }, 60_000);
});
