import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { demoAnalyticsEvents } from '../../scripts/demo-data';
import { getClickHouseClient, insertAnalyticsEvents } from '../client';
import { UNKNOWN_VISITOR } from '../events';
import { deleteProjectAnalytics } from '../privacy';
import { refreshProjectInsightsRollups } from '../rollups';
import { fixedAnalyticsEvent, VISITOR_COUNT_CASES } from '../testing';
import { readInsightsProjectStatus } from './cache';
import { readPageDetail, readPages } from './pages';
import { resolveInsightsMeta } from './period';
import {
  queryAiVisibilityInsights,
  queryFailedSearchTerms,
  queryFeedbackInsights,
  queryOverviewInsights,
  queryPageDetailInsights,
  queryPageFeedbackVotes,
  queryPagesInsights,
  queryPerformanceInsights,
  querySearchInsights,
} from './queries';
import { InsightsReader, type InsightsScope } from './reader';
import { readAiVisibility, readFeedback, readOverview, readPerformance } from './reports';
import { readSearch, TERM_VISITORS, termStatistics } from './search';

const integration = process.env.CLICKHOUSE_INTEGRATION === '1' ? describe : describe.skip;
integration('insights over real deduplicated facts', () => {
  const projectId = `insights-${randomUUID()}`;
  const scope: InsightsScope = {
    tenantId: 'fictional-insights-test',
    projectId,
    visibility: 'visible',
    titles: new Map([['guides/api', 'API guide']]),
    meta: resolveInsightsMeta({ range: '7d', timezone: 'Asia/Kathmandu', compare: 'previous' }),
  };
  beforeAll(async () => {
    vi.stubEnv('ANALYTICS_MODE', 'clickhouse');
    const events = demoAnalyticsEvents(scope.tenantId, projectId, 1);
    await insertAnalyticsEvents(events);
    await insertAnalyticsEvents(events.slice(0, 12));
    const request = events.find((event) => event.payload.name === 'search_query_submitted' && event.sensitiveQueryText === 'api tokens');
    if (request?.payload.name !== 'search_query_submitted') throw new Error('Missing synthetic search fixture');
    const searchId = request.payload.searchId;
    // Ten second-result clicks must outweigh the nine first-result clicks, and
    // click-position averages must weight clicks rather than per-search means.
    await insertAnalyticsEvents(
      Array.from({ length: 10 }, () => ({
        ...request,
        eventId: randomUUID(),
        occurredAt: new Date(Date.parse(request.occurredAt) + 30_000).toISOString(),
        queryHash: null,
        sensitiveQueryText: null,
        payload: { name: 'search_result_clicked', searchId, path: 'guides/authentication', resultPosition: 4 },
      })),
    );
  }, 60_000);
  afterAll(async () => {
    await deleteProjectAnalytics(scope.tenantId, projectId);
    vi.unstubAllEnvs();
  }, 60_000);

  it('executes every SQL report without degradation', async () => {
    const reader = new InsightsReader(scope);
    expect(await reader.ready()).toBe(true);
    for (const report of [readOverview, readPages, readSearch, readFeedback, readAiVisibility, readPerformance]) {
      const result = await report(reader);
      expect(result.meta.availability).not.toBe('unavailable');
    }
    expect((await readPageDetail(reader, 'guides/api')).title).toBe('API guide');
  }, 60_000);
  it('counts deduplicated drafting events by connection with exact period and tenant scope', async () => {
    const draftingProject = `${projectId}-drafting`;
    const now = Date.now();
    const draftingScope = {
      ...scope,
      projectId: draftingProject,
      meta: resolveInsightsMeta({ range: '7d', timezone: 'UTC', compare: 'none' }, new Date(now)),
    };
    const event = (connectionSource: 'workspace' | 'instance' | undefined, extra: Partial<Parameters<typeof fixedAnalyticsEvent>[0]> = {}) =>
      fixedAnalyticsEvent({
        tenantId: scope.tenantId,
        projectId: draftingProject,
        siteId: draftingProject,
        eventId: randomUUID(),
        source: 'dashboard',
        occurredAt: new Date(now - 1000).toISOString(),
        receivedAt: new Date(now).toISOString(),
        payload: { name: 'answer_completed', connectionSource, provider: 'openrouter', model: 'fictional-model' },
        ...extra,
      });
    const workspace = event('workspace');
    try {
      await insertAnalyticsEvents([
        workspace,
        workspace,
        event('workspace', { payload: { name: 'answer_started', connectionSource: 'workspace', provider: 'openai', model: 'other-model' } }),
        event('instance'),
        event(undefined),
        event('workspace', { source: 'public_site' }),
        event('workspace', { tenantId: `${scope.tenantId}-other` }),
        event('workspace', { occurredAt: new Date(now - 8 * 86_400_000).toISOString() }),
        event('workspace', { occurredAt: new Date(now).toISOString() }),
      ]);
      const result = await readAiVisibility(new InsightsReader(draftingScope));
      expect(result.drafting.total).toBe(4);
      expect(result.drafting.connections).toEqual([
        expect.objectContaining({ connection: 'workspace', events: 2, share: 0.5 }),
        expect.objectContaining({ connection: 'instance', events: 1, share: 0.25 }),
        expect.objectContaining({ connection: 'unknown', events: 1, share: 0.25 }),
      ]);
      expect(result.drafting.connections[0]?.models).toEqual(
        expect.arrayContaining([
          ['openrouter', 'fictional-model'],
          ['openai', 'other-model'],
        ]),
      );
      const empty = await readAiVisibility(new InsightsReader({ ...draftingScope, projectId: `${draftingProject}-empty` }));
      expect(empty.drafting).toEqual({ total: 0, connections: [] });
    } finally {
      await deleteProjectAnalytics(scope.tenantId, draftingProject);
      await deleteProjectAnalytics(`${scope.tenantId}-other`, draftingProject);
    }
  }, 60_000);
  it('answers all seven contracts, excludes bots, settles bursts and computes CTR', async () => {
    const overview = await queryOverviewInsights(scope);
    expect(overview.kpis.pageViews).toEqual({ value: 24, previous: 0 });
    expect(overview.kpis.visits.value).toBe(12);
    expect(overview.kpis.searches.value).toBe(15);
    const pages = await queryPagesInsights(scope);
    expect(pages.rows.find((row) => row.path === 'guides/api')?.title).toBe('API guide');
    const page = await queryPageDetailInsights(scope, 'guides/api');
    expect(page.kpis.views.value).toBe(15);
    expect(page.webVitals.samples).toBe(3);
    expect(page.previousPages).toContainEqual({ path: 'introduction', clicks: 3 });
    const search = await querySearchInsights(scope);
    expect(search.kpis.clickThroughRate.value).toBeCloseTo(12 / 15);
    expect(search.kpis.refinementRate.value).toBeCloseTo(3 / 15);
    expect(search.kpis.zeroResultRate.value).toBeCloseTo(3 / 15);
    expect(search.topTerms.map((row) => row.term)).toContain('api tokens');
    expect(search.kpis.averageClickPosition.value).toBeCloseTo(2.5);
    expect(search.topTerms.find((row) => row.term === 'api tokens')?.topResultPath).toBe('guides/authentication');
    expect(search.topTerms.map((row) => row.term)).not.toContain('api');
    const feedback = await queryFeedbackInsights(scope);
    expect(feedback.kpis.helpful.value).toBe(9);
    expect(feedback.kpis.notHelpful.value).toBe(3);
    const ai = await queryAiVisibilityInsights(scope);
    expect(ai.kpis.aiCrawlerRequests.value).toBe(36);
    expect(ai.kpis.searchEngineRequests.value).toBe(12);
    expect(ai.kpis.aiAssistantVisits.value).toBe(4);
    const performance = await queryPerformanceInsights(scope);
    expect(performance.overall.samples).toBe(12);
    expect(performance.overall.clsP75).toBeGreaterThan(0);
    expect(performance.overall.rating?.poor).toBeCloseTo(0.25);
    expect((await queryOverviewInsights({ ...scope, tenantId: 'another-tenant' })).kpis.pageViews.value).toBe(0);
  }, 60_000);
  it('fills all count series and aligns empty previous buckets', async () => {
    const overview = await queryOverviewInsights(scope);
    expect(overview.pageViewsSeries.length).toBeGreaterThan(1);
    expect(overview.previousPageViewsSeries).toHaveLength(overview.pageViewsSeries.length);
    expect(overview.previousPageViewsSeries.every((point) => point.value === 0)).toBe(true);
    expect(overview.pageViewsSeries.some((point) => point.value === 0)).toBe(true);
    const page = await queryPageDetailInsights(scope, 'guides/api');
    expect(page.viewsSeries).toHaveLength(overview.pageViewsSeries.length);
    expect(page.feedback.series).toHaveLength(page.viewsSeries.length);
    const search = await querySearchInsights(scope);
    expect(search.searchesSeries).toHaveLength(page.viewsSeries.length);
    expect(search.zeroResultSeries).toHaveLength(page.viewsSeries.length);
    expect((await queryFeedbackInsights(scope)).series).toHaveLength(page.viewsSeries.length);
    const ai = await queryAiVisibilityInsights(scope);
    expect(ai.assistantReferralSeries).toHaveLength(page.viewsSeries.length);
    expect(ai.crawlerSeries.every((series) => series.points.length === page.viewsSeries.length)).toBe(true);
  }, 60_000);
  it('uses visit arrival channels/referrers, filters non-AI bots and retains freshness after raw erasure', async () => {
    const isolated = { ...scope, projectId: `${projectId}-regressions` };
    const start = Date.now() - 3_600_000;
    const event = (offset: number, overrides: Parameters<typeof fixedAnalyticsEvent>[0]) =>
      fixedAnalyticsEvent({
        tenantId: isolated.tenantId,
        projectId: isolated.projectId,
        eventId: randomUUID(),
        occurredAt: new Date(start + offset).toISOString(),
        receivedAt: new Date(start + offset).toISOString(),
        ...overrides,
      });
    await insertAnalyticsEvents([
      event(0, { sessionHash: 'a'.repeat(64), channel: 'search', payload: { name: 'page_view', path: 'landing', referrer: 'google.com' } }),
      event(1000, { sessionHash: 'a'.repeat(64), payload: { name: 'page_view', path: 'target' } }),
      event(2000, { sessionHash: 'a'.repeat(64), payload: { name: 'page_view', path: 'target' } }),
      event(3000, { channel: 'referral', payload: { name: 'page_view', path: 'target', referrer: 'example.org' } }),
      event(4000, {
        actorType: 'bot',
        botCategory: 'search_engine',
        payload: { name: 'crawler_request', path: 'target', resource: 'page', statusCode: 200 },
      }),
      event(5000, {
        actorType: 'bot',
        botCategory: 'ai_search',
        payload: { name: 'crawler_request', path: 'target', resource: 'page', statusCode: 200 },
      }),
      // The Markdown variant of the same page is the same page in every report.
      event(6000, {
        actorType: 'bot',
        botCategory: 'ai_training',
        payload: { name: 'crawler_request', path: '/target.md', resource: 'markdown', statusCode: 200 },
      }),
    ]);
    try {
      const page = await readPageDetail(new InsightsReader(isolated), 'target');
      expect(page.channels).toEqual(
        expect.arrayContaining([
          { channel: 'search', visits: 1 },
          { channel: 'referral', visits: 1 },
        ]),
      );
      expect(page.channels).not.toContainEqual(expect.objectContaining({ channel: 'direct' }));
      expect(page.referrers).toEqual(
        expect.arrayContaining([
          { domain: 'google.com', visits: 1 },
          { domain: 'example.org', visits: 1 },
        ]),
      );
      expect((await readPages(new InsightsReader(isolated))).rows.find((row) => row.path === 'target')?.aiCrawlerRequests).toBe(2);
      expect(page.aiCrawlers.reduce((sum, bot) => sum + bot.requests, 0)).toBe(2);
      const ai = await readAiVisibility(new InsightsReader(isolated));
      expect(ai.topCrawledPages.map((row) => [row.path, row.requests])).toEqual([['target', 3]]);
      expect(ai.kpis.crawledPages.value).toBe(1);
      const before = await readInsightsProjectStatus(isolated);
      expect(Date.parse(before.lastEventAt ?? '')).toBe(start + 3000);
      await getClickHouseClient('writer').command({
        query: 'ALTER TABLE analytics_events DELETE WHERE tenant_id = {t:String} AND project_id = {p:String}',
        query_params: { t: isolated.tenantId, p: isolated.projectId },
        clickhouse_settings: { mutations_sync: '1' },
      });
      expect(await readInsightsProjectStatus(isolated)).toEqual(before);
      await deleteProjectAnalytics(isolated.tenantId, isolated.projectId);
      expect(await readInsightsProjectStatus(isolated)).toEqual({ deleted: true, lastEventAt: null });
    } finally {
      await deleteProjectAnalytics(isolated.tenantId, isolated.projectId);
    }
  }, 60_000);
  it('checks one tombstone per endpoint, returns unknown on failure/disabled reads', async () => {
    const client = getClickHouseClient();
    const spy = vi.spyOn(client, 'query');
    await queryOverviewInsights({ ...scope, client });
    expect(spy.mock.calls.filter(([arg]) => arg.query.includes('analytics_deletion_tombstones'))).toHaveLength(1);
    spy.mockRestore();
    const broken = { query: vi.fn().mockRejectedValue(new Error('unavailable')) } as unknown as typeof client;
    expect((await querySearchInsights({ ...scope, client: broken })).meta.availability).toBe('unavailable');
    vi.stubEnv('ANALYTICS_MODE', 'disabled');
    expect((await queryOverviewInsights({ ...scope, client: broken })).meta.availability).toBe('not_configured');
    vi.stubEnv('ANALYTICS_MODE', 'clickhouse');
  }, 60_000);

  it('returns unknown KPI comparisons for periods outside raw retention', async () => {
    const expired = {
      ...scope,
      meta: { ...scope.meta, previous: null, current: { from: new Date(Date.now() - 200 * 86_400_000).toISOString(), to: scope.meta.current.to } },
    };
    const report = await queryAiVisibilityInsights(expired);
    expect(report.meta.availability).toBe('partial');
    expect(report.kpis.aiCrawlerRequests.value).toBeNull();
    expect(report.kpis.aiAssistantVisits.value).toBeNull();
  }, 60_000);

  it('hides every term one visitor searched for, however many visits, and respects a later opt-out', async () => {
    const privateScope = { ...scope, projectId: `${projectId}-privacy` };
    const visitorHash = `v1${'a'.repeat(62)}`;
    const events = demoAnalyticsEvents(scope.tenantId, privateScope.projectId, 1).map((event) => ({ ...event, anonymousUserHash: visitorHash }));
    await insertAnalyticsEvents(events);
    try {
      const result = await querySearchInsights(privateScope);
      expect(result.topTerms).toEqual([]);
      expect(result.refinements).toEqual([]);
      expect(result.hiddenTerms.searches).toBe(result.kpis.searches.value);
      const optedOut = await querySearchInsights({ ...scope, visibility: 'disabled_by_setting' });
      expect(optedOut.topTerms).toEqual([]);
      expect(optedOut.hiddenTerms.searches).toBe(15);
    } finally {
      await deleteProjectAnalytics(privateScope.tenantId, privateScope.projectId);
    }
  }, 60_000);

  describe('reader problems for the website overview', () => {
    const problemScope: InsightsScope = {
      tenantId: scope.tenantId,
      projectId: `${projectId}-problems`,
      visibility: 'visible',
      meta: resolveInsightsMeta({ range: '30d', timezone: 'UTC', compare: 'none' }),
    };
    const event = (overrides: Parameters<typeof fixedAnalyticsEvent>[0], minutesAgo = 60) => {
      const at = new Date(Date.now() - minutesAgo * 60_000).toISOString();
      return fixedAnalyticsEvent({
        tenantId: problemScope.tenantId,
        projectId: problemScope.projectId,
        siteId: problemScope.projectId,
        eventId: randomUUID(),
        occurredAt: at,
        receivedAt: at,
        ...overrides,
      });
    };
    const visit = () => randomUUID().replaceAll('-', '').repeat(2);
    const newVisitor = () => `v1${visit().slice(2)}`;
    const termHash = (term: string) => createHash('sha256').update(term).digest('hex');
    /** One search: what it found, and whether the reader opened a result. */
    const search = (
      term: string,
      resultCount: number,
      { session = visit() as string | null, visitor = newVisitor() as string | null, clicked = false, minutesAgo = 60 } = {},
    ) => {
      const searchId = randomUUID();
      return [
        event(
          {
            sessionHash: session,
            anonymousUserHash: visitor,
            queryHash: termHash(term),
            sensitiveQueryText: term,
            payload: { name: 'search_query_submitted', searchId },
          },
          minutesAgo,
        ),
        event({ sessionHash: session, payload: { name: 'search_results_returned', searchId, resultCount } }, minutesAgo),
        ...(clicked
          ? [event({ sessionHash: session, payload: { name: 'search_result_clicked', searchId, path: 'guide', resultPosition: 1 } }, minutesAgo - 1)]
          : []),
      ];
    };
    const vote = (
      path: string,
      feedback: 'helpful' | 'not_helpful',
      sessionHash: string | null,
      target: 'page' | 'answer' = 'page',
      minutesAgo = 60,
    ) => event({ sessionHash, payload: { name: 'feedback_submitted', path, feedback, target } }, minutesAgo);
    const reader = visit();
    const sameVisitor = newVisitor();
    const outsideWindow = 31 * 24 * 60;
    const paths = [
      'two-readers',
      'one-reader',
      'no-consent',
      'mostly-helpful',
      'only-helpful',
      'about-an-answer',
      'long-ago',
      'by-a-bot',
      'sent-early',
    ];

    beforeAll(async () => {
      await insertAnalyticsEvents([
        // 100 terms searched more often than the failing ones, all answered.
        ...Array.from({ length: 100 }, (_, term) => Array.from({ length: 4 }, () => search(`popular ${term}`, 5, { clicked: true })).flat()).flat(),
        ...Array.from({ length: 3 }, () => search('failing term', 0)).flat(),
        ...Array.from({ length: 3 }, () => search('never opened', 5)).flat(),
        // Two visits are too few to call a term with results a problem.
        ...Array.from({ length: 2 }, () => search('barely searched', 5)).flat(),
        // One visitor who sent a new session id each time, one visit from before visitor keys, and
        // searches without consent: all three terms stay hidden.
        ...Array.from({ length: 3 }, () => search('one visitor only', 0, { visitor: sameVisitor })).flat(),
        ...Array.from({ length: 3 }, () => search('one old visit', 0, { visitor: null, session: reader })).flat(),
        ...Array.from({ length: 3 }, () => search('nobody known', 0, { visitor: null, session: null })).flat(),
        // Searches whose network wasn't known count as one visitor, and add nothing to a known one.
        ...Array.from({ length: 3 }, () => search('unknown only', 0, { visitor: UNKNOWN_VISITOR })).flat(),
        ...[UNKNOWN_VISITOR, sameVisitor, UNKNOWN_VISITOR].flatMap((visitor) => search('known and unknown', 0, { visitor })),
        ...[UNKNOWN_VISITOR, sameVisitor, newVisitor()].flatMap((visitor) => search('unopened, one unknown', 5, { visitor })),
        // Searches from before visitor keys count by visit, also when the row holds an id its client chose.
        ...[null, 'a'.repeat(64)].flatMap((visitor) => search('two old visits', 0, { visitor })),
        // One old visit and one visitor add up to two.
        ...search('old and new', 0, { visitor: null }),
        ...search('old and new', 0),
        // Two visitors are too few here, however many visits they made.
        ...[sameVisitor, sameVisitor, newVisitor()].flatMap((visitor) => search('opened by nobody', 5, { visitor })),
        // One old visit and two visitors are enough.
        ...[null, newVisitor(), newVisitor()].flatMap((visitor) => search('unopened, old and new', 5, { visitor })),
        ...Array.from({ length: 3 }, () => search('long ago', 0, { minutesAgo: outsideWindow })).flat(),
      ]);
      await insertAnalyticsEvents([
        // Cast before the window, with a date inside it.
        { ...vote('sent-early', 'not_helpful', visit()), receivedAt: new Date(Date.now() - outsideWindow * 60_000).toISOString() },
        vote('two-readers', 'not_helpful', visit()),
        vote('two-readers', 'not_helpful', visit()),
        vote('one-reader', 'not_helpful', reader),
        vote('one-reader', 'not_helpful', reader),
        vote('one-reader', 'not_helpful', reader),
        // Votes without a visit count as one voter, on top of the known one.
        vote('no-consent', 'not_helpful', null),
        vote('no-consent', 'not_helpful', null),
        vote('no-consent', 'not_helpful', visit()),
        // Exactly 60% helpful: not a problem, however many voted against it.
        ...Array.from({ length: 4 }, () => vote('mostly-helpful', 'not_helpful', visit())),
        // Pages this website doesn't have, with more voters than any it does.
        ...Array.from({ length: 60 }, (_, page) => Array.from({ length: 5 }, () => vote(`made-up-${page}`, 'not_helpful', visit()))).flat(),
        ...Array.from({ length: 6 }, () => vote('mostly-helpful', 'helpful', visit())),
        vote('only-helpful', 'helpful', visit()),
        vote('about-an-answer', 'not_helpful', visit(), 'answer'),
        vote('long-ago', 'not_helpful', visit(), 'page', outsideWindow),
        { ...vote('by-a-bot', 'not_helpful', visit()), actorType: 'bot' as const },
      ]);
    }, 60_000);
    afterAll(() => deleteProjectAnalytics(problemScope.tenantId, problemScope.projectId), 60_000);

    it('finds failing terms outside the most-searched hundred', async () => {
      const report = await querySearchInsights(problemScope);
      expect(report.failedTerms.map((row) => row.term)).not.toContain('failing term');
      expect(report.hiddenTerms.terms).toBe(5);
      const result = await queryFailedSearchTerms(problemScope, 50);
      expect(result.meta.availability).toBe('complete');
      const oldAndNew = ['two old visits', 'old and new'].map((term) => ({
        termId: termHash(term).slice(0, 24),
        term,
        visits: 2,
        zeroResults: 2,
        noClicks: 0,
      }));
      const unopened = ['never opened', 'unopened, old and new'].map((term) => ({
        termId: termHash(term).slice(0, 24),
        term,
        visits: 3,
        zeroResults: 0,
        noClicks: 3,
      }));
      const byId = (a: { termId: string }, b: { termId: string }) => (a.termId < b.termId ? -1 : 1);
      expect(result.terms).toEqual([
        { termId: termHash('failing term').slice(0, 24), term: 'failing term', visits: 3, zeroResults: 3, noClicks: 0 },
        ...oldAndNew.sort(byId),
        ...unopened.sort(byId),
      ]);
      expect((await queryFailedSearchTerms(problemScope, 1)).terms.map((row) => row.term)).toEqual(['failing term']);
    }, 60_000);
    it.each(VISITOR_COUNT_CASES)(
      'counts %s as %i for searches and for results nobody opened',
      async (_label, count, rows) => {
        const caseScope = { ...problemScope, projectId: `${projectId}-count-${randomUUID()}` };
        // One browser session throughout, except where the rows name a second old one.
        const sessions = { old1: visit(), old2: visit() };
        const searches = (term: string, results: number) =>
          rows.flatMap((row, index) =>
            search(term, results, {
              session: row === 'old2' ? sessions.old2 : sessions.old1,
              visitor: row.startsWith('old') ? null : row,
              minutesAgo: 60 + index * 5 + results,
            }).map((item) => ({ ...item, projectId: caseScope.projectId, siteId: caseScope.projectId })),
          );
        await insertAnalyticsEvents([...searches('found nothing', 0), ...searches('unopened', 1)]);
        try {
          const reader = new InsightsReader(caseScope);
          const terms = await reader.rows<{ visitors: number; visible: number }>(
            `${termStatistics(`, ${TERM_VISITORS} AS visitors`)} SELECT visitors, visible FROM term_statistics`,
          );
          const shown = count >= 2 ? 1 : 0;
          expect(terms.map((row) => [Number(row.visitors), Number(row.visible)])).toEqual([
            [count, shown],
            [count, shown],
          ]);
          const failed = (await queryFailedSearchTerms(caseScope, 50)).terms.map(({ term }) => term);
          expect(failed).toEqual([...(shown ? ['found nothing'] : []), ...(count >= 3 ? ['unopened'] : [])]);
        } finally {
          await deleteProjectAnalytics(caseScope.tenantId, caseScope.projectId);
        }
      },
      60_000,
    );
    it('returns no term once the website opts out or goes private, nor for another tenant', async () => {
      for (const visibility of ['disabled_by_setting', 'private_site'] as const)
        expect((await queryFailedSearchTerms({ ...problemScope, visibility }, 50)).terms).toEqual([]);
      expect((await queryFailedSearchTerms({ ...problemScope, tenantId: 'another-tenant' }, 50)).terms).toEqual([]);
      expect((await queryPageFeedbackVotes({ ...problemScope, tenantId: 'another-tenant' }, paths, 50)).pages).toEqual([]);
    }, 60_000);
    it('counts distinct voters on known pages most readers did not find helpful', async () => {
      const result = await queryPageFeedbackVotes(problemScope, paths, 50);
      expect(result.pages).toEqual([
        { path: 'no-consent', helpful: 0, notHelpful: 3, voters: 2 },
        { path: 'two-readers', helpful: 0, notHelpful: 2, voters: 2 },
        { path: 'one-reader', helpful: 0, notHelpful: 3, voters: 1 },
      ]);
      // Made-up pages never use up the limit.
      expect((await queryPageFeedbackVotes(problemScope, paths, 2)).pages.map((row) => row.path)).toEqual(['no-consent', 'two-readers']);
      expect((await queryPageFeedbackVotes(problemScope, [], 50)).pages).toEqual([]);
    }, 60_000);
    it('accepts more page paths than fit in a URL or in one server parameter', async () => {
      const filler = Array.from({ length: 10_000 }, (_, index) => `دليل/it's-a-long-page-path-${index}`);
      const result = await queryPageFeedbackVotes(problemScope, [...filler, ...paths], 50);
      expect(result.meta.availability).toBe('complete');
      expect(result.pages).toHaveLength(3);
    }, 60_000);
    it('reports a failed read as unavailable', async () => {
      const client = { query: vi.fn().mockRejectedValue(new Error('unavailable')) } as unknown as ReturnType<typeof getClickHouseClient>;
      expect(await queryFailedSearchTerms({ ...problemScope, client }, 50)).toMatchObject({ meta: { availability: 'unavailable' }, terms: [] });
      expect(await queryPageFeedbackVotes({ ...problemScope, client }, paths, 50)).toMatchObject({
        meta: { availability: 'unavailable' },
        pages: [],
      });
    });
  });

  it('rebuilds duplicate-safe page/session/vital/crawler/referral snapshots', async () => {
    const client = getClickHouseClient('writer');
    await refreshProjectInsightsRollups(scope.tenantId, scope.projectId, client);
    await refreshProjectInsightsRollups(scope.tenantId, scope.projectId, client);
    const result = await client.query({
      query: `SELECT
      (SELECT sum(views) FROM analytics_pages_hourly WHERE tenant_id = {t:String} AND project_id = {p:String}) AS views,
      (SELECT count() FROM analytics_sessions WHERE tenant_id = {t:String} AND project_id = {p:String}) AS sessions,
      (SELECT sum(samples) FROM analytics_web_vitals_hourly WHERE tenant_id = {t:String} AND project_id = {p:String}) AS vitals,
      (SELECT sum(requests) FROM analytics_crawlers_hourly WHERE tenant_id = {t:String} AND project_id = {p:String}) AS crawls`,
      query_params: { t: scope.tenantId, p: scope.projectId },
      format: 'JSONEachRow',
    });
    const row = (await result.json<Record<string, number>>())[0];
    expect(Number(row?.views)).toBe(24);
    expect(Number(row?.sessions)).toBe(12);
    expect(Number(row?.vitals)).toBe(12);
    expect(Number(row?.crawls)).toBe(60);
  }, 60_000);
});
