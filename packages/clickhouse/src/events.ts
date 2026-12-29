import { createHash, createHmac, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { type ActorClassification, classifyReferral, classifyUserAgent, normalizeSearchTerm } from './classifiers';
import type { AiAssistantSource, TrafficChannel } from './insights/types';

export const analyticsEventNames = [
  'web_vitals',
  'crawler_request',
  'page_view',
  'page_engaged',
  'navigation_clicked',
  'cta_clicked',
  'outbound_link_clicked',
  'code_copied',
  'publish_started',
  'publish_completed',
  'publish_failed',
  'publish_rolled_back',
  'template_started',
  'template_completed',
  'template_failed',
  'export_started',
  'export_completed',
  'export_failed',
  'export_cancelled',
  'import_started',
  'import_completed',
  'import_failed',
  'search_query_submitted',
  'search_results_returned',
  'search_zero_result',
  'search_result_clicked',
  'answer_started',
  'answer_completed',
  'answer_failed',
  'answer_cancelled',
  'citation_shown',
  'citation_clicked',
  'feedback_submitted',
  'chat_opened',
  'chat_question_asked',
  'chat_first_token',
  'chat_answer_completed',
  'chat_citation_clicked',
  'chat_follow_up_clicked',
  'chat_copy',
  'chat_stop',
  'chat_new_chat',
  'chat_feedback_given',
  'chat_feedback_changed',
  'chat_quota_reached',
  'chat_provider_error',
] as const;

export const analyticsEventNameSchema = z.enum(analyticsEventNames);
export type AnalyticsEventName = z.infer<typeof analyticsEventNameSchema>;

const path = z.string().trim().max(512);
/** Longest free-text dimension an event accepts; a longer value rejects the whole event. */
export const ANALYTICS_DIMENSION_MAX_LENGTH = 120;
const boundedDimension = z.string().trim().max(ANALYTICS_DIMENSION_MAX_LENGTH);
const lifecyclePayload = z
  .object({
    name: z.enum([
      'publish_started',
      'publish_completed',
      'publish_failed',
      'publish_rolled_back',
      'template_started',
      'template_completed',
      'template_failed',
      'export_started',
      'export_completed',
      'export_failed',
      'export_cancelled',
      'import_started',
      'import_completed',
      'import_failed',
    ]),
    operationId: boundedDimension.optional(),
    format: z.enum(['html', 'markdown', 'pdf', 'zip']).optional(),
    sourceType: z.enum(['api', 'ghost', 'github', 'gitbook', 'mintlify', 'template', 'ui', 'unknown']).optional(),
    outcomeReason: boundedDimension.optional(),
    itemCount: z.number().int().min(0).max(10_000_000).optional(),
    durationMs: z.number().int().min(0).max(86_400_000).optional(),
  })
  .strict();

const readerPayload = z
  .object({
    name: z.enum(['page_view', 'page_engaged', 'navigation_clicked', 'cta_clicked', 'outbound_link_clicked', 'code_copied']),
    path: path.optional(),
    targetPath: path.optional(),
    placement: boundedDimension.optional(),
    referrer: z.string().trim().max(512).optional(),
    language: z.string().trim().max(35).optional(),
    engagementMs: z.number().int().min(0).max(86_400_000).optional(),
    scrollDepth: z.number().int().min(0).max(100).optional(),
    utmSource: boundedDimension.optional(),
    utmMedium: boundedDimension.optional(),
    utmCampaign: boundedDimension.optional(),
    utmContent: boundedDimension.optional(),
    utmTerm: boundedDimension.optional(),
  })
  .strict();

const searchPayload = z
  .object({
    name: z.enum(['search_query_submitted', 'search_results_returned', 'search_zero_result', 'search_result_clicked']),
    searchId: z.uuid().optional(),
    query: z.string().trim().max(200).optional(),
    path: path.optional(),
    language: z.string().trim().max(35).optional(),
    resultCount: z.number().int().min(0).max(10_000).optional(),
    resultPosition: z.number().int().min(1).max(1000).optional(),
    resultId: boundedDimension.optional(),
    latencyMs: z.number().int().min(0).max(3_600_000).optional(),
    cacheStatus: z.enum(['bypass', 'hit', 'miss', 'stale', 'unknown']).optional(),
    noAnswerReason: z.enum(['empty_corpus', 'filtered', 'low_confidence', 'no_match', 'policy', 'provider_error', 'unknown']).optional(),
  })
  .strict();

const aiPayload = z
  .object({
    name: z.enum(['answer_started', 'answer_completed', 'answer_failed', 'answer_cancelled', 'citation_shown', 'citation_clicked']),
    provider: boundedDimension.optional(),
    connectionSource: z.enum(['workspace', 'instance']).optional(),
    model: boundedDimension.optional(),
    latencyMs: z.number().int().min(0).max(3_600_000).optional(),
    promptTokens: z.number().int().min(0).max(100_000_000).optional(),
    completionTokens: z.number().int().min(0).max(100_000_000).optional(),
    costMicros: z.number().int().min(0).max(10_000_000_000).optional(),
    cacheStatus: z.enum(['bypass', 'hit', 'miss', 'stale', 'unknown']).optional(),
    noAnswerReason: z.enum(['cancelled', 'empty_corpus', 'low_confidence', 'policy', 'provider_error', 'quota', 'unknown']).optional(),
    citationId: boundedDimension.optional(),
    citationPosition: z.number().int().min(1).max(1000).optional(),
  })
  .strict();

/** Reader AI chat (#279). Server-built and content-free: ids, enums, counts and
 * timings only. Columns are shared with the other events:
 * - placement: where the chat was opened, or `page_context` for a question asked from a page;
 * - outcomeReason: answer outcome, follow-up flag, limit kind or failing phase;
 * - noAnswerReason: why an answer was refused or withheld;
 * - durationMs: time to the first answer text; resultPosition: suggestion position. */
const aiChatPayload = z
  .object({
    name: z.enum([
      'chat_opened',
      'chat_question_asked',
      'chat_first_token',
      'chat_answer_completed',
      'chat_citation_clicked',
      'chat_follow_up_clicked',
      'chat_copy',
      'chat_stop',
      'chat_new_chat',
      'chat_feedback_given',
      'chat_feedback_changed',
      'chat_quota_reached',
      'chat_provider_error',
    ]),
    conversationId: z.uuid(),
    turnId: z.uuid().optional(),
    language: z.string().trim().max(35).optional(),
    placement: z.enum(['launcher', 'page_button', 'search_handoff', 'deep_link', 'page_context']).optional(),
    outcomeReason: boundedDimension.optional(),
    noAnswerReason: boundedDimension.optional(),
    provider: boundedDimension.optional(),
    model: boundedDimension.optional(),
    latencyMs: z.number().int().min(0).max(3_600_000).optional(),
    durationMs: z.number().int().min(0).max(3_600_000).optional(),
    promptTokens: z.number().int().min(0).max(100_000_000).optional(),
    completionTokens: z.number().int().min(0).max(100_000_000).optional(),
    costMicros: z.number().int().min(0).max(10_000_000_000).optional(),
    cacheStatus: z.enum(['hit', 'miss']).optional(),
    citationId: z.string().trim().max(16).optional(),
    citationPosition: z.number().int().min(1).max(1000).optional(),
    resultPosition: z.number().int().min(1).max(1000).optional(),
    feedback: z.enum(['helpful', 'not_helpful']).optional(),
    previousFeedback: z.enum(['helpful', 'not_helpful']).optional(),
    target: z.literal('answer').optional(),
  })
  .strict();

const feedbackPayload = z
  .object({
    name: z.literal('feedback_submitted'),
    path: path.optional(),
    feedback: z.enum(['helpful', 'not_helpful']),
    target: z.enum(['answer', 'page', 'search']),
  })
  .strict();

const webVitalsPayload = z
  .object({
    name: z.literal('web_vitals'),
    path: path.optional(),
    language: z.string().max(35).optional(),
    lcpMs: z.number().int().min(0).max(3_600_000).optional(),
    inpMs: z.number().int().min(0).max(3_600_000).optional(),
    clsMilli: z.number().int().min(0).max(1_000_000).optional(),
    fcpMs: z.number().int().min(0).max(3_600_000).optional(),
    ttfbMs: z.number().int().min(0).max(3_600_000).optional(),
  })
  .strict();
const crawlerPayload = z
  .object({
    name: z.literal('crawler_request'),
    contentType: z.string().max(120).optional(),
    durationMs: z.number().int().min(0).max(3_600_000).optional(),
    path,
    statusCode: z.number().int().min(100).max(599),
    resource: z.enum(['page', 'markdown', 'llms_txt', 'llms_full_txt', 'sitemap', 'robots', 'openapi', 'rss', 'other']),
  })
  .strict();

export const analyticsPayloadSchema = z.discriminatedUnion('name', [
  readerPayload,
  lifecyclePayload,
  searchPayload,
  aiPayload,
  aiChatPayload,
  feedbackPayload,
  webVitalsPayload,
  crawlerPayload,
]);
export type AnalyticsPayload = z.infer<typeof analyticsPayloadSchema>;

export const consentStateSchema = z.enum(['denied', 'granted', 'not_required', 'unknown']);
export type ConsentState = z.infer<typeof consentStateSchema>;

const analyticsEventBase = {
  eventId: z.uuid().optional(),
  occurredAt: z.iso.datetime({ offset: true }).optional(),
  consentState: consentStateSchema.default('unknown'),
  sessionId: z.string().trim().min(1).max(128).optional(),
  /** Accepted from older clients and ignored. */
  anonymousUserId: z.string().trim().min(1).max(128).optional(),
};

export const analyticsEventInputSchema = z
  .object({
    ...analyticsEventBase,
    payload: analyticsPayloadSchema,
  })
  .strict();
export type AnalyticsEventInput = z.infer<typeof analyticsEventInputSchema>;

const publicSearchPayload = searchPayload.refine((payload) => payload.name === 'search_result_clicked', {
  message: 'Only result clicks may be submitted by a public client',
});

export const publicAnalyticsEventSchema = z
  .object({
    ...analyticsEventBase,
    payload: z.union([readerPayload, publicSearchPayload, feedbackPayload, webVitalsPayload]),
  })
  .strict();
export type PublicAnalyticsEvent = z.infer<typeof publicAnalyticsEventSchema>;

export interface AnalyticsPrivacyPolicy {
  allowCampaignDimensions: boolean;
  allowRawPublicSearchQueries: boolean;
  visibility: 'private' | 'public';
}

export interface ServerEventContext {
  tenantId: string;
  projectId: string;
  siteId: string;
  deploymentId?: string;
  source: 'api' | 'backfill' | 'dashboard' | 'public_site' | 'system' | 'worker';
  receivedAt?: Date;
  userAgent?: string;
  siteHost?: string;
  /** Where the request came from, as the server saw it. Never stored: see `visitorKey`. */
  network?: string;
  country?: string;
  device?: string;
  privacy: AnalyticsPrivacyPolicy;
  hashSalt: string;
}

export interface AnalyticsEventEnvelope extends ActorClassification {
  channel: TrafficChannel;
  aiSource: AiAssistantSource | '';
  eventId: string;
  schemaVersion: 1;
  occurredAt: string;
  receivedAt: string;
  tenantId: string;
  projectId: string;
  siteId: string;
  deploymentId: string | null;
  sessionHash: string | null;
  /** Set on submitted searches only: a `visitorKey` or `UNKNOWN_VISITOR`, never an id the browser sent. */
  anonymousUserHash: string | null;
  source: ServerEventContext['source'];
  consentState: ConsentState;
  visibility: AnalyticsPrivacyPolicy['visibility'];
  country: string | null;
  device: string | null;
  payload: AnalyticsPayload;
  queryHash: string | null;
  queryLength: number | null;
  queryTokenCount: number | null;
  sensitiveQueryText: string | null;
}

const sha256 = (salt: string, scope: string, value: string): string => createHmac('sha256', salt).update(`${scope}:${value}`).digest('hex');

/** Stands in for a real salt where analytics is off and none is set. */
export const DISABLED_HASH_SALT = 'disabled-relational-mode';
/** Values anyone can read in the source. The second is the default in
 * docker-compose.yml and .env.example. */
const PUBLIC_HASH_SALTS = new Set([DISABLED_HASH_SALT, 'local-analytics-salt-change-in-production']);
/** Whether only this server knows the salt. A network hashed with a public one
 * could be found by trying every address. Spaces and quotes that an env file
 * left around the value don't make it secret. Only this check ignores them:
 * every hash uses the salt exactly as configured. */
export const isSecretHashSalt = (salt: string | undefined): salt is string => {
  const value = (salt ?? '')
    .trim()
    .replace(/^(["'])(.*)\1$/su, '$2')
    .trim();
  return value !== '' && !PUBLIC_HASH_SALTS.has(value);
};

/** Marks a `visitorKey` apart from the hashes stored before it: those are plain
 * lowercase hex, so none of them can start with a "v". */
const VISITOR_KEY_PREFIX = 'v1';
/** Stored instead of a key when the visitor can't be told apart. A constant: it
 * says nothing about them, and keeps the row from counting by a browser's id. */
export const UNKNOWN_VISITOR = 'v0'.padEnd(64, '0');

/** Tells apart the visitors who searched one term or asked one question on one
 * day, without trusting an id their browser sends. The server's salt, the UTC
 * day and `subject` (the term's or question's hash) all go in, so the keys of
 * two days, two subjects or two websites can't be matched to each other.
 * Without a network or a secret salt it is `UNKNOWN_VISITOR`. */
export const visitorKey = (salt: string, visitor: { tenantId: string; projectId: string; network?: string; subject: string; at: Date }): string => {
  if (!visitor.network || !isSecretHashSalt(salt)) return UNKNOWN_VISITOR;
  const daySalt = createHmac('sha256', salt)
    .update(`visitor-day:${visitor.at.toISOString().slice(0, 10)}`)
    .digest();
  const hash = createHmac('sha256', daySalt)
    .update(JSON.stringify([visitor.tenantId, visitor.projectId, visitor.subject, visitor.network]))
    .digest('hex');
  return `${VISITOR_KEY_PREFIX}${hash.slice(VISITOR_KEY_PREFIX.length)}`;
};

/** SQL that counts distinct visitors, over the rows matching `condition`. Rows
 * with a `visitorKey` count by that key, and rows stored before those keys
 * existed by `browserId`, the id the browser sent. Unknown visitors may be the
 * same people as any of these, so they count as one, and only when there is
 * nobody else. */
export const distinctVisitors = (key: string, browserId: string, condition = '1'): string => {
  const value = `ifNull(${key}, '')`;
  const known = `uniqExactIf(${key}, ${condition} AND startsWith(${value}, '${VISITOR_KEY_PREFIX}'))`;
  const unknown = `(countIf(${condition} AND ${value} = '${UNKNOWN_VISITOR}') > 0)`;
  const old = `uniqExactIf(${browserId}, ${condition} AND NOT startsWith(${value}, 'v'))`;
  return `greatest(${known} + ${old}, ${unknown})`;
};

/** How far ahead of the server a browser's clock may date an event. */
export const MAX_EVENT_LEAD_MS = 5 * 60 * 1000;
const MAX_EVENT_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** The browser's date for an event, or the server's when that is too far off. */
export const boundedEventDate = (occurredAt: Date, receivedAt: Date): Date => {
  const leadMs = occurredAt.getTime() - receivedAt.getTime();
  return leadMs > MAX_EVENT_LEAD_MS || leadMs < -MAX_EVENT_AGE_MS ? receivedAt : occurredAt;
};

/** Stable UUID-shaped id for retryable server/worker lifecycle events. */
export const deterministicAnalyticsEventId = (scope: string): string => {
  const hex = createHash('sha256').update(scope).digest('hex').slice(0, 32).split('');
  hex[12] = '4';
  hex[16] = ['8', '9', 'a', 'b'][Number.parseInt(hex[16] ?? '0', 16) % 4] ?? '8';
  return `${hex.slice(0, 8).join('')}-${hex.slice(8, 12).join('')}-${hex.slice(12, 16).join('')}-${hex.slice(16, 20).join('')}-${hex.slice(20).join('')}`;
};

/** Preserve ids produced by current dual writes; deterministically upgrade
 * pre-envelope relational ids so staged backfills cannot double count. */
export const analyticsBackfillEventId = (relationalId: string): string =>
  z.uuid().safeParse(relationalId).success ? relationalId : deterministicAnalyticsEventId(`postgres-analytics-event:${relationalId}`);

const cleanReferrer = (value: string | undefined): string | undefined => {
  if (!value) return undefined;
  try {
    return new URL(value).hostname.toLowerCase().slice(0, 253);
  } catch {
    return undefined;
  }
};

const cleanPayload = (payload: AnalyticsPayload, consent: ConsentState, policy: AnalyticsPrivacyPolicy): AnalyticsPayload => {
  if ('referrer' in payload) payload.referrer = cleanReferrer(payload.referrer);
  if ('utmSource' in payload && (consent !== 'granted' || !policy.allowCampaignDimensions)) {
    delete payload.utmSource;
    delete payload.utmMedium;
    delete payload.utmCampaign;
    delete payload.utmContent;
    delete payload.utmTerm;
  }
  return payload;
};

export const buildAnalyticsEvent = (input: AnalyticsEventInput, context: ServerEventContext): AnalyticsEventEnvelope => {
  const parsed = analyticsEventInputSchema.parse(input);
  const receivedAt = context.receivedAt ?? new Date();
  const occurredAt = boundedEventDate(parsed.occurredAt ? new Date(parsed.occurredAt) : receivedAt, receivedAt);
  const referral = classifyReferral(
    'referrer' in parsed.payload ? parsed.payload.referrer : undefined,
    'utmSource' in parsed.payload ? parsed.payload.utmSource : undefined,
    context.siteHost,
  );
  const actor = classifyUserAgent(context.userAgent);
  const identityAllowed = parsed.consentState === 'granted' || parsed.consentState === 'not_required';
  const hashScope = JSON.stringify([context.tenantId, context.projectId]);
  const payload = cleanPayload(structuredClone(parsed.payload), parsed.consentState, context.privacy);
  const rawQuery = 'query' in payload && payload.query ? normalizeSearchTerm(payload.query) : undefined;
  if ('query' in payload) delete payload.query;
  const queryHash = rawQuery ? sha256(context.hashSalt, `query:${hashScope}`, rawQuery) : null;
  const countsVisitor = identityAllowed && payload.name === 'search_query_submitted';
  const mayStoreQuery =
    Boolean(rawQuery) &&
    context.privacy.visibility === 'public' &&
    context.privacy.allowRawPublicSearchQueries &&
    ['granted', 'not_required'].includes(parsed.consentState);
  return {
    ...actor,
    ...referral,
    eventId: parsed.eventId ?? randomUUID(),
    schemaVersion: 1,
    occurredAt: occurredAt.toISOString(),
    receivedAt: receivedAt.toISOString(),
    tenantId: context.tenantId,
    projectId: context.projectId,
    siteId: context.siteId,
    deploymentId: context.deploymentId ?? null,
    sessionHash: identityAllowed && parsed.sessionId ? sha256(context.hashSalt, `session:${hashScope}`, parsed.sessionId) : null,
    anonymousUserHash:
      countsVisitor && queryHash
        ? visitorKey(context.hashSalt, {
            tenantId: context.tenantId,
            projectId: context.projectId,
            network: context.network,
            subject: queryHash,
            at: receivedAt,
          })
        : null,
    source: context.source,
    consentState: parsed.consentState,
    visibility: context.privacy.visibility,
    country: context.country?.toUpperCase().slice(0, 2) ?? null,
    device: context.device?.toLowerCase().slice(0, 32) ?? null,
    payload,
    queryHash,
    queryLength: rawQuery?.length ?? null,
    queryTokenCount: rawQuery ? rawQuery.split(/\s+/u).filter(Boolean).length : null,
    sensitiveQueryText: mayStoreQuery ? (rawQuery?.slice(0, 200) ?? null) : null,
  };
};
