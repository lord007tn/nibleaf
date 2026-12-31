import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { relationalInterval, relationalPageFeedbackVotes, relationalViewSummary } from './relational-analytics';

describe.skipIf(process.env.ANALYTICS_POSTGRES !== '1')('relational analytics SQL boundaries', () => {
  let db: typeof import('@nibleaf/database');
  let actions: typeof import('../actions/analytics');
  const id = `analytics-${randomUUID()}`;
  const other = `${id}-other`;
  const userId = `${id}-user`;
  beforeAll(async () => {
    db = await import('@nibleaf/database');
    actions = await import('../actions/analytics');
    await db.prisma.organization.createMany({ data: [id, other].map((orgId) => ({ id: orgId, name: orgId })) });
    await db.prisma.user.create({ data: { id: userId, name: 'Synthetic analyst', email: `${id}@example.invalid` } });
    await db.prisma.member.createMany({ data: [id, other].map((organizationId) => ({ organizationId, userId, role: 'owner', orgRole: 'owner' })) });
    await db.prisma.project.createMany({
      data: [id, other].map((projectId) => ({ id: projectId, organizationId: projectId, name: projectId, slug: projectId })),
    });
  }, 120_000);
  afterAll(async () => {
    vi.useRealTimers();
    await db?.prisma.project.deleteMany({ where: { organizationId: { in: [id, other] } } });
    await db?.prisma.organization.deleteMany({ where: { id: { in: [id, other] } } });
    await db?.prisma.user.deleteMany({ where: { id: userId } });
    await db?.prisma.$disconnect();
  });

  it.each(['24h', '7d', '30d', '90d'] as const)('includes both partial edges for %s in UTC, Berlin DST and Riyadh', async (range) => {
    for (const now of ['2026-03-29T12:30:00Z', '2026-10-25T12:30:00Z', '2026-04-01T22:30:00Z']) {
      for (const timezone of ['UTC', 'Europe/Berlin', 'Asia/Riyadh']) {
        const interval = relationalInterval(range, timezone, new Date(now));
        await db.prisma.analyticsEvent.deleteMany({ where: { projectId: id } });
        await db.prisma.analyticsEvent.createMany({
          data: [
            { createdAt: interval.since, sessionId: 'one' },
            { createdAt: new Date(interval.until.getTime() - 1), sessionId: 'one' },
            { createdAt: new Date(interval.until.getTime() - 1000), sessionId: null },
            { createdAt: new Date(interval.since.getTime() - 1), sessionId: 'outside' },
            { createdAt: interval.previousSince, sessionId: 'previous-edge' },
            { createdAt: new Date(interval.previousSince.getTime() - 1), sessionId: 'before-previous' },
            { createdAt: interval.until, sessionId: 'future' },
          ].map((event) => ({ ...event, projectId: id, type: 'pageview' })),
        });
        const result = await relationalViewSummary([id], interval);
        expect(result.totalViews).toBe(3);
        // The equal window right before: both of its edges, nothing older.
        expect(result.previousTotalViews).toBe(2);
        expect(result.uniqueVisitors).toBe(1);
        expect(result.timeseries.reduce((sum, row) => sum + row.views, 0)).toBe(3);
        expect(result.timeseries[0]).toMatchObject({ views: 1 });
        expect(result.timeseries.at(-1)).toMatchObject({ views: 2 });
        expect(result.timeseries).toHaveLength(interval.dates.length);
      }
    }
  });

  it('counts redacted searches and all legacy terms without crossing project scope', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-08T12:30:00Z'));
    await db.prisma.analyticsEvent.createMany({
      data: [
        ...Array.from({ length: 12 }, (_, index) => ({ projectId: id, query: `legacy-${index}` })),
        ...Array.from({ length: 100 }, () => ({ projectId: id, query: null })),
        { projectId: other, query: 'outside' },
      ].map((event) => ({ ...event, type: 'search', createdAt: new Date('2026-11-08T12:00:00Z') })),
    });
    const project = await actions.getAnalyticsOverview(id, id, '24h', 'Asia/Riyadh');
    const workspace = await actions.getWorkspaceAnalytics(userId, '24h', 'Asia/Riyadh');
    expect(project.searches.total).toBe(112);
    expect(workspace.searches.total).toBe(113);
    expect(project.topSearches).toHaveLength(10);
    vi.useRealTimers();
  });

  describe('page feedback and dismissals for the website overview', () => {
    const vote = (path: string | null, query: string, sessionId: string | null, extra: object = {}) => ({
      projectId: id,
      type: 'feedback',
      path,
      query,
      sessionId,
      createdAt: new Date(until.getTime() - 60_000),
      ...extra,
    });
    const until = new Date();
    const since = new Date(until.getTime() - 30 * 86_400_000);
    const window = { since, until };
    beforeAll(async () => {
      for (const projectId of [id, other]) {
        const language = await db.prisma.language.create({ data: { projectId, code: 'en', label: 'English', isDefault: true } });
        const arabic = await db.prisma.language.create({ data: { projectId, code: 'ar', label: 'العربية' } });
        const branch = await db.prisma.branch.create({ data: { projectId, name: 'main', isDefault: true } });
        const draft = await db.prisma.branch.create({ data: { projectId, name: 'next' } });
        const page = (path: string, title: string, extra: object = {}) => ({
          projectId,
          languageId: language.id,
          branchId: branch.id,
          // The same paths on both websites, but never the same titles.
          title: projectId === other ? `Other website: ${title}` : title,
          slug: path,
          path,
          ...extra,
        });
        await db.prisma.page.createMany({
          data: [
            page('two-readers', 'Two readers'),
            page('one-reader', 'One reader'),
            // One path, four pages. The ids put the default language and version's own pages last.
            page('no-session', 'Shared, Arabic', { id: `${projectId}-shared-1`, languageId: arabic.id }),
            page('no-session', 'Shared, next version', { id: `${projectId}-shared-2`, branchId: draft.id }),
            page('no-session', 'Shared', { id: `${projectId}-shared-3` }),
            page('no-session', 'Shared, duplicate', { id: `${projectId}-shared-4` }),
            page('mostly-helpful', 'Mostly helpful'),
            page('only-helpful', 'Only helpful'),
            page('too-old', 'Too old'),
            page('dated-ahead', 'Dated ahead'),
            page('window-edge', 'Window edge'),
            page('a-search', 'A search'),
            page('a-group', 'A group', { kind: 'GROUP' }),
            ...(projectId === other ? [page('elsewhere', 'Elsewhere')] : []),
          ],
        });
      }
      await db.prisma.analyticsEvent.createMany({
        data: [
          // Pages this website doesn't have, with more voters than any it does.
          ...Array.from({ length: 60 }, (_, index) =>
            ['a', 'b', 'c', 'd', 'e'].map((session) => vote(`made-up-${index}`, 'not_helpful', session)),
          ).flat(),
          ...['a', 'b', 'c'].map((session) => vote('elsewhere', 'not_helpful', session)),
          ...['a', 'b', 'c'].map((session) => vote('a-group', 'not_helpful', session)),
          vote('two-readers', 'not_helpful', 'one'),
          vote('two-readers', 'not_helpful', 'two'),
          ...Array.from({ length: 3 }, () => vote('one-reader', 'not_helpful', 'one')),
          // Votes without a session count as one voter, on top of the known one.
          vote('no-session', 'not_helpful', null),
          vote('no-session', 'not_helpful', null),
          vote('no-session', 'not_helpful', 'one'),
          // Exactly 60% helpful: not a problem, however many voted against it.
          ...['a', 'b', 'c', 'd'].map((session) => vote('mostly-helpful', 'not_helpful', session)),
          ...Array.from({ length: 6 }, (_, index) => vote('mostly-helpful', 'helpful', `fan-${index}`)),
          vote('only-helpful', 'helpful', 'one'),
          vote(null, 'not_helpful', 'one'),
          vote('too-old', 'not_helpful', 'one', { createdAt: new Date(since.getTime() - 60_000) }),
          // Dated ahead by the reader's browser: not counted before that date.
          ...['a', 'b', 'c'].map((session) => vote('dated-ahead', 'not_helpful', session, { createdAt: new Date(until.getTime() + 6 * 86_400_000) })),
          // Could have been cast up to five minutes before the window.
          vote('window-edge', 'not_helpful', 'one', { createdAt: new Date(since.getTime() + 5 * 60_000 - 1) }),
          vote('elsewhere', 'not_helpful', 'one', { projectId: other }),
          vote('a-search', 'not_helpful', 'one', { type: 'search' }),
        ],
      });
    });
    afterAll(() => db.prisma.analyticsEvent.deleteMany({ where: { projectId: { in: [id, other] }, type: 'feedback' } }));

    it('counts distinct voters on existing pages most readers did not find helpful', async () => {
      expect(await relationalPageFeedbackVotes(id, window, 50)).toEqual([
        { path: 'no-session', helpful: 0, notHelpful: 3, voters: 2 },
        { path: 'two-readers', helpful: 0, notHelpful: 2, voters: 2 },
        { path: 'one-reader', helpful: 0, notHelpful: 3, voters: 1 },
      ]);
      // Made-up pages never use up the limit.
      expect((await relationalPageFeedbackVotes(id, window, 2)).map(({ path }) => path)).toEqual(['no-session', 'two-readers']);
    });

    it('lists, dismisses and restores a rated page without ClickHouse, one website at a time', async () => {
      vi.stubEnv('ANALYTICS_MODE', 'disabled');
      try {
        const { dismissReaderProblem, listReaderProblems, restoreReaderProblem } = await import('../actions/reader-problems');
        const listed = await listReaderProblems(id, id);
        expect(listed.sources).toEqual({ search: 'not_configured', questions: 'not_configured', feedback: 'available' });
        // Feedback doesn't say which page of a shared path it was about, so none is offered. The row is
        // titled as this website's default language and version title it, not with the bare address.
        expect(listed.problems.map(({ subject, pages, pagePath }) => [subject.text, pages.length, pagePath])).toEqual([
          ['Shared', 0, 'no-session'],
          ['Two readers', 1, 'two-readers'],
          ['One reader', 1, 'one-reader'],
        ]);
        const signals = listed.problems[1]?.signals ?? [];
        await dismissReaderProblem(id, id, signals);
        await dismissReaderProblem(id, id, signals);
        const stored = await db.prisma.readerProblemDismissal.findMany({ where: { projectId: { in: [id, other] } } });
        expect(stored).toEqual([
          { projectId: id, kind: 'page', signalKey: signals[0]?.key, expiresAt: expect.any(Date), createdAt: expect.any(Date) },
        ]);
        expect(JSON.stringify(stored)).not.toContain('two-readers');
        expect((await listReaderProblems(id, id)).problems.map(({ pagePath }) => pagePath)).toEqual(['no-session', 'one-reader']);
        await expect(listReaderProblems(other, id)).rejects.toMatchObject({ status: 404 });
        await expect(dismissReaderProblem(other, id, signals)).rejects.toMatchObject({ status: 404 });
        await restoreReaderProblem(other, other, signals);
        expect((await listReaderProblems(id, id)).problems).toHaveLength(2);
        await restoreReaderProblem(id, id, signals);
        expect((await listReaderProblems(id, id)).problems).toHaveLength(3);
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });

  it('returns at most 92 buckets and one visitor scalar for 50000 events/sessions', async () => {
    const interval = relationalInterval('90d', 'Europe/Berlin');
    await db.prisma.$executeRaw`INSERT INTO analytics_event (id, "projectId", type, "sessionId", "createdAt")
      SELECT ${id} || '-' || n, ${id}, 'pageview', 'visitor-' || n, ${interval.until}::timestamp - interval '1 minute' FROM generate_series(1, 50000) AS n`;
    const eventReads = vi.spyOn(db.prisma.analyticsEvent, 'findMany');
    const before = process.memoryUsage().heapUsed;
    const summary = await actions.getAnalyticsOverview(id, id, '90d', 'Europe/Berlin');
    const workspace = await actions.getWorkspaceAnalytics(userId, '90d', 'Europe/Berlin');
    expect(workspace.timeseries.length).toBeLessThanOrEqual(92);
    expect(eventReads).not.toHaveBeenCalled();
    eventReads.mockRestore();
    expect(summary.totalViews).toBeGreaterThanOrEqual(50_000);
    expect(summary.uniqueVisitors).toBeGreaterThanOrEqual(50_000);
    expect(summary.timeseries.length).toBeLessThanOrEqual(92);
    expect(JSON.stringify(summary).length).toBeLessThan(7000);
    process.stdout.write(
      `ANALYTICS_AGGREGATION_OBSERVATION ${JSON.stringify({ fixtureEvents: 50_000, resultBuckets: summary.timeseries.length, responseBytes: JSON.stringify(summary).length, observedHeapDelta: process.memoryUsage().heapUsed - before })}\n`,
    );
  }, 60_000);
});
