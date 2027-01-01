import { UNKNOWN_VISITOR } from '@nibleaf/clickhouse';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  env: { AI_CONVERSATION_ENCRYPTION_KEY: Buffer.alloc(32, 5).toString('base64'), AI_CONVERSATION_RETENTION_DAYS: 90 },
  mode: 'clickhouse',
  salt: 'test-only-salt' as string | undefined,
  createJob: vi.fn(),
  markPending: vi.fn(async () => ({ accepted: true })),
}));
vi.mock('@nibleaf/database', () => ({ markAnalyticsStoragePending: mocks.markPending }));
vi.mock('@/env', () => ({ env: mocks.env }));
vi.mock('@nibleaf/bullmq', () => ({ createJob: mocks.createJob, QueueNames: { ANALYTICS: 'analytics' } }));
vi.mock('@nibleaf/clickhouse', async (original) => ({
  ...(await original<object>()),
  keys: () => ({ ANALYTICS_MODE: mocks.mode, ANALYTICS_HASH_SALT: mocks.salt }),
}));

import {
  aiConversationCaptureReady,
  aiConversationContentAllowed,
  buildAiFeedbackRow,
  buildAiTurnRow,
  type ChatTurnCapture,
  readerChatPolicy,
  readerQuestionStorage,
  recordAiChatFeedback,
  recordAiChatTurn,
} from './conversation-archive';

const capture: ChatTurnCapture = {
  tenantId: 'tenant',
  projectId: 'project',
  conversationId: '00000000-0000-4000-8000-000000000001',
  turnId: '00000000-0000-4000-8000-000000000002',
  turnIndex: 0,
  occurredAt: new Date('2026-11-01T00:00:00.000Z'),
  deploymentId: 'd',
  versionSlug: 'v',
  language: 'ar',
  visibility: 'private',
  consent: 'granted',
  consentRequired: true,
  captureSetting: true,
  status: 'answered',
  question: 'Email reader@example.com',
  answer: 'Bearer secret',
  citations: [],
  suggestions: [],
  promptVersion: 'v1',
};
beforeEach(() => {
  mocks.mode = 'clickhouse';
  mocks.salt = 'test-only-salt';
  mocks.env.AI_CONVERSATION_ENCRYPTION_KEY = Buffer.alloc(32, 5).toString('base64');
  vi.clearAllMocks();
});
describe('capture policy', () => {
  it('retains truncation without retaining denied text', () => {
    const turn = { ...capture, consent: 'denied' as const, truncated: true };
    expect(buildAiTurnRow(turn)).toMatchObject({ truncated: 1, question: '', answer: '', content_captured: 0 });
  });
  it.each(['denied', 'granted', 'not_required', 'unknown'] as const)('enforces consent %s', (consent) => {
    expect(aiConversationContentAllowed({ captureSetting: true, consent, consentRequired: true })).toBe(consent === 'granted');
    expect(aiConversationContentAllowed({ captureSetting: true, consent, consentRequired: false })).toBe(consent !== 'denied');
    expect(aiConversationContentAllowed({ captureSetting: false, consent, consentRequired: false })).toBe(false);
  });
  it('requires writes and a valid key for text', () => {
    mocks.mode = 'disabled';
    expect(aiConversationCaptureReady()).toBe(false);
    mocks.mode = 'clickhouse';
    mocks.env.AI_CONVERSATION_ENCRYPTION_KEY = '';
    expect(aiConversationCaptureReady()).toBe(false);
  });
  it('tells readers questions are stored only when the setting, the key and analytics writes all allow it', () => {
    expect(readerQuestionStorage(true)).toEqual({ storesQuestions: true, questionRetentionDays: 90 });
    expect(readerQuestionStorage(false)).toEqual({ storesQuestions: false, questionRetentionDays: null });
    mocks.env.AI_CONVERSATION_ENCRYPTION_KEY = '';
    expect(readerQuestionStorage(true)).toEqual({ storesQuestions: false, questionRetentionDays: null });
    mocks.env.AI_CONVERSATION_ENCRYPTION_KEY = Buffer.alloc(32, 5).toString('base64');
    mocks.mode = 'disabled';
    expect(readerQuestionStorage(true)).toEqual({ storesQuestions: false, questionRetentionDays: null });
  });
  // Each piece of configuration the archive cannot write without. When one is
  // missing, readers are never told questions are kept, and nothing is queued.
  it.each([
    [
      'the hash salt',
      () => {
        mocks.salt = undefined;
      },
    ],
    [
      'an empty hash salt',
      () => {
        mocks.salt = '';
      },
    ],
    [
      'analytics writes',
      () => {
        mocks.mode = 'disabled';
      },
    ],
    [
      'an encryption key',
      () => {
        mocks.env.AI_CONVERSATION_ENCRYPTION_KEY = '';
      },
    ],
    [
      'a valid encryption key',
      () => {
        mocks.env.AI_CONVERSATION_ENCRYPTION_KEY = 'not-a-key';
      },
    ],
  ])('without %s, says nothing is kept and keeps nothing', async (_missing, unset) => {
    await recordAiChatTurn(capture);
    expect(mocks.createJob).toHaveBeenCalledTimes(1);
    expect(readerQuestionStorage(true).storesQuestions).toBe(true);
    mocks.createJob.mockClear();
    mocks.markPending.mockClear();

    unset();
    expect(aiConversationCaptureReady()).toBe(false);
    expect(readerQuestionStorage(true)).toEqual({ storesQuestions: false, questionRetentionDays: null });
    expect(readerChatPolicy({}, true)).toMatchObject({ storesQuestions: false, questionRetentionDays: null });
    await recordAiChatTurn(capture);
    // Text the reader was not told about is never queued. Without the salt or
    // analytics writes no row is queued at all.
    if (!mocks.salt || mocks.mode === 'disabled') {
      expect(mocks.createJob).not.toHaveBeenCalled();
      await recordAiChatFeedback({ ...capture, rating: 'up', visibility: 'private' });
      expect(mocks.createJob).not.toHaveBeenCalled();
      expect(mocks.markPending).not.toHaveBeenCalled();
    } else {
      expect(buildAiTurnRow(capture)).toMatchObject({ content_captured: 0, question: '' });
    }
  });
  it('gives each disclosed policy its own revision', () => {
    const revisions = new Set([
      readerChatPolicy({}, true).revision,
      readerChatPolicy({}, false).revision,
      readerChatPolicy({ analytics: { cookieConsent: true } }, true).revision,
      readerChatPolicy({ analytics: { cookieConsent: true }, addons: { consentBanner: { enabled: false } } }, true).revision,
    ]);
    expect(revisions.size).toBe(4);
    expect(readerChatPolicy({}, true)).toEqual({ ...readerChatPolicy({}, true) });
    expect(readerChatPolicy({}, true).revision).toMatch(/^[0-9a-f]{16}$/u);
    mocks.env.AI_CONVERSATION_RETENTION_DAYS = 30;
    expect(readerChatPolicy({}, true)).toMatchObject({ questionRetentionDays: 30 });
    expect(revisions.has(readerChatPolicy({}, true).revision)).toBe(false);
    mocks.env.AI_CONVERSATION_RETENTION_DAYS = 90;
  });
  it('redacts row text and keeps unknown cost explicit', () => {
    const row = buildAiTurnRow(capture);
    expect(row.question).toBe('Email [REDACTED]');
    expect(row.answer).toBe('[REDACTED]');
    expect(row.question_key).toHaveLength(64);
    expect(row.cost_known).toBe(0);
    expect(row.expires_at).toBe('2027-01-30T00:00:00.000Z');
  });
  it('retains section anchors and redacts their display text for saved citations', () => {
    const citations = [{ id: 'S1', pageId: 'setup', title: 'Setup', path: 'setup', heading: 'Email a@example.com', anchor: 'email' }];
    const saved = JSON.parse(buildAiTurnRow({ ...capture, citations }).citations);
    expect(saved).toEqual([expect.objectContaining({ heading: 'Email [REDACTED]', anchor: 'email' })]);
    const denied = JSON.parse(buildAiTurnRow({ ...capture, citations, consent: 'denied' }).citations);
    expect(denied).toEqual([expect.objectContaining({ title: '', heading: '', anchor: 'email' })]);
  });
  it('retains only content-free data without consent', () => {
    const row = buildAiTurnRow({ ...capture, consent: 'denied' });
    expect(row).toMatchObject({
      question: '',
      answer: '',
      rewritten_query: '',
      question_key: '',
      content_captured: 0,
      status: 'answered',
      visibility: 'private',
    });
  });
  it('uses the network only with consent the site really gives', () => {
    const withSession = { ...capture, network: '203.0.113.7' };
    expect(buildAiTurnRow(withSession).session_hash).toMatch(/^v1[a-f0-9]{62}$/u);
    // A client claiming consent "is not required" on a site that asks for it saves no question, so no key.
    expect(buildAiTurnRow({ ...withSession, consent: 'not_required', consentRequired: true }).session_hash).toBeNull();
    expect(buildAiTurnRow({ ...withSession, consent: 'not_required', consentRequired: false }).session_hash).toBe(
      buildAiTurnRow(withSession).session_hash,
    );
    // Saved without consent: nothing about the visitor.
    expect(buildAiTurnRow({ ...withSession, consent: 'unknown', consentRequired: false }).session_hash).toBe(UNKNOWN_VISITOR);
    const salt = mocks.salt;
    mocks.salt = 'local-analytics-salt-change-in-production';
    expect(buildAiTurnRow(withSession).session_hash).toBe(UNKNOWN_VISITOR);
    mocks.salt = salt;
  });
  it('derives the visitor key from the network, the day and the question, not from ids the browser sends', () => {
    const key = (extra: Partial<ChatTurnCapture> = {}) => {
      const row = buildAiTurnRow({ ...capture, network: '203.0.113.7', ...extra });
      expect(JSON.stringify(row)).not.toContain('203.0.113');
      return row.session_hash;
    };
    expect(key({ conversationId: '00000000-0000-4000-8000-000000000009' })).toBe(key());
    expect(key({ network: '203.0.113.8' })).not.toBe(key());
    expect(key({ question: 'Another question' })).not.toBe(key());
    expect(key({ occurredAt: new Date('2026-11-02T00:00:00.000Z') })).not.toBe(key());
    expect(key({ network: undefined })).toBe(UNKNOWN_VISITOR);
    // Without the question there is nothing to count visitors for.
    expect(key({ captureSetting: false })).toBeNull();
  });
  it('stores estimated usage of a stopped turn, flagged unknown with its cost', () => {
    const reported = buildAiTurnRow({ ...capture, inputTokens: 2000, outputTokens: 300, costUsd: 0.001 });
    expect(reported).toMatchObject({ input_tokens: 2000, output_tokens: 300, tokens_known: 1, cost_known: 1 });
    const estimated = buildAiTurnRow({ ...capture, status: 'cancelled', inputTokens: 2100, outputTokens: 90, usageEstimated: true });
    expect(estimated).toMatchObject({ input_tokens: 2100, output_tokens: 90, tokens_known: 0, cost_known: 0 });
  });
  it("judges each model's usage on its own calls", () => {
    const utility = { utilityModel: 'openai/mini', utilityInputTokens: 300, utilityOutputTokens: 40 };
    // The suggestions call never reported: only the utility model's figures are estimates.
    const row = buildAiTurnRow({ ...capture, inputTokens: 2000, outputTokens: 300, costUsd: 0.001, ...utility, utilityUsageEstimated: true });
    expect(row).toMatchObject({ tokens_known: 1, cost_known: 1, utility_tokens_known: 0, utility_cost_known: 0 });
    // An answer stopped mid-stream leaves the utility model's reported rewrite known.
    const stopped = buildAiTurnRow({ ...capture, inputTokens: 2100, outputTokens: 90, usageEstimated: true, ...utility, utilityCostUsd: 0.000_02 });
    expect(stopped).toMatchObject({ tokens_known: 0, cost_known: 0, utility_tokens_known: 1, utility_cost_known: 1, utility_cost_micros: 20 });
    expect(buildAiTurnRow({ ...capture, inputTokens: 1, outputTokens: 1 })).toMatchObject({
      utility_model: '',
      utility_tokens_known: 0,
      utility_cost_known: 0,
    });
    // A turn that made no provider call is known to have cost nothing.
    expect(buildAiTurnRow({ ...capture, inputTokens: 0, outputTokens: 0, costUsd: 0 })).toMatchObject({
      tokens_known: 1,
      cost_known: 1,
      cost_micros: 0,
    });
  });
  it('withdraws feedback text and rating', () => {
    const row = buildAiFeedbackRow({ ...capture, rating: null, comment: 'private' });
    expect(row).toMatchObject({ rating: '', comment: '', reason: '' });
  });
  it('never rejects enqueue failures and skips disabled mode', async () => {
    mocks.createJob.mockRejectedValue(new Error('secret'));
    await expect(recordAiChatTurn(capture)).resolves.toBeUndefined();
    mocks.mode = 'disabled';
    mocks.createJob.mockClear();
    await recordAiChatTurn(capture);
    expect(mocks.createJob).not.toHaveBeenCalled();
  });
});

it('records declared bots apart from readers', () => {
  expect(buildAiTurnRow(capture).actor_type).toBe('human');
  expect(buildAiTurnRow({ ...capture, userAgent: 'Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)' }).actor_type).toBe('bot');
});

it('redacts links and long numbers in what readers type, keeping answer links to the docs', () => {
  const row = buildAiTurnRow({
    ...capture,
    question: 'My site https://acme.example/account?id=7 shows order 1234567 at www.acme.example',
    answer: 'See https://docs.acme.example/export?ref=chat for steps.',
  });
  expect(row.question).not.toContain('acme.example');
  expect(row.question).not.toContain('1234567');
  expect(row.answer).toContain('https://docs.acme.example/export');
  expect(row.answer).not.toContain('ref=chat');
});
