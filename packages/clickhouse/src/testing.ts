import { type AnalyticsEventEnvelope, UNKNOWN_VISITOR } from './events';

const known = (digit: string) => `v1${digit.repeat(62)}`;
/** Rows about one term or question, and how many visitors they count as. "old1"
 * and "old2" are ids sent by browsers, saved before the server made keys. */
export const VISITOR_COUNT_CASES: [label: string, count: number, rows: string[]][] = [
  ['one unknown', 1, [UNKNOWN_VISITOR]],
  ['many unknown', 1, [UNKNOWN_VISITOR, UNKNOWN_VISITOR, UNKNOWN_VISITOR]],
  ['one known and one unknown', 1, [known('1'), UNKNOWN_VISITOR]],
  ['two known', 2, [known('1'), known('2')]],
  ['one old and one unknown', 1, ['old1', UNKNOWN_VISITOR]],
  ['one old and one known', 2, ['old1', known('1')]],
  ['two old and one unknown', 2, ['old1', 'old2', UNKNOWN_VISITOR]],
  ['two old and one known', 3, ['old1', 'old2', known('1')]],
];

export const fixedAnalyticsEvent = (overrides: Partial<AnalyticsEventEnvelope> = {}): AnalyticsEventEnvelope => ({
  actorType: 'human',
  botName: '',
  botOperator: '',
  botCategory: '',
  verification: 'claimed',
  channel: 'direct',
  aiSource: '',
  eventId: '00000000-0000-4000-8000-000000000001',
  schemaVersion: 1,
  occurredAt: '2026-01-01T00:00:00.000Z',
  receivedAt: '2026-01-01T00:00:00.100Z',
  tenantId: 'tenant-1',
  projectId: 'project-1',
  siteId: 'project-1',
  deploymentId: null,
  sessionHash: null,
  anonymousUserHash: null,
  source: 'public_site',
  consentState: 'not_required',
  visibility: 'public',
  country: null,
  device: 'desktop',
  payload: { name: 'page_view', path: 'docs/start', language: 'en' },
  queryHash: null,
  queryLength: null,
  queryTokenCount: null,
  sensitiveQueryText: null,
  ...overrides,
});
