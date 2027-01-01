import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  type AiTurnRow,
  deleteAiConversation,
  deleteProjectAiConversations,
  queryAiChatEngagement,
  queryAiContentGaps,
  queryAiConversation,
  queryAiConversationSummary,
  queryAiConversations,
  queryAiQuestionProblems,
  queryAiUsageDaily,
  refreshAiUsageDaily,
} from './ai-conversations';
import { eventToClickHouseRow, getClickHouseClient } from './client';
import { buildAnalyticsEvent, UNKNOWN_VISITOR } from './events';
import { VISITOR_COUNT_CASES } from './testing';

// Never run synthetic writes against a default or production database.
const integration = process.env.CLICKHOUSE_URL ? describe : describe.skip;
integration('AI archive SQL integration', () => {
  it('aggregates isolated fixtures, filters and pages without leaking deleted content', async () => {
    // Synthetic rows go to a dedicated database (CI's or a local namespace), never the server default.
    expect(process.env.CLICKHOUSE_DATABASE ?? 'default').not.toBe('default');
    const client = getClickHouseClient('writer');
    const tenant = randomUUID();
    const project = randomUUID();
    const scope = { tenantId: tenant, projectId: project };
    const c1 = randomUUID(),
      c2 = randomUUID(),
      hidden = randomUUID(),
      deleted = randomUUID();
    const day = new Date(Date.now() - 3 * 86_400_000);
    day.setUTCHours(1, 0, 0, 0);
    const at = (hours: number) => new Date(day.getTime() + hours * 3_600_000).toISOString();
    const base: AiTurnRow = {
      tenant_id: tenant,
      project_id: project,
      conversation_id: c1,
      turn_id: randomUUID(),
      turn_index: 0,
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      occurred_at: at(0),
      received_at: at(0),
      deployment_id: 'test',
      version_slug: 'test',
      language: 'en',
      visibility: 'public',
      consent_state: 'granted',
      content_captured: 1,
      session_hash: null,
      page_path: '/docs',
      status: 'answered',
      no_answer_reason: '',
      question: 'How?',
      rewritten_query: '',
      answer: 'answer',
      question_key: 'a'.repeat(64),
      citations: '[]',
      suggestions: '[]',
      provider: 'test',
      model: 'test',
      prompt_version: 'test',
      input_tokens: 10,
      output_tokens: 20,
      tokens_known: 1,
      cost_micros: 1000,
      cost_known: 1,
      latency_ms: null,
      first_token_ms: null,
      retrieval_confidence: 0,
      chunk_count: 0,
    };
    const turns: AiTurnRow[] = [
      base,
      { ...base, turn_id: randomUUID(), turn_index: 1, occurred_at: at(1), status: 'no_answer', question: 'HOW now?', cost_known: 0 },
      {
        ...base,
        conversation_id: c2,
        turn_id: randomUUID(),
        occurred_at: at(24),
        language: 'ar',
        utility_model: 'test-mini',
        utility_input_tokens: 5,
        utility_output_tokens: 2,
        utility_cost_micros: 100,
        utility_tokens_known: 1,
        utility_cost_known: 1,
        question: '\u0643\u064a\u0641 \u0623\u0628\u062f\u0623\u061f',
        question_key: 'b'.repeat(64),
      },
      {
        ...base,
        conversation_id: hidden,
        turn_id: randomUUID(),
        occurred_at: at(24),
        cost_known: 0,
        content_captured: 0,
        question: '',
        question_key: '',
        page_path: '',
        status: 'failed',
      },
      { ...base, conversation_id: deleted, turn_id: randomUUID() },
      { ...base, turn_id: randomUUID(), occurred_at: at(26), question_key: '', status: 'no_answer' },
    ];
    const feedback = (index: number, rating: 'up' | 'down' | '', hours: number, reason = '') => {
      const turn = turns[index];
      if (!turn) throw new Error('Missing fixture turn');
      return {
        tenant_id: tenant,
        project_id: project,
        conversation_id: turn.conversation_id,
        turn_id: turn.turn_id,
        expires_at: base.expires_at,
        rating,
        reason,
        comment: '',
        content_captured: 1,
        language: 'en',
        consent_state: 'granted',
        created_at: at(0),
        updated_at: at(hours),
      };
    };
    const oldTurn = { ...base, conversation_id: randomUUID(), turn_id: randomUUID(), occurred_at: at(-90 * 24) };
    // A scripted reader: billed like anyone, but not a person in reader metrics.
    const botTurn: AiTurnRow = {
      ...base,
      conversation_id: randomUUID(),
      turn_id: randomUUID(),
      occurred_at: at(24),
      actor_type: 'bot',
      input_tokens: 7,
      output_tokens: 3,
      cost_micros: 1000,
    };
    // A usage day older than conversation retention: its turns are gone, its spend must stay.
    const pastDay = new Date(Date.now() - 120 * 86_400_000).toISOString().slice(0, 10);
    try {
      await client.insert({
        table: 'ai_conversation_turns',
        format: 'JSONEachRow',
        values: [
          ...turns,
          botTurn,
          oldTurn,
          { ...base, conversation_id: randomUUID(), turn_id: randomUUID(), expires_at: at(-1) },
          { ...base, project_id: randomUUID(), conversation_id: randomUUID(), turn_id: randomUUID() },
        ],
      });
      await client.insert({
        table: 'ai_conversation_feedback',
        format: 'JSONEachRow',
        values: [
          feedback(0, 'up', 2),
          feedback(1, 'down', 25, 'wrong'),
          feedback(2, 'down', 24, 'withdrawn'),
          feedback(2, '', 25),
          { ...feedback(0, 'down', 25, 'old turn'), conversation_id: oldTurn.conversation_id, turn_id: oldTurn.turn_id },
          feedback(4, 'down', 25, 'deleted'),
          { ...feedback(3, 'down', 25, 'expired'), expires_at: at(-1) },
        ],
      });
      await client.insert({
        table: 'ai_conversation_deletions',
        format: 'JSONEachRow',
        values: [{ tenant_id: tenant, project_id: project, conversation_id: deleted, deleted_at: at(0) }],
      });
      // Chat events travel the shared analytics_events pipeline; a retried insert is deduplicated.
      const context = {
        tenantId: tenant,
        projectId: project,
        siteId: project,
        source: 'public_site' as const,
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/150.0 Safari/537.36',
        privacy: { visibility: 'public' as const, allowCampaignDimensions: false, allowRawPublicSearchQueries: false },
        hashSalt: 'integration-only-salt',
      };
      const firstToken = eventToClickHouseRow(
        buildAnalyticsEvent(
          {
            consentState: 'unknown',
            occurredAt: at(0),
            payload: { name: 'chat_first_token', conversationId: c1, turnId: base.turn_id, durationMs: 125 },
          },
          context,
        ),
      );
      const bot = eventToClickHouseRow(
        buildAnalyticsEvent(
          { consentState: 'unknown', occurredAt: at(0), payload: { name: 'chat_first_token', conversationId: c2, durationMs: 9000 } },
          { ...context, userAgent: 'GPTBot/1.2' },
        ),
      );
      await client.insert({ table: 'analytics_events', format: 'JSONEachRow', values: [firstToken, firstToken, bot] });
      expect((await queryAiChatEngagement(scope, {})).medianFirstTokenMs).toBe(125);
      const days = [at(0).slice(0, 10), at(24).slice(0, 10)];
      await refreshAiUsageDaily(scope, days, client);
      await refreshAiUsageDaily(scope, days, client);
      const usage = await queryAiUsageDaily(scope, {});
      // Usage counts every billed turn, the scripted one included, and attributes
      // the utility model's tokens to it, not to the answer model.
      expect(usage.reduce((n, r) => n + Number(r.questions), 0)).toBe(6);
      expect(usage.reduce((n, r) => n + Number(r.input_tokens), 0)).toBe(62);
      expect(usage.find((r) => r.model === 'test-mini')).toMatchObject({ questions: 0, input_tokens: 5, output_tokens: 2, cost_micros: 100 });
      expect(usage.filter((r) => r.model === 'test').reduce((n, r) => n + Number(r.input_tokens), 0)).toBe(57);
      await client.insert({
        table: 'ai_usage_daily',
        format: 'JSONEachRow',
        values: [
          {
            tenant_id: tenant,
            project_id: project,
            day: pastDay,
            provider: 'test',
            model: 'test',
            questions: 7,
            answered: 7,
            no_answer: 0,
            failed: 0,
            cancelled: 0,
            input_tokens: 700,
            output_tokens: 70,
            cost_micros: 7000,
            cost_known_turns: 7,
            latency_ms_sum: 0,
            latency_turns: 0,
            first_token_ms_sum: 0,
            first_token_turns: 0,
            retrieval_cache_hits: 0,
            updated_at: at(0),
          },
        ],
      });
      const all = await queryAiConversations(scope, {});
      expect(all.items).toHaveLength(3);
      expect(all.items.map((r) => r.conversationId)).not.toContain(deleted);
      expect(all.items.find((r) => r.conversationId === hidden)).toMatchObject({ firstQuestion: null, pagePath: null });
      expect(all.items.find((r) => r.conversationId === c1)).toMatchObject({ rating: 'mixed', firstQuestion: 'How?', pagePath: '/docs', turns: 3 });
      expect((await queryAiConversations(scope, { q: 'hOw' })).items.map((r) => r.conversationId)).toEqual([c1]);
      expect((await queryAiConversations(scope, { q: '\u0643\u064a\u0641', language: 'ar' })).items.map((r) => r.conversationId)).toEqual([c2]);
      expect((await queryAiConversations(scope, { rating: 'up' })).items.map((r) => r.conversationId)).toEqual([c1]);
      expect((await queryAiConversations(scope, { rating: 'down', status: 'no_answer' })).items.map((r) => r.conversationId)).toEqual([c1]);
      expect((await queryAiConversations(scope, { rating: 'unrated' })).items.map((r) => r.conversationId).sort()).toEqual([c2, hidden].sort());
      const first = await queryAiConversations(scope, { limit: 1 });
      expect(first.nextCursor).toBeTruthy();
      const second = await queryAiConversations(scope, { limit: 1, cursor: first.nextCursor ?? undefined });
      const third = await queryAiConversations(scope, { limit: 1, cursor: second.nextCursor ?? undefined });
      expect([...first.items, ...second.items, ...third.items].map((r) => r.conversationId)).toEqual(all.items.map((r) => r.conversationId));
      expect(third.nextCursor).toBeNull();
      const summary = await queryAiConversationSummary(scope, { timezone: 'America/Los_Angeles' });
      // Reader counts are people only; tokens and cost include the scripted turn.
      expect(summary.totals).toEqual({ conversations: 3, questions: 5, answered: 2, noAnswer: 2, failed: 1 });
      expect(summary.feedback).toEqual({ up: 1, down: 1, reasons: [{ reason: 'wrong', count: 1 }] });
      expect(summary.usage).toEqual({ inputTokens: 62, outputTokens: 105, costUsd: 0.0041, costComplete: false });
      const localDay = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Los_Angeles',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(day);
      expect(summary.timeseries.find((r) => r.date === localDay)).toMatchObject({ questions: 2, up: 1, down: 0, costUsd: 0.001 });
      expect(summary.timeseries.reduce((n, r) => n + r.down, 0)).toBe(1);
      expect(summary.languages.sort((a, b) => a.language.localeCompare(b.language))).toEqual([
        { language: 'ar', questions: 1 },
        { language: 'en', questions: 4 },
      ]);
      expect((await queryAiConversationSummary(scope, { language: 'en' })).usage.costComplete).toBe(false);
      const unknown = await queryAiConversationSummary(scope, { language: 'ar', timezone: 'invalid/zone' });
      expect(unknown.usage.costComplete).toBe(true);
      expect(unknown.timeseries[0]?.date).toBe(at(24).slice(0, 10));
      expect((await queryAiContentGaps(scope, {})).items).toEqual([
        {
          question: 'HOW now?',
          language: 'en',
          askedCount: 2,
          noAnswerCount: 1,
          downCount: 1,
          lastAskedAt: at(1),
          sampleConversationId: c1,
          reason: 'no_answer',
        },
      ]);
      // The overview's version of the same question: one conversation failed it.
      const problem = {
        key: 'a'.repeat(64),
        question: 'HOW now?',
        language: 'en',
        unanswered: 1,
        notHelpful: 1,
        conversations: 1,
        visitors: 1,
        conversationId: c1,
        citedPageIds: [''],
        expiresInMs: expect.any(Number),
      };
      expect(await queryAiQuestionProblems(scope, 50)).toEqual([problem]);
      // Conversations are counted, not turns; the wording and link come from the
      // latest failure, not from a later good answer.
      const problemScope = { tenantId: tenant, projectId: randomUUID() };
      const asked = (conversation: string, hours: number, extra: Partial<AiTurnRow> = {}): AiTurnRow => ({
        ...base,
        project_id: problemScope.projectId,
        conversation_id: conversation,
        turn_id: randomUUID(),
        occurred_at: at(hours),
        ...extra,
      });
      const cites = (...pageIds: string[]) => JSON.stringify(pageIds.map((pageId) => ({ id: 'S1', pageId, title: '', path: pageId })));
      const [reader, other, removed] = [randomUUID(), randomUUID(), randomUUID()] as const;
      const badAnswer = asked(other, 5, { question: 'latest failure', citations: cites('install', 'second') });
      const secondBadAnswer = asked(reader, 4, { citations: cites('upgrade') });
      const rare = 'c'.repeat(64);
      // One visitor who starts a new conversation each time: not a repeated question.
      const alone = 'f'.repeat(64);
      // Saved before visitor keys, with a plain hash or without one: counted by conversation.
      const old = '9'.repeat(64);
      const oldAndNew = '8'.repeat(64);
      // One reader who asks with and without consent, and readers who only ask without.
      const changedConsent = '7'.repeat(64);
      const unknownOnly = '6'.repeat(64);
      const visitor = (digit: string) => `v1${digit.repeat(62)}`;
      await client.insert({
        table: 'ai_conversation_turns',
        format: 'JSONEachRow',
        values: [
          ...['1', '1', '1'].map((digit) => asked(randomUUID(), 6, { status: 'no_answer', question_key: alone, session_hash: visitor(digit) })),
          ...['1'.repeat(64), '1'.repeat(64), null].map((session_hash) =>
            asked(randomUUID(), 6, { status: 'no_answer', question_key: old, session_hash }),
          ),
          ...[null, visitor('1'), visitor('1')].map((session_hash) =>
            asked(randomUUID(), 6, { status: 'no_answer', question_key: oldAndNew, session_hash }),
          ),
          ...[UNKNOWN_VISITOR, visitor('1')].map((session_hash) =>
            asked(randomUUID(), 6, { status: 'no_answer', question_key: changedConsent, session_hash }),
          ),
          ...[UNKNOWN_VISITOR, UNKNOWN_VISITOR].map((session_hash) =>
            asked(randomUUID(), 6, { status: 'no_answer', question_key: unknownOnly, session_hash }),
          ),
          asked(reader, 1, { status: 'no_answer', session_hash: visitor('1') }),
          asked(reader, 2, { status: 'no_answer', session_hash: visitor('2') }),
          asked(reader, 3, { status: 'no_answer' }),
          secondBadAnswer,
          badAnswer,
          asked(randomUUID(), 6, { question: 'answered well', citations: cites('good') }),
          asked(randomUUID(), 6, { status: 'no_answer', question_key: rare, question: '', rewritten_query: 'asked once' }),
          asked(randomUUID(), 6, { status: 'no_answer', question_key: 'd'.repeat(64), actor_type: 'bot' }),
          asked(randomUUID(), 6, { status: 'no_answer', question_key: 'd'.repeat(64), content_captured: 0 }),
          asked(randomUUID(), 6, { question_key: 'e'.repeat(64) }),
          asked(removed, 7, { status: 'no_answer', question: 'deleted' }),
        ],
      });
      await client.insert({
        table: 'ai_conversation_feedback',
        format: 'JSONEachRow',
        values: [badAnswer, secondBadAnswer].map((turn) => ({
          ...feedback(0, 'down', 6),
          project_id: problemScope.projectId,
          conversation_id: turn.conversation_id,
          turn_id: turn.turn_id,
        })),
      });
      await client.insert({
        table: 'ai_conversation_deletions',
        format: 'JSONEachRow',
        values: [{ tenant_id: tenant, project_id: problemScope.projectId, conversation_id: removed, deleted_at: at(8) }],
      });
      const problems = await queryAiQuestionProblems(problemScope, 50);
      expect(problems).toEqual([
        {
          ...problem,
          question: 'latest failure',
          unanswered: 1,
          notHelpful: 2,
          conversations: 2,
          // Two visitor keys, plus both conversations from before them.
          visitors: 4,
          conversationId: other,
          citedPageIds: ['install', 'upgrade'],
        },
        // More conversations, but fewer visitors: listed after.
        expect.objectContaining({ key: old, conversations: 3, visitors: 3 }),
        expect.objectContaining({ key: oldAndNew, conversations: 3, visitors: 2 }),
        expect.objectContaining({ key: alone, conversations: 3, visitors: 1 }),
        expect.objectContaining({ key: unknownOnly, conversations: 2, visitors: 1 }),
        expect.objectContaining({ key: changedConsent, conversations: 2, visitors: 1 }),
        expect.objectContaining({ key: rare, question: 'asked once', conversations: 1, visitors: 1, notHelpful: 0, citedPageIds: [] }),
      ]);
      expect(await queryAiQuestionProblems(problemScope, 1)).toHaveLength(1);
      // Old, known and unknown visitors together, one question per case.
      const caseScope = { tenantId: tenant, projectId: randomUUID() };
      const caseKey = (index: number) => String(index).padStart(64, '0');
      const oldConversations = { old1: randomUUID(), old2: randomUUID() };
      await client.insert({
        table: 'ai_conversation_turns',
        format: 'JSONEachRow',
        values: VISITOR_COUNT_CASES.flatMap(([, , rows], index) =>
          rows.map((row) =>
            asked(row === 'old1' || row === 'old2' ? oldConversations[row] : randomUUID(), 6, {
              project_id: caseScope.projectId,
              status: 'no_answer',
              question_key: caseKey(index),
              session_hash: row.startsWith('old') ? null : row,
            }),
          ),
        ),
      });
      const counted = await queryAiQuestionProblems(caseScope, 50);
      expect(VISITOR_COUNT_CASES.map(([label], index) => [label, counted.find(({ key }) => key === caseKey(index))?.visitors])).toEqual(
        VISITOR_COUNT_CASES.map(([label, count]) => [label, count]),
      );
      // How long a question may still be kept: until the first of its turns or ratings expires.
      const expiryScope = { tenantId: tenant, projectId: randomUUID() };
      const soon = () => new Date(Date.now() + 40_000).toISOString();
      const turnsToExpire = ['1', '2', '3'].map((key) =>
        asked(randomUUID(), 6, { project_id: expiryScope.projectId, status: 'no_answer', question_key: key.repeat(64) }),
      );
      const [expiringTurn, ratedTurn] = turnsToExpire as [AiTurnRow, AiTurnRow];
      expiringTurn.expires_at = soon();
      await client.insert({ table: 'ai_conversation_turns', format: 'JSONEachRow', values: turnsToExpire });
      await client.insert({
        table: 'ai_conversation_feedback',
        format: 'JSONEachRow',
        values: [
          {
            ...feedback(0, 'down', 6),
            project_id: expiryScope.projectId,
            conversation_id: ratedTurn.conversation_id,
            turn_id: ratedTurn.turn_id,
            expires_at: soon(),
          },
        ],
      });
      const expiring = await queryAiQuestionProblems(expiryScope, 50);
      const left = (key: string) => expiring.find((row) => row.key === key.repeat(64))?.expiresInMs ?? Number.NaN;
      for (const key of ['1', '2']) {
        expect(left(key)).toBeGreaterThan(0);
        expect(left(key)).toBeLessThanOrEqual(40_000);
      }
      expect(left('3')).toBeGreaterThan(80_000_000);
      const gapProject = randomUUID();
      const gapTurn = { ...base, project_id: gapProject, cost_known: 0, turn_id: randomUUID() };
      await client.insert({ table: 'ai_conversation_turns', format: 'JSONEachRow', values: [gapTurn] });
      await client.insert({
        table: 'ai_conversation_feedback',
        format: 'JSONEachRow',
        values: [{ ...feedback(0, 'down', 2), project_id: gapProject, turn_id: gapTurn.turn_id }],
      });
      const gapScope = { tenantId: tenant, projectId: gapProject };
      expect((await queryAiContentGaps(gapScope, { limit: 1 })).items[0]).toMatchObject({
        reason: 'low_rating',
        askedCount: 1,
        noAnswerCount: 0,
        downCount: 1,
      });
      expect((await queryAiConversationSummary(gapScope, {})).usage).toMatchObject({ costUsd: null, costComplete: false });
      // A utility call that never reported leaves the answer model's cost known
      // and the turn's total "at least" that, before and after the rollup.
      const partialScope = { tenantId: tenant, projectId: randomUUID() };
      const partialTurn = {
        ...base,
        project_id: partialScope.projectId,
        truncated: 1,
        turn_id: randomUUID(),
        utility_model: 'test-mini',
        utility_input_tokens: 5,
        utility_output_tokens: 2,
        utility_tokens_known: 0,
        utility_cost_known: 0,
      };
      await client.insert({ table: 'ai_conversation_turns', format: 'JSONEachRow', values: [partialTurn] });
      const partialUsage = { inputTokens: 15, outputTokens: 22, costUsd: 0.001, costComplete: false };
      expect((await queryAiConversationSummary(partialScope, {})).usage).toEqual(partialUsage);
      await refreshAiUsageDaily(partialScope, [at(0).slice(0, 10)], client);
      const partial = await queryAiUsageDaily(partialScope, {});
      expect(partial.find((r) => r.model === 'test')).toMatchObject({ questions: 1, cost_micros: 1000, cost_known_turns: 0 });
      expect(partial.find((r) => r.model === 'test-mini')).toMatchObject({ questions: 0, input_tokens: 5, cost_micros: 0 });
      expect((await queryAiConversationSummary(partialScope, {})).usage).toEqual(partialUsage);
      const [partialDetail] = (await queryAiConversation(partialScope, partialTurn.conversation_id))?.turns ?? [];
      expect(partialDetail).toMatchObject({ truncated: true, inputTokens: null, outputTokens: null, costUsd: null });
      // A vote on a day without questions still shows in the daily series.
      const voteScope = { tenantId: tenant, projectId: randomUUID() };
      const voteTurn = { ...base, project_id: voteScope.projectId, conversation_id: randomUUID(), turn_id: randomUUID() };
      await client.insert({ table: 'ai_conversation_turns', format: 'JSONEachRow', values: [voteTurn] });
      await client.insert({
        table: 'ai_conversation_feedback',
        format: 'JSONEachRow',
        values: [{ ...feedback(0, 'up', 48), project_id: voteScope.projectId, conversation_id: voteTurn.conversation_id, turn_id: voteTurn.turn_id }],
      });
      const voted = await queryAiConversationSummary(voteScope, {});
      expect(voted.feedback).toMatchObject({ up: 1, down: 0 });
      expect(voted.timeseries).toEqual([
        expect.objectContaining({ date: at(0).slice(0, 10), questions: 1, up: 0 }),
        expect.objectContaining({ date: at(48).slice(0, 10), questions: 0, up: 1 }),
      ]);
      await deleteAiConversation(scope, c1, client);
      expect((await queryAiChatEngagement(scope, {})).medianFirstTokenMs).toBeNull();
      // c2, the hidden conversation and the scripted turn remain.
      expect((await queryAiUsageDaily(scope, {})).reduce((n, r) => n + Number(r.questions), 0)).toBe(3);
      // Deleting one conversation never rebuilds days whose turns have expired.
      const past = await client.query({
        query:
          'SELECT sum(questions) AS questions FROM ai_usage_daily FINAL WHERE tenant_id={tenant:String} AND project_id={project:String} AND day={day:Date}',
        query_params: { tenant, project, day: pastDay },
        format: 'JSONEachRow',
      });
      expect(Number((await past.json<{ questions: string }>())[0]?.questions)).toBe(7);
      // A project-wide tombstone must exclude both sources even when facts still exist.
      await client.insert({
        table: 'ai_conversation_deletions',
        format: 'JSONEachRow',
        values: [{ tenant_id: tenant, project_id: project, conversation_id: '', deleted_at: at(0) }],
      });
      expect((await queryAiConversations(scope, {})).items).toEqual([]);
      expect((await queryAiConversationSummary(scope, {})).totals.questions).toBe(0);
      expect((await queryAiContentGaps(scope, {})).items).toEqual([]);
      expect(await queryAiQuestionProblems(scope, 50)).toEqual([]);
      await deleteProjectAiConversations(tenant, project);
      expect(await queryAiUsageDaily(scope, {})).toEqual([]);
    } finally {
      for (const table of ['ai_conversation_turns', 'ai_conversation_feedback', 'analytics_events', 'ai_usage_daily', 'ai_conversation_deletions']) {
        await client.command({
          query: `ALTER TABLE ${table} DELETE WHERE tenant_id={tenant:String} SETTINGS mutations_sync=2`,
          query_params: { tenant },
        });
      }
    }
  }, 60_000);
});
