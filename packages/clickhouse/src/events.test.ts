import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { analyticsBackfillEventId, buildAnalyticsEvent, deterministicAnalyticsEventId, publicAnalyticsEventSchema, UNKNOWN_VISITOR } from './events';

const context = {
  tenantId: 'tenant-server-derived',
  projectId: 'project-server-derived',
  siteId: 'site-server-derived',
  source: 'public_site' as const,
  receivedAt: new Date('2026-01-01T00:00:00.000Z'),
  hashSalt: 'test-only-independent-salt',
};

describe('analytics event privacy contract', () => {
  it('retains the drafting connection source and rejects credential fields', () => {
    const input = {
      consentState: 'unknown' as const,
      payload: { name: 'answer_completed' as const, provider: 'openai', connectionSource: 'workspace' as const },
    };
    const eventContext = {
      ...context,
      source: 'dashboard' as const,
      privacy: { visibility: 'private' as const, allowCampaignDimensions: false, allowRawPublicSearchQueries: false },
    };
    expect(buildAnalyticsEvent(input, eventContext).payload).toEqual(input.payload);
    const invalid = { ...input, payload: { ...input.payload, apiKey: 'secret' } };
    expect(() => buildAnalyticsEvent(invalid, eventContext)).toThrow();
  });
  it('drops denied/unknown identities and scopes allowed hashes to tenant and project', () => {
    const privacy = { visibility: 'public' as const, allowCampaignDimensions: false, allowRawPublicSearchQueries: true };
    const body = {
      consentState: 'granted' as const,
      sessionId: 'shared-id',
      payload: { name: 'search_query_submitted' as const, query: 'api key' },
    };
    const from = { ...context, network: '203.0.113.7', privacy };
    const first = buildAnalyticsEvent(body, from);
    const otherProject = buildAnalyticsEvent(body, { ...from, projectId: 'different-project' });
    const otherTenant = buildAnalyticsEvent(body, { ...from, tenantId: 'different-tenant' });
    for (const other of [otherProject, otherTenant]) {
      expect(other.sessionHash).not.toBe(first.sessionHash);
      expect(other.anonymousUserHash).not.toBe(first.anonymousUserHash);
      expect(other.queryHash).not.toBe(first.queryHash);
    }
    for (const consentState of ['denied', 'unknown'] as const) {
      expect(buildAnalyticsEvent({ ...body, consentState }, from)).toMatchObject({
        sessionHash: null,
        anonymousUserHash: null,
        sensitiveQueryText: null,
      });
    }
  });
  describe('visitor key of a search', () => {
    const privacy = { visibility: 'public' as const, allowCampaignDimensions: false, allowRawPublicSearchQueries: true };
    const key = (body: { sessionId?: string; anonymousUserId?: string; query?: string } = {}, extra: object = {}) => {
      const { query = 'api key', ...ids } = body;
      const event = buildAnalyticsEvent(
        { consentState: 'granted', ...ids, payload: { name: 'search_query_submitted', query } },
        { ...context, privacy, network: '203.0.113.7', ...extra },
      );
      expect(JSON.stringify(event)).not.toContain('203.0.113');
      return event.anonymousUserHash;
    };
    it('is the same whatever ids the browser sends, and differs by network', () => {
      expect(key()).toMatch(/^v1[a-f0-9]{62}$/u);
      expect(key({ sessionId: 'one', anonymousUserId: 'one' })).toBe(key({ sessionId: 'two', anonymousUserId: 'two' }));
      expect(key({}, { network: '203.0.113.8' })).not.toBe(key());
    });
    it("links neither one visitor's different searches nor different days", () => {
      expect(key({ query: 'webhooks' })).not.toBe(key());
      expect(key({}, { receivedAt: new Date('2026-01-02T00:00:00.000Z') })).not.toBe(key());
      expect(key({}, { receivedAt: new Date('2026-01-01T23:59:59.000Z') })).toBe(key());
    });
    it('is the unknown visitor when the network is unknown, whatever ids the browser sends', () => {
      expect(UNKNOWN_VISITOR).toHaveLength(64);
      expect(key({ sessionId: 'one', anonymousUserId: 'one' }, { network: undefined })).toBe(UNKNOWN_VISITOR);
      expect(key({ sessionId: 'two', anonymousUserId: 'two' }, { network: undefined })).toBe(UNKNOWN_VISITOR);
    });
    it('is never made from the network with a salt anyone can read in the source', () => {
      const sample = 'local-analytics-salt-change-in-production';
      for (const hashSalt of ['disabled-relational-mode', sample, `${sample} `, `\t${sample}\n`, `"${sample}"`, `'${sample}'`, ` "${sample} " `])
        expect(key({}, { hashSalt }), JSON.stringify(hashSalt)).toBe(UNKNOWN_VISITOR);
    });
    it('is never made with a blank salt', () => {
      for (const hashSalt of ['', '  ', '\n', '""', "' '"]) expect(key({}, { hashSalt }), JSON.stringify(hashSalt)).toBe(UNKNOWN_VISITOR);
    });
    it('leaves every other hash made with the salt exactly as configured', () => {
      const hashes = (hashSalt: string) => {
        const { sessionHash, queryHash } = buildAnalyticsEvent(
          { consentState: 'granted', sessionId: 'one', payload: { name: 'search_query_submitted', query: 'api key' } },
          { ...context, privacy, hashSalt },
        );
        return [sessionHash, queryHash];
      };
      const hmac = (salt: string, text: string) => createHmac('sha256', salt).update(text).digest('hex');
      const scope = JSON.stringify([context.tenantId, context.projectId]);
      for (const salt of [' "quoted secret" ', 'local-analytics-salt-change-in-production '])
        expect(hashes(salt)).toEqual([hmac(salt, `session:${scope}:one`), hmac(salt, `query:${scope}:api key`)]);
    });
    it('is missing on every other event', () => {
      const view = buildAnalyticsEvent(
        { consentState: 'granted', payload: { name: 'page_view', path: 'start' } },
        { ...context, privacy, ...{ network: '203.0.113.7' } },
      );
      expect(view.anonymousUserHash).toBeNull();
    });
  });

  it.each([
    ['a week ago', '2025-12-25T00:00:01.000Z', '2025-12-25T00:00:01.000Z'],
    ['longer ago', '2025-12-24T00:00:00.000Z', '2026-01-01T00:00:00.000Z'],
    ['five minutes ahead', '2026-01-01T00:05:00.000Z', '2026-01-01T00:05:00.000Z'],
    ['further ahead', '2026-01-01T00:05:00.001Z', '2026-01-01T00:00:00.000Z'],
    ['six days ahead', '2026-01-07T00:00:00.000Z', '2026-01-01T00:00:00.000Z'],
  ])('dates an event sent as %s', (_label, occurredAt, stored) => {
    const event = buildAnalyticsEvent(
      { occurredAt, consentState: 'granted', payload: { name: 'feedback_submitted', feedback: 'not_helpful', target: 'page', path: 'start' } },
      { ...context, privacy: { visibility: 'public', allowCampaignDimensions: false, allowRawPublicSearchQueries: false } },
    );
    expect(event.occurredAt).toBe(stored);
  });

  it('rejects client-supplied tenant identity', () => {
    expect(() =>
      publicAnalyticsEventSchema.parse({
        tenantId: 'spoofed',
        consentState: 'granted',
        payload: { name: 'page_view', path: 'start' },
      }),
    ).toThrow();
  });

  it('rejects server lifecycle and AI facts from public clients', () => {
    expect(() => publicAnalyticsEventSchema.parse({ payload: { name: 'answer_completed', costMicros: 1 } })).toThrow();
    expect(() => publicAnalyticsEventSchema.parse({ payload: { name: 'publish_completed' } })).toThrow();
  });

  it('never stores raw private search text even with consent and opt-in', () => {
    const event = buildAnalyticsEvent(
      { consentState: 'granted', sessionId: 'raw-session', payload: { name: 'search_query_submitted', query: 'private acquisition plan' } },
      {
        ...context,
        privacy: { visibility: 'private', allowCampaignDimensions: true, allowRawPublicSearchQueries: true },
      },
    );
    expect(event.tenantId).toBe('tenant-server-derived');
    expect(event.sensitiveQueryText).toBeNull();
    expect(event.queryHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(event.queryLength).toBe(24);
    expect(event.queryTokenCount).toBe(3);
    expect(event.sessionHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(JSON.stringify(event.payload)).not.toContain('private acquisition plan');
    expect(JSON.stringify(event)).not.toContain('raw-session');
  });

  it('stores an opted-in public term only after granted consent', () => {
    const event = buildAnalyticsEvent(
      { consentState: 'granted', payload: { name: 'search_query_submitted', query: 'configure webhooks' } },
      {
        ...context,
        privacy: { visibility: 'public', allowCampaignDimensions: false, allowRawPublicSearchQueries: true },
      },
    );
    expect(event.sensitiveQueryText).toBe('configure webhooks');
  });

  it('bounds attribution to a referrer hostname and removes unconsented UTM values', () => {
    const event = buildAnalyticsEvent(
      {
        consentState: 'denied',
        payload: {
          name: 'page_view',
          path: 'guide',
          referrer: 'https://example.com/private/path?email=reader@example.com',
          utmSource: 'newsletter',
        },
      },
      {
        ...context,
        privacy: { visibility: 'public', allowCampaignDimensions: true, allowRawPublicSearchQueries: false },
      },
    );
    expect(event.payload).toMatchObject({ referrer: 'example.com' });
    expect(event.payload).not.toHaveProperty('utmSource');
  });

  it('derives stable UUID ids for retryable lifecycle events', () => {
    expect(deterministicAnalyticsEventId('publish:123')).toBe(deterministicAnalyticsEventId('publish:123'));
    expect(deterministicAnalyticsEventId('publish:123')).toMatch(/^[0-9a-f-]{36}$/u);
  });

  it('preserves dual-write UUIDs and upgrades legacy relational ids deterministically', () => {
    const uuid = '00000000-0000-4000-8000-000000000123';
    expect(analyticsBackfillEventId(uuid)).toBe(uuid);
    expect(analyticsBackfillEventId('cmlegacyrow')).toBe(analyticsBackfillEventId('cmlegacyrow'));
    expect(analyticsBackfillEventId('cmlegacyrow')).toMatch(/^[0-9a-f-]{36}$/u);
  });
});
