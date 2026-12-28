import type { SiteSnapshot } from '@nibleaf/shared/site';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The rules of change proposals against a small in-memory database, so each
 * safeguard is checked in every test run. Locks, races and the real publish
 * worker are covered in PostgreSQL by change-proposals.postgres.test.ts.
 */
type Row = Record<string, unknown> & { id: string };
const db = vi.hoisted(() => ({
  project: [] as Row[],
  user: [] as Row[],
  page: [] as Row[],
  deployment: [] as Row[],
  changeProposal: [] as Row[],
  changeProposalEvent: [] as Row[],
  notification: [] as Row[],
  pageGitImportSource: [] as Row[],
  /** `user:project` → role. */
  roles: new Map<string, string>(),
  history: [] as unknown[][],
  /** Runs once, just before the next transaction: something that got there first. */
  before: null as (() => void) | null,
}));
const expand = vi.hoisted(() => vi.fn());
vi.mock('@nibleaf/shared/site', async (original) => {
  const actual = await original<typeof import('@nibleaf/shared/site')>();
  expand.mockImplementation(actual.interpolateVariables);
  return { ...actual, interpolateVariables: expand };
});

vi.mock('@nibleaf/bullmq', () => ({ createJob: vi.fn(async () => undefined), QueueNames: { PUBLISH: 'publish' } }));
vi.mock('@/lib/access', () => ({
  activeSiteRole: async (projectId: string, userId: string) => db.roles.get(`${userId}:${projectId}`) ?? null,
  accessibleProjectIds: async () => [],
}));
vi.mock('@/lib/page-history', () => ({
  snapshotPage: async (...args: unknown[]) => {
    db.history.push(args);
  },
}));
vi.mock('./platform-events', () => ({ logPlatformEvent: vi.fn() }));
vi.mock('@nibleaf/database', () => {
  const field = (actual: unknown, wanted: unknown): boolean => {
    if (wanted === null || typeof wanted !== 'object') return actual === wanted;
    const { in: among, notIn, gt } = wanted as { in?: unknown[]; notIn?: unknown[]; gt?: number };
    return (!among || among.includes(actual)) && !notIn?.includes(actual) && (gt === undefined || (actual as number) > gt);
  };
  const matches = (row: Row, where: Record<string, unknown> = {}): boolean =>
    Object.entries(where).every(([key, wanted]) =>
      key === 'OR' ? (wanted as Record<string, unknown>[]).some((option) => matches(row, option)) : field(row[key], wanted),
    );
  let created = 0;
  const table = (
    name: 'project' | 'user' | 'page' | 'deployment' | 'changeProposal' | 'changeProposalEvent' | 'notification' | 'pageGitImportSource',
  ) => {
    const rows = () => db[name];
    const relations = (row: Row) =>
      name === 'changeProposal'
        ? {
            ...row,
            deployment: db.deployment.find(({ id }) => id === row.deploymentId) ?? null,
            author: db.user.find(({ id }) => id === row.authorId) ?? null,
            reviewer: db.user.find(({ id }) => id === row.reviewerId) ?? null,
            events: db.changeProposalEvent.filter(({ proposalId }) => proposalId === row.id).toReversed(),
          }
        : { ...row };
    const write = (row: Row, { events, ...data }: Record<string, unknown>) => {
      Object.assign(row, data);
      const event = (events as { create: Record<string, unknown> } | undefined)?.create;
      if (event) db.changeProposalEvent.push({ id: `event-${++created}`, proposalId: row.id, ...event });
    };
    const findFirst = async ({ where, orderBy }: { where: Record<string, unknown>; orderBy?: unknown }) => {
      const found = rows().filter((row) => matches(row, where));
      const newest = name === 'deployment' && orderBy;
      const row = newest ? found.toSorted((a, b) => (b.version as number) - (a.version as number))[0] : found[0];
      return row ? relations(row) : null;
    };
    return {
      findFirst,
      findUnique: findFirst,
      findMany: async ({ where }: { where: Record<string, unknown> }) =>
        rows()
          .filter((row) => matches(row, where))
          .map(relations),
      count: async ({ where }: { where: Record<string, unknown> }) => rows().filter((row) => matches(row, where)).length,
      aggregate: async ({ where }: { where: Record<string, unknown> }) => ({
        _max: {
          version:
            Math.max(
              0,
              ...rows()
                .filter((row) => matches(row, where))
                .map((row) => row.version as number),
            ) || null,
        },
      }),
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const defaults = name === 'changeProposal' ? { status: 'OPEN', revision: 1, deploymentId: null, updatedAt: new Date() } : {};
        const row: Row = { id: `${name}-${++created}`, completedAt: null, ...defaults };
        rows().push(row);
        write(row, data);
        return relations(row);
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = rows().find(({ id }) => id === where.id);
        if (!row) throw new Error('missing row');
        write(row, data);
        return relations(row);
      },
    };
  };
  const names = ['project', 'user', 'page', 'deployment', 'changeProposal', 'changeProposalEvent', 'notification', 'pageGitImportSource'] as const;
  const prisma = {
    ...Object.fromEntries(names.map((name) => [name, table(name)])),
    $queryRaw: async () => [],
    // Everything a failed transaction wrote is undone, as in PostgreSQL.
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => {
      const first = db.before;
      db.before = null;
      first?.();
      const saved = names.map((name) => structuredClone(db[name]));
      try {
        return await work(prisma);
      } catch (error) {
        names.forEach((name, index) => {
          db[name] = saved[index] as Row[];
        });
        throw error;
      }
    },
  };
  return { prisma, Prisma: { PrismaClientKnownRequestError: class extends Error {} }, deliveryPlanSelect: {} };
});

import {
  approveChangeProposal,
  commentOnChangeProposal,
  createChangeProposal,
  getChangeProposal,
  getProposalBase,
  listChangeProposals,
  returnChangeProposal,
  updateChangeProposal,
  withdrawChangeProposal,
} from './change-proposals';
import { createDeployment } from './deployments';

const snapshotPage = (id: string, content: string, languageCode = 'en') => ({
  id,
  parentId: null,
  versionId: 'main',
  updatedAt: '2026-01-01T00:00:00.000Z',
  languageCode,
  kind: 'PAGE' as const,
  title: `Title ${id}`,
  slug: id,
  path: id,
  icon: null,
  description: null,
  content,
  config: null,
  translationKey: null,
  position: 0,
  hidden: false,
});

const CONTENT = 'Intro\n\nOpen teh settings.\n\nThe end.';
const FIXED = 'Intro\n\nOpen the settings.\n\nThe end.';
const live = (): SiteSnapshot =>
  ({
    project: {
      id: 'site',
      name: 'Live name',
      slug: 'docs',
      description: null,
      icon: null,
      config: { variables: [], redirects: [] },
      languages: [
        { code: 'en', label: 'English', direction: 'LTR', isDefault: true, enabled: true, config: null },
        { code: 'ar', label: 'العربية', direction: 'RTL', isDefault: false, enabled: true, config: null },
      ],
      versions: [{ id: 'main', name: 'main', slug: 'main', isDefault: true }],
    },
    pages: [snapshotPage('guide', CONTENT), snapshotPage('other', 'Live other'), snapshotPage('dalil', 'نص منشور', 'ar')],
    openapi: null,
    generatedAt: '2026-01-01T00:00:00.000Z',
  }) as SiteSnapshot;

const actor = (id: string) => ({ id, name: `Name ${id}`, role: db.roles.get(`${id}:site`) ?? 'viewer' });
const draft = (id: string) => db.page.find((page) => page.id === id) as Row;
const proposalRow = (id: string) => db.changeProposal.find((row) => row.id === id) as Row;
const base = { title: 'Title guide', description: null, content: CONTENT };

const propose = async (by = 'viewer', reviewerId = 'editor') =>
  (await createChangeProposal('site', actor(by), { pageId: 'guide', base, title: 'Title guide', description: null, content: FIXED, reviewerId })).id;
const review = async (id: string, by = 'editor') => {
  const { revision, scopeHash } = await getChangeProposal('site', id, actor(by));
  return { revision, scopeHash: scopeHash ?? '' };
};
const approve = async (id: string, by = 'editor', body?: { revision: number; scopeHash: string }) =>
  approveChangeProposal('org', 'site', id, actor(by), body ?? (await review(id, by)));

/** Nothing published, nothing approved, the draft as it was. */
const expectNothingWritten = (id: string, before: { draft: unknown; publishes: number }) => {
  expect(db.deployment).toHaveLength(before.publishes);
  expect(draft('guide')).toEqual(before.draft);
  expect(proposalRow(id).status).not.toBe('APPROVED');
};
/** The live version, changed in place. */
const liveNow = () => (db.deployment[0] as Row).snapshot as SiteSnapshot;
const setVariables = (variables: { key: string; value: string }[]) => Object.assign(liveNow().project.config as object, { variables });
/** The approved publish failed for good. */
const failPublish = (deploymentId: string) =>
  Object.assign(db.deployment.find((row) => row.id === deploymentId) as Row, { status: 'FAILED', completedAt: new Date() });
const goLive = (version: number, content: string) => {
  const snapshot = live();
  Object.assign(snapshot.pages[0] as object, { content });
  db.deployment.push({ id: `live-${version}`, projectId: 'site', version, status: 'READY', completedAt: new Date(), snapshot });
};
const stateNow = () => ({ draft: structuredClone(draft('guide')), publishes: db.deployment.length });

beforeEach(() => {
  const draftPage = (id: string, content: string) => ({
    id,
    projectId: 'site',
    kind: 'PAGE',
    title: `Title ${id}`,
    description: null,
    content,
    updatedAt: new Date('2026-01-01'),
  });
  Object.assign(db, {
    project: [
      { id: 'site', organizationId: 'org', name: 'Draft name', takedownAt: null },
      { id: 'site-2', organizationId: 'org', name: 'Second', takedownAt: null },
    ],
    user: ['owner', 'admin', 'editor', 'editor-2', 'viewer'].map((id) => ({ id, name: `Name ${id}`, image: null })),
    page: [draftPage('guide', CONTENT), draftPage('other', 'UNPUBLISHED other'), draftPage('dalil', 'مسودة غير منشورة')],
    deployment: [{ id: 'live-1', projectId: 'site', version: 1, status: 'READY', completedAt: new Date(), snapshot: live() }],
    changeProposal: [],
    changeProposalEvent: [],
    notification: [],
    pageGitImportSource: [],
    roles: new Map([
      ['owner:site', 'owner'],
      ['admin:site', 'admin'],
      ['editor:site', 'member'],
      ['editor-2:site', 'member'],
      ['viewer:site', 'viewer'],
    ]),
    history: [],
    before: null,
  });
});
describe('change proposals', () => {
  it('publishes the live version with one page changed, and nothing unpublished', async () => {
    const id = await propose();
    const result = await approve(id);
    const publish = db.deployment.find((row) => row.id === result.deploymentId) as Row;
    const expected = live();
    const sent = publish.approvedSnapshot as SiteSnapshot;
    expect(sent.project).toEqual(expected.project);
    expect(sent.pages.slice(1)).toEqual(expected.pages.slice(1));
    expect(sent.pages[0]).toEqual({ ...expected.pages[0], content: FIXED, updatedAt: expect.any(String) });
    expect(JSON.stringify(sent)).not.toMatch(/UNPUBLISHED|Draft name|مسودة/);
    expect(publish).toMatchObject({ version: 2, status: 'PENDING', createdById: 'editor' });
    // The other drafts are left alone.
    expect(draft('other').content).toBe('UNPUBLISHED other');
    expect(draft('dalil').content).toBe('مسودة غير منشورة');
    expect(proposalRow(id)).toMatchObject({ status: 'APPROVED', approvedById: 'editor', deploymentId: publish.id });
  });

  // Every reader of the site can open the changelog, which lists publish messages.
  it('writes no publish message, and no name anywhere in the publish', async () => {
    await approve(await propose());
    expect(db.deployment).toHaveLength(2);
    expect(db.deployment[1]?.commitMessage ?? null).toBeNull();
    expect(JSON.stringify(db.deployment[1])).not.toMatch(/Name (viewer|editor)/);
  });

  it("adds the fix to a draft with other edits, keeping them and the draft's history", async () => {
    draft('guide').content = CONTENT.replace('The end.', 'Unfinished ending.');
    const id = await propose();
    await approve(id);
    expect(draft('guide').content).toBe(FIXED.replace('The end.', 'Unfinished ending.'));
    expect((db.deployment.at(-1)?.approvedSnapshot as SiteSnapshot | undefined)?.pages[0]?.content).toBe(FIXED);
    expect(db.history).toHaveLength(1);
    expect(db.history[0]?.slice(3)).toEqual(['editor', 'restore']);
  });

  it('writes nothing when the draft changed the same lines', async () => {
    draft('guide').content = CONTENT.replace('teh', 'your');
    const id = await propose();
    expect(await getChangeProposal('site', id, actor('editor'))).toMatchObject({ blocker: 'draft_conflict' });
    const before = stateNow();
    await expect(approve(id)).rejects.toMatchObject({ code: 'proposal:draft_conflict', status: 409 });
    expectNothingWritten(id, before);
  });

  it.each(['viewer', 'editor', 'admin', 'owner'])('never lets the author approve or return their own proposal: %s', async (author) => {
    const id = await propose(author, author === 'editor' ? 'editor-2' : 'editor');
    const body = await review(id, author);
    // Even if the row named them, which creating and editing refuse.
    for (const reviewerId of [proposalRow(id).reviewerId, author]) {
      proposalRow(id).reviewerId = reviewerId;
      const before = stateNow();
      await expect(approve(id, author, body)).rejects.toMatchObject({ code: 'proposal:not_reviewer', status: 403 });
      await expect(returnChangeProposal('site', id, actor(author), { revision: 1, body: 'x' })).rejects.toMatchObject({
        code: 'proposal:not_reviewer',
      });
      expectNothingWritten(id, before);
      expect((await getChangeProposal('site', id, actor(author))).can).toMatchObject({ approve: false, return: false });
    }
  });

  it('lets only the named approver decide, and only while they are an Editor', async () => {
    const id = await propose();
    const body = await review(id);
    for (const other of ['editor-2', 'admin', 'owner']) {
      await expect(approve(id, other, body)).rejects.toMatchObject({ code: 'proposal:not_reviewer' });
      expect((await getChangeProposal('site', id, actor(other))).can.approve).toBe(false);
    }
    const before = stateNow();
    // Demoted, then removed, between opening the review and approving.
    for (const change of [() => db.roles.set('editor:site', 'viewer'), () => db.roles.delete('editor:site')]) {
      db.roles.set('editor:site', 'member');
      db.before = change;
      await expect(approve(id, 'editor', body)).rejects.toMatchObject({ code: 'proposal:not_reviewer' });
      expectNothingWritten(id, before);
    }
  });

  it.each(['author', 'viewer', 'stranger'])('refuses an approver who is the %s', async (who) => {
    const reviewerId = who === 'author' ? 'editor' : who;
    await expect(propose('editor', reviewerId)).rejects.toMatchObject({ code: 'proposal:reviewer_invalid', status: 400 });
    const id = await propose('editor', 'editor-2');
    const edit = { expectedRevision: 1, title: 'New', description: null, content: FIXED, reviewerId };
    await expect(updateChangeProposal('site', id, actor('editor'), edit)).rejects.toMatchObject({ code: 'proposal:reviewer_invalid' });
  });

  it('refuses an approval of an older revision, whether the edit came before or during it', async () => {
    const id = await propose();
    const body = await review(id);
    const edit = { title: 'Title guide', description: null, content: `${FIXED}\n\nSneaky.`, reviewerId: 'editor' };
    db.before = () => Object.assign(proposalRow(id), { content: edit.content, revision: 2 });
    let before = stateNow();
    await expect(approve(id, 'editor', body)).rejects.toMatchObject({ code: 'proposal:revision_changed', status: 409 });
    expectNothingWritten(id, before);
    await updateChangeProposal('site', id, actor('viewer'), { ...edit, content: `${edit.content}!`, expectedRevision: 2 });
    before = stateNow();
    await expect(approve(id, 'editor', body)).rejects.toMatchObject({ code: 'proposal:revision_changed' });
    // The new revision with the digest of the old text is refused too.
    await expect(approve(id, 'editor', { revision: 3, scopeHash: body.scopeHash })).rejects.toMatchObject({ code: 'proposal:revision_changed' });
    expectNothingWritten(id, before);
    await expect(approve(id)).resolves.toMatchObject({ version: 2 });
  });

  it('refuses when another version went live since the review', async () => {
    const id = await propose();
    const body = await review(id);
    const next = live();
    (next.pages[1] as { content: string }).content = 'Newer other';
    const goLive = () =>
      db.deployment.push({ id: 'live-2', projectId: 'site', version: 2, status: 'READY', completedAt: new Date(), snapshot: next });
    db.before = goLive;
    await expect(approve(id, 'editor', body)).rejects.toMatchObject({ code: 'proposal:revision_changed' });
    await expect(approve(id, 'editor', body)).rejects.toMatchObject({ code: 'proposal:revision_changed' });
    // Another page changed, so reviewing again is enough.
    await approve(id);
    expect((db.deployment.at(-1)?.approvedSnapshot as SiteSnapshot | undefined)?.pages[1]?.content).toBe('Newer other');
  });

  it('refuses when the published page itself changed', async () => {
    const id = await propose();
    Object.assign((db.deployment[0]?.snapshot as SiteSnapshot | undefined)?.pages[0] ?? {}, { content: 'Rewritten' });
    expect(await getChangeProposal('site', id, actor('editor'))).toMatchObject({ blocker: 'live_changed' });
    const before = stateNow();
    await expect(approve(id)).rejects.toMatchObject({ code: 'proposal:live_changed' });
    expectNothingWritten(id, before);
  });

  it.each([
    { status: 'PENDING', completedAt: null },
    { status: 'BUILDING', completedAt: null },
    { status: 'FAILED', completedAt: null },
  ])('waits for a publish that has not settled: $status', async (publish) => {
    const id = await propose();
    db.deployment.push({ id: 'running', projectId: 'site', version: 2, ...publish });
    expect(await getChangeProposal('site', id, actor('editor'))).toMatchObject({ blocker: 'publish_in_progress' });
    const before = stateNow();
    // Named, so the approver is not told that the proposal changed.
    await expect(approve(id)).rejects.toMatchObject({ code: 'publish:busy', details: { reason: 'publish_running' } });
    expectNothingWritten(id, before);
  });

  it('approves once, and again only after its publish failed, without changing the draft twice', async () => {
    const id = await propose();
    const body = await review(id);
    const { deploymentId } = await approve(id, 'editor', body);
    await expect(approve(id, 'editor', body)).rejects.toMatchObject({ code: 'proposal:closed' });
    await expect(
      updateChangeProposal('site', id, actor('viewer'), { expectedRevision: 1, title: 'x', description: null, content: 'x', reviewerId: 'editor' }),
    ).rejects.toMatchObject({ code: 'proposal:closed' });
    const failed = db.deployment.find((row) => row.id === deploymentId) as Row;
    Object.assign(failed, { status: 'FAILED', completedAt: new Date() });
    const saved = structuredClone(draft('guide'));
    expect(await getChangeProposal('site', id, actor('editor'))).toMatchObject({
      state: 'publish_failed',
      blocker: null,
      can: { approve: true, edit: false },
    });
    const retried = await approve(id);
    expect(retried.version).toBe(3);
    expect(draft('guide')).toEqual(saved);
    expect(db.history).toHaveLength(1);
  });

  it('is published once a later full publish carried its change, with or without other edits', async () => {
    const id = await propose();
    const { deploymentId } = await approve(id);
    failPublish(deploymentId);
    const states = async () => [
      (await getChangeProposal('site', id, actor('editor'))).state,
      (await listChangeProposals('site', { status: 'closed' })).items[0]?.state,
    ];
    expect(await states()).toEqual(['publish_failed', 'publish_failed']);
    goLive(3, FIXED);
    expect(await states()).toEqual(['published', 'published']);
    // Not in the publish that failed.
    expect(await getChangeProposal('site', id, actor('editor'))).toMatchObject({ deployment: null, blocker: null, can: { approve: false } });
    goLive(4, FIXED.replace('The end.', 'A better ending.'));
    expect(await states()).toEqual(['published', 'published']);
    // Someone rewrote the line: the change is not live.
    goLive(5, CONTENT.replace('teh', 'your'));
    expect(await states()).toEqual(['publish_failed', 'publish_failed']);
  });

  it.each(['x'.repeat(128 * 1024), 'more\n'.repeat(2001)])(
    'recognizes the approved text after the page grows past the diff limit (#%#)',
    async (extra) => {
      const id = await propose();
      const body = await review(id);
      const { deploymentId } = await approve(id);
      failPublish(deploymentId);
      goLive(3, `${CONTENT}\n${extra}`);
      expect((await getChangeProposal('site', id, actor('editor'))).state).toBe('publish_failed');
      goLive(4, `${FIXED}\n${extra}`);
      expect(await getChangeProposal('site', id, actor('editor'))).toMatchObject({
        state: 'published',
        deployment: null,
        blocker: null,
        can: { approve: false },
      });
      expect((await listChangeProposals('site', { status: 'closed' })).items).toMatchObject([{ id, state: 'published' }]);
      await expect(approve(id, 'editor', body)).rejects.toMatchObject({ code: 'proposal:closed' });
      expect(db.deployment).toHaveLength(4);
    },
  );

  it('shows the change already live during an automatic retry, without offering another publish', async () => {
    const id = await propose();
    const { deploymentId } = await approve(id);
    Object.assign(failPublish(deploymentId), { completedAt: null });
    expect((await getChangeProposal('site', id, actor('editor'))).state).toBe('publishing');
    goLive(3, FIXED);
    expect(await getChangeProposal('site', id, actor('editor'))).toMatchObject({ state: 'published', deployment: null, can: { approve: false } });
    expect((await listChangeProposals('site', { status: 'closed' })).items).toMatchObject([{ id, state: 'published' }]);
  });

  it('names the documentation version only when the site has several', async () => {
    const id = await propose();
    expect((await getChangeProposal('site', id, actor('editor'))).version).toBeNull();
    liveNow().project.versions = [
      { id: 'main', name: 'v2', slug: 'v2', isDefault: true },
      { id: 'old', name: 'v1', slug: 'v1', isDefault: false },
    ];
    expect((await getChangeProposal('site', id, actor('editor'))).version).toBe('v2');
    Object.assign(liveNow().pages[0] as object, { versionId: 'old' });
    expect((await getChangeProposal('site', id, actor('editor'))).version).toBe('v1');
  });

  it('refuses a change readers would not see, and shows the approver a variable that hides behind one they would', async () => {
    setVariables([{ key: 'verb', value: 'Open' }]);
    const send = (content: string) =>
      createChangeProposal('site', actor('viewer'), { pageId: 'guide', base, title: base.title, description: null, content, reviewerId: 'editor' });
    const hidden = CONTENT.replace('Open', '{{verb}}');
    await expect(send(hidden)).rejects.toMatchObject({ code: 'proposal:no_changes' });
    const plain = await send(FIXED);
    expect((await getChangeProposal('site', plain.id, actor('editor'))).variableLines).toEqual([]);
    const edit = { expectedRevision: 1, title: base.title, description: null, reviewerId: 'editor' };
    await expect(updateChangeProposal('site', plain.id, actor('viewer'), { ...edit, content: hidden })).rejects.toMatchObject({
      code: 'proposal:no_changes',
    });
    await updateChangeProposal('site', plain.id, actor('viewer'), { ...edit, content: hidden.replace('teh', 'the') });
    const shown = await getChangeProposal('site', plain.id, actor('editor'));
    expect(shown.diff.lines.filter(({ type }) => type === 'added').map(({ text }) => text)).toEqual(['Open the settings.']);
    expect(shown.variableLines).toEqual([
      { type: 'removed', text: 'Open teh settings.', oldLine: 3, newLine: null },
      { type: 'added', text: '{{verb}} the settings.', oldLine: null, newLine: 3 },
    ]);
  });

  it('says that a page was deleted while readers can still open it', async () => {
    const id = await propose();
    const body = await review(id);
    db.page = db.page.filter((page) => page.id !== 'guide');
    expect(await getChangeProposal('site', id, actor('editor'))).toMatchObject({ blocker: 'page_deleted' });
    await expect(approve(id, 'editor', body)).rejects.toMatchObject({ code: 'proposal:page_deleted', status: 409 });
    await expect(getProposalBase('site', 'guide')).rejects.toMatchObject({ code: 'proposal:page_deleted' });
    await expect(propose()).rejects.toMatchObject({ code: 'proposal:page_deleted' });
    liveNow().pages = liveNow().pages.filter((page) => page.id !== 'guide');
    expect(await getChangeProposal('site', id, actor('editor'))).toMatchObject({ blocker: 'page_not_live' });
  });

  it('keeps a proposal on its own site', async () => {
    const id = await propose();
    db.roles.set('editor:site-2', 'member');
    const missing = { code: 'database:not_found', status: 404 };
    const text = { title: 'x', description: null, content: 'x', reviewerId: 'editor' };
    await expect(getChangeProposal('site-2', id, actor('editor'))).rejects.toMatchObject(missing);
    await expect(updateChangeProposal('site-2', id, actor('viewer'), { expectedRevision: 1, ...text })).rejects.toMatchObject(missing);
    await expect(commentOnChangeProposal('site-2', id, actor('editor'), 'x')).rejects.toMatchObject(missing);
    await expect(withdrawChangeProposal('site-2', id, actor('viewer'))).rejects.toMatchObject(missing);
    await expect(returnChangeProposal('site-2', id, actor('editor'), { revision: 1, body: 'x' })).rejects.toMatchObject(missing);
    await expect(approveChangeProposal('org', 'site-2', id, actor('editor'), await review(id))).rejects.toMatchObject(missing);
    expect((await listChangeProposals('site-2', { status: 'open' })).items).toEqual([]);
  });

  it("starts from the live text, never another person's unpublished edit", async () => {
    expect((await getProposalBase('site', 'other')).content).toBe('Live other');
    await expect(getProposalBase('site', 'missing')).rejects.toMatchObject({ code: 'proposal:page_not_live' });
    db.page = db.page.filter((page) => page.id !== 'other');
    await expect(getProposalBase('site', 'other')).rejects.toMatchObject({ code: 'proposal:page_deleted' });
  });

  it('refuses a made-up starting text, an unchanged page and one too long to review', async () => {
    const body = { pageId: 'guide', base, title: 'Title guide', description: null, content: FIXED, reviewerId: 'editor' };
    const create = (change: Partial<typeof body>) => createChangeProposal('site', actor('viewer'), { ...body, ...change });
    await expect(create({ base: { ...base, content: 'Not what is live' } })).rejects.toMatchObject({ code: 'proposal:live_changed' });
    await expect(create({ content: CONTENT })).rejects.toMatchObject({ code: 'proposal:no_changes' });
    await expect(create({ content: 'x\n'.repeat(2001) })).rejects.toMatchObject({ code: 'page:too_large' });
    expect(db.changeProposal).toEqual([]);
  });

  // A Viewer can send this: replacing the variables first would let a small request build a huge text.
  it('checks the size of the text as written before replacing its variables, then as readers see it', async () => {
    const id = await propose();
    const written = '{{a}}'.repeat(30_000);
    const body = { pageId: 'guide', base, title: 'Title guide', description: null, content: FIXED, reviewerId: 'editor' };
    const edit = { expectedRevision: 1, title: 'Title guide', description: null, reviewerId: 'editor' };
    setVariables([{ key: 'a', value: 'x'.repeat(500) }]);
    expand.mockClear();
    const tooLarge = { code: 'page:too_large' };
    await expect(createChangeProposal('site', actor('viewer'), { ...body, content: written })).rejects.toMatchObject(tooLarge);
    await expect(createChangeProposal('site', actor('viewer'), { ...body, base: { ...base, content: written } })).rejects.toMatchObject(tooLarge);
    await expect(updateChangeProposal('site', id, actor('viewer'), { ...edit, content: written })).rejects.toMatchObject(tooLarge);
    expect(expand).not.toHaveBeenCalled();
    // Short as written, too long once published.
    const short = '{{a}}'.repeat(300);
    await expect(createChangeProposal('site', actor('viewer'), { ...body, content: short })).rejects.toMatchObject(tooLarge);
    await expect(updateChangeProposal('site', id, actor('viewer'), { ...edit, content: short })).rejects.toMatchObject(tooLarge);
    // And a live page that is too long to compare.
    Object.assign(liveNow().pages[0] as object, { content: 'x\n'.repeat(2001) });
    expand.mockClear();
    await expect(createChangeProposal('site', actor('viewer'), body)).rejects.toMatchObject(tooLarge);
    expect(expand).not.toHaveBeenCalled();
  });

  it('caps the open proposals of one person', async () => {
    for (let index = 0; index < 20; index++) await propose();
    await expect(propose()).rejects.toMatchObject({ code: 'proposal:too_many_open' });
    await expect(propose('admin')).resolves.toBeTruthy();
  });

  it('lets only the author edit, and the author or an Admin withdraw', async () => {
    const id = await propose();
    const edit = { expectedRevision: 1, title: 'New', description: null, content: FIXED, reviewerId: 'editor-2' };
    for (const other of ['editor', 'admin', 'owner'])
      await expect(updateChangeProposal('site', id, actor(other), edit)).rejects.toMatchObject({ code: 'auth:insufficient_role' });
    await expect(withdrawChangeProposal('site', id, actor('editor'))).rejects.toMatchObject({ code: 'auth:insufficient_role' });
    await expect(updateChangeProposal('site', id, actor('viewer'), { ...edit, expectedRevision: 9 })).rejects.toMatchObject({
      code: 'proposal:revision_changed',
    });
    await updateChangeProposal('site', id, actor('viewer'), edit);
    expect(proposalRow(id)).toMatchObject({ title: 'New', reviewerId: 'editor-2', revision: 2 });
    await withdrawChangeProposal('site', id, actor('admin'));
    const body = { revision: 2, scopeHash: '0'.repeat(64) };
    await expect(approve(id, 'editor-2', body)).rejects.toMatchObject({ code: 'proposal:closed' });
  });

  it('goes back to the author with a comment and returns for approval once sent again', async () => {
    const id = await propose();
    await returnChangeProposal('site', id, actor('editor'), { revision: 1, body: 'Say which settings.' });
    expect(await getChangeProposal('site', id, actor('viewer'))).toMatchObject({
      state: 'returned',
      can: { edit: true, approve: false },
      events: [{ type: 'submitted' }, { type: 'returned', body: 'Say which settings.' }],
    });
    await expect(approve(id)).rejects.toMatchObject({ code: 'proposal:closed' });
    await updateChangeProposal('site', id, actor('viewer'), {
      expectedRevision: 1,
      title: 'Title guide',
      description: null,
      content: `${FIXED}\n`,
      reviewerId: 'editor',
    });
    await approve(id);
    expect(db.notification.map(({ userId, type }) => `${userId} ${type}`)).toEqual([
      'editor proposal_requested',
      'viewer proposal_returned',
      'editor proposal_requested',
      'viewer proposal_approved',
    ]);
  });

  it('tells the other person about a comment, never the one who wrote it or someone who left', async () => {
    const id = await propose();
    db.notification = [];
    await commentOnChangeProposal('site', id, actor('viewer'), 'Any news?');
    await commentOnChangeProposal('site', id, actor('admin'), 'Looking.');
    expect(db.notification.map(({ userId }) => userId)).toEqual(['editor', 'viewer', 'editor']);
    db.notification = [];
    db.roles.delete('editor:site');
    await commentOnChangeProposal('site', id, actor('viewer'), 'Hello?');
    expect(db.notification).toEqual([]);
  });

  it('publishes nothing on a site the moderators took down', async () => {
    const id = await propose();
    const body = await review(id);
    (db.project[0] as Row).takedownAt = new Date();
    await expect(approve(id, 'editor', body)).rejects.toMatchObject({ code: 'http:bad_request' });
    expect(db.deployment).toHaveLength(1);
  });
});

describe('older publishes that could undo an approved change', () => {
  const failedPublish = () =>
    db.deployment.push({ id: 'failed', projectId: 'site', version: 2, status: 'FAILED', completedAt: new Date(), approvedSnapshot: live() });

  it.each([
    { status: 'READY', completedAt: new Date() },
    { status: 'PENDING', completedAt: null },
  ])('refuses "Publish anyway" once a newer publish is $status', async (newer) => {
    db.deployment = [];
    failedPublish();
    db.deployment.push({ id: 'newer', projectId: 'site', version: 3, ...newer });
    await expect(createDeployment('org', 'site', 'editor', { reviewedDeploymentId: 'failed' })).rejects.toMatchObject({ code: 'mcp:preview_stale' });
    expect(db.deployment).toHaveLength(2);
  });

  it('still allows "Publish anyway" on the newest publish, and after a newer one that failed for good', async () => {
    db.deployment = [];
    failedPublish();
    await expect(createDeployment('org', 'site', 'editor', { reviewedDeploymentId: 'failed' })).resolves.toMatchObject({ version: 3 });
    Object.assign(db.deployment.at(-1) as Row, { status: 'FAILED', completedAt: new Date() });
    await expect(createDeployment('org', 'site', 'editor', { reviewedDeploymentId: 'failed' })).resolves.toMatchObject({ version: 4 });
  });

  it('refuses an input read before a publish that was created since', async () => {
    db.deployment = [];
    db.before = () => db.deployment.push({ id: 'approved', projectId: 'site', version: 1, status: 'PENDING', completedAt: null });
    await expect(createDeployment('org', 'site', 'editor', {}, undefined, live(), null)).rejects.toMatchObject({ code: 'mcp:preview_stale' });
    expect(db.deployment).toHaveLength(1);
    await expect(createDeployment('org', 'site', 'editor', {}, undefined, live(), 1)).resolves.toMatchObject({ version: 2 });
  });
});
