import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/server';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HonoEnv } from '@/lib/hono/context';
import { MAX_MCP_MARKDOWN_BYTES } from './markdown';
import { handleMcpRequest, MAX_MCP_REQUEST_BODY_BYTES } from './transport';

const mocks = vi.hoisted(() => ({ audit: vi.fn(), authenticate: vi.fn(), finalizeRateLimitAudit: vi.fn(), rateLimit: vi.fn() }));

vi.mock('@/env', () => ({
  env: {
    API_URL: 'https://api.nibleaf.test',
    APP_URL: 'https://app.nibleaf.test',
    MCP_ALLOWED_HOSTS: ['mcp.nibleaf.test', '[::1]'],
    MCP_RATE_LIMIT_PER_MIN: 120,
  },
}));
vi.mock('./auth', () => ({
  authenticateMcpRequest: mocks.authenticate,
  mcpAuthInfo: () => ({ token: '[redacted]', clientId: 'key-1', scopes: ['mcp:connect'], expiresAt: 2_000_000_000 }),
}));
vi.mock('./rate-limit', () => ({
  checkMcpRateLimit: mocks.rateLimit,
  finalizeMcpRateLimitRejectionAudit: mocks.finalizeRateLimitAudit,
}));
vi.mock('./audit', () => ({ recordMcpAudit: mocks.audit }));

const principal = {
  credential: { kind: 'api_key', id: 'key-1', name: 'test', scopes: ['mcp:connect'] as const, expiresAt: new Date('2030-01-01T00:00:00.000Z') },
  project: { id: 'project-1', name: 'Docs', organizationId: 'org-1' },
  actor: null,
};

const initializeBody = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } },
});

/** An `initialize` request padded to exactly `bytes`, so the size is the only variable. */
const paddedInitializeBody = (bytes: number) => {
  const body = (padding: string) =>
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' }, _meta: { padding } },
    });
  return body('x'.repeat(bytes - body('').length));
};

const request = (headers: Record<string, string>, body = initializeBody) => {
  const app = new Hono<HonoEnv>().post('/mcp', async (ctx) => {
    ctx.set('requestId', 'request-1');
    return handleMcpRequest(ctx);
  });
  return app.request('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body,
  });
};

const malformedHeaderCases: Record<string, string>[] = [
  { host: 'api.nibleaf.test@evil.test' },
  { host: 'api.nibleaf.test/path' },
  { host: 'api.nibleaf.test?next=evil.test' },
  { host: 'api.nibleaf.test', origin: 'https://api.nibleaf.test/path' },
  { host: 'api.nibleaf.test', origin: 'https://user@api.nibleaf.test' },
  { host: 'api.nibleaf.test', 'x-forwarded-host': 'api.nibleaf.test/path' },
  { host: 'api.nibleaf.test', 'x-forwarded-host': 'api.nibleaf.test@evil.test' },
  { host: 'api.nibleaf.test:0' },
  { host: 'api.nibleaf.test:65536' },
  { host: '::1' },
  { host: '[::1]evil.test' },
  { host: 'api.nibleaf.test', 'x-forwarded-proto': 'https, http' },
];

const safeAuthorityCases: Record<string, string>[] = [
  { host: 'api.nibleaf.test:80' },
  { host: 'api.nibleaf.test:443' },
  { host: '[::1]:80' },
  { host: '[::1]:443' },
  { host: 'api.nibleaf.test', 'x-forwarded-host': '[::1]:443', 'x-forwarded-proto': 'https' },
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.authenticate.mockResolvedValue(principal);
  mocks.audit.mockResolvedValue({ id: 'audit-1' });
  mocks.rateLimit.mockReturnValue({
    allowed: true,
    auditPending: false,
    limit: 120,
    remaining: 119,
    resetAt: Date.now() + 60_000,
    shouldAuditRejection: false,
  });
});

describe('MCP HTTP transport boundary', () => {
  it('serves the official protocol handler with transport rate headers', async () => {
    const response = await request({ host: 'api.nibleaf.test', authorization: `Bearer plm_live_${'a'.repeat(32)}` });
    expect(response.status).toBe(200);
    expect(response.headers.get('x-ratelimit-limit')).toBe('120');
    expect(await response.text()).toContain('nibleaf');
  });

  it('audits a write call that the key is not allowed to make, then answers it as an unknown tool', async () => {
    mocks.authenticate.mockResolvedValue({
      ...principal,
      credential: { ...principal.credential, scopes: ['mcp:connect', 'pages:read'] },
      actor: { userId: 'user-1', role: 'member' },
    });
    const headers = { host: 'api.nibleaf.test', authorization: `Bearer plm_live_${'a'.repeat(32)}` };
    const call = JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'update_page', arguments: { pageId: 'page-7', expectedRevision: 'x', title: 'Hi', clientRequestId: 'retry-abc-123' } },
    });
    const response = await request(headers, call);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        operation: 'update_page',
        capability: 'pages:write',
        outcome: 'failed',
        errorCode: 'mcp:scope_required',
        target: { type: 'page', id: 'page-7' },
        clientRequestId: 'retry-abc-123',
      }),
    );
    // Nothing about the arguments' content is recorded.
    expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain('Hi');
    // The protocol handler still answers the call itself: the tool does not exist for this key.
    expect(response.status).toBe(200);
    // Streamable HTTP may frame the reply as SSE; read its data line either way.
    const raw = await response.text();
    const json = raw.trimStart().startsWith('{')
      ? raw
      : (raw
          .split(/\r?\n/u)
          .find((line) => line.startsWith('data:'))
          ?.slice(5) ?? '{}');
    const answer = JSON.parse(json) as {
      id?: number;
      result?: { isError?: boolean; content?: Array<{ text?: string }> };
      error?: { message?: string };
    };
    expect(answer.id).toBe(2);
    const text = answer.error?.message ?? answer.result?.content?.map((item) => item.text).join(' ') ?? '';
    expect(answer.error !== undefined || answer.result?.isError === true).toBe(true);
    expect(text).toMatch(/update_page/);
    expect(text).toMatch(/not found|unknown/i);
  });

  it('refuses an oversized batch before auditing any of it', async () => {
    mocks.authenticate.mockResolvedValue({
      ...principal,
      credential: { ...principal.credential, scopes: ['mcp:connect', 'pages:read'] },
      actor: { userId: 'user-1', role: 'member' },
    });
    const headers = { host: 'api.nibleaf.test', authorization: `Bearer plm_live_${'a'.repeat(32)}` };
    const batch = Array.from({ length: 17 }, (_, index) => ({
      jsonrpc: '2.0',
      id: index + 10,
      method: 'tools/call',
      params: { name: 'update_page', arguments: { pageId: `page-${index}`, expectedRevision: 'x', title: 'Hi' } },
    }));
    const response = await request(headers, JSON.stringify(batch));
    expect(response.status).toBe(400);
    expect(await response.text()).toContain('at most 16 JSON-RPC messages');
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it('does not audit read calls or permitted tools as denied writes', async () => {
    const headers = { host: 'api.nibleaf.test', authorization: `Bearer plm_live_${'a'.repeat(32)}` };
    await request(headers, JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_capabilities', arguments: {} } }));
    expect(mocks.audit.mock.calls.some(([, , event]) => event.errorCode === 'mcp:scope_required')).toBe(false);
  });

  it('fails closed when the denied-write audit cannot be stored', async () => {
    mocks.audit.mockRejectedValueOnce(new Error('db down'));
    const headers = { host: 'api.nibleaf.test', authorization: `Bearer plm_live_${'a'.repeat(32)}` };
    const call = JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'publish_changes', arguments: { confirm: true } } });
    expect((await request(headers, call)).status).toBe(503);
  });

  it('accepts a request at the body limit and refuses one byte more', async () => {
    const headers = { host: 'api.nibleaf.test', authorization: `Bearer plm_live_${'a'.repeat(32)}` };
    expect((await request(headers, paddedInitializeBody(MAX_MCP_REQUEST_BODY_BYTES))).status).toBe(200);
    const refused = await request(headers, paddedInitializeBody(MAX_MCP_REQUEST_BODY_BYTES + 1));
    expect(refused.status).toBe(413);
    expect(refused.headers.get('x-ratelimit-limit')).toBe('120');
  });

  it('rejects invalid hosts, origins, and ambiguous forwarded hosts before authentication', async () => {
    expect((await request({ host: 'evil.test' })).status).toBe(403);
    expect((await request({ host: 'api.nibleaf.test', origin: 'https://evil.test' })).status).toBe(403);
    expect((await request({ host: 'api.nibleaf.test', 'x-forwarded-host': 'api.nibleaf.test, evil.test' })).status).toBe(400);
    expect(mocks.authenticate).not.toHaveBeenCalled();
  });

  it.each(malformedHeaderCases)('strictly rejects malformed transport metadata before SDK validation: %j', async (headers) => {
    expect((await request(headers)).status).toBe(400);
    expect(mocks.authenticate).not.toHaveBeenCalled();
  });

  it('accepts configured host, origin, and unambiguous forwarded metadata', async () => {
    const response = await request({
      host: 'api.nibleaf.test',
      origin: 'https://app.nibleaf.test',
      'x-forwarded-host': 'mcp.nibleaf.test',
      'x-forwarded-proto': 'https',
    });
    expect(response.status).toBe(200);
  });

  it.each(safeAuthorityCases)('accepts an allowlisted authority with a canonical explicit port or bracketed IPv6: %j', async (headers) => {
    expect((await request(headers)).status).toBe(200);
  });

  it('returns a bounded rate-limit response after authentication', async () => {
    mocks.rateLimit
      .mockReturnValueOnce({
        allowed: false,
        auditPending: false,
        limit: 120,
        remaining: 0,
        resetAt: Date.now() + 30_000,
        shouldAuditRejection: true,
      })
      .mockReturnValueOnce({
        allowed: false,
        auditPending: false,
        limit: 120,
        remaining: 0,
        resetAt: Date.now() + 30_000,
        shouldAuditRejection: false,
      });
    const response = await request({ host: 'api.nibleaf.test' });
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBeTruthy();
    expect(await response.text()).toContain('http:rate_limited');
    expect((await request({ host: 'api.nibleaf.test' })).status).toBe(429);
    expect(mocks.audit).toHaveBeenCalledOnce();
    expect(mocks.finalizeRateLimitAudit).toHaveBeenCalledWith('key-1', expect.any(Number), true);
  });

  it('retries the rejection audit after a persistence failure instead of returning an unaudited response', async () => {
    const resetAt = Date.now() + 30_000;
    mocks.rateLimit.mockReturnValue({ allowed: false, auditPending: false, limit: 120, remaining: 0, resetAt, shouldAuditRejection: true });
    mocks.audit.mockRejectedValueOnce(new Error('database unavailable')).mockResolvedValueOnce({ id: 'audit-2' });

    const failedAuditResponse = await request({ host: 'api.nibleaf.test' });
    expect(failedAuditResponse.status).toBe(503);
    expect(mocks.finalizeRateLimitAudit).toHaveBeenNthCalledWith(1, 'key-1', resetAt, false);

    const retriedResponse = await request({ host: 'api.nibleaf.test' });
    expect(retriedResponse.status).toBe(429);
    expect(mocks.audit).toHaveBeenCalledTimes(2);
    expect(mocks.finalizeRateLimitAudit).toHaveBeenNthCalledWith(2, 'key-1', resetAt, true);
  });

  it('fails closed while another rejection audit is still pending', async () => {
    mocks.rateLimit.mockReturnValue({
      allowed: false,
      auditPending: true,
      limit: 120,
      remaining: 0,
      resetAt: Date.now() + 30_000,
      shouldAuditRejection: false,
    });

    const response = await request({ host: 'api.nibleaf.test' });
    expect(response.status).toBe(503);
    expect(await response.text()).toContain('storage:error');
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});

describe('MCP write payload sizing', () => {
  it('fits a maximum-size Markdown page write inside the request body limit', () => {
    const line = 'Run "nibleaf deploy" from the project folder, then open the dashboard.\n';
    const markdown = line.repeat(Math.floor(MAX_MCP_MARKDOWN_BYTES / line.length));
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'update_page',
        arguments: { pageId: 'c'.repeat(25), expectedRevision: '2026-11-06T00:00:00.000Z', markdown, clientRequestId: 'r'.repeat(128) },
      },
    });
    expect(Buffer.byteLength(markdown)).toBeLessThanOrEqual(MAX_MCP_MARKDOWN_BYTES);
    expect(Buffer.byteLength(body)).toBeLessThan(MAX_MCP_REQUEST_BODY_BYTES);
  });

  it('fits a maximum-size page made of quotes, backslashes and newlines once JSON-escaped', () => {
    const markdown = '"\\\n'.repeat(Math.floor(MAX_MCP_MARKDOWN_BYTES / 3));
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'update_page',
        arguments: { pageId: 'c'.repeat(25), expectedRevision: '2026-11-06T00:00:00.000Z', markdown, clientRequestId: 'r'.repeat(128) },
      },
    });
    expect(Buffer.byteLength(markdown)).toBeLessThanOrEqual(MAX_MCP_MARKDOWN_BYTES);
    // Every character escapes to two bytes, so the body is about twice the page.
    expect(Buffer.byteLength(body)).toBeGreaterThan(2 * MAX_MCP_MARKDOWN_BYTES - 1024);
    expect(Buffer.byteLength(body)).toBeLessThan(MAX_MCP_REQUEST_BODY_BYTES);
  });
});

vi.mock('@/middlewares/app', () => ({ default: new Hono() }));
it('uses the direct host and scheme at the server entry for a public peer', async () => {
  const { default: server } = await import('../server');
  server.post('/test-mcp', handleMcpRequest);
  const call = (remoteAddress: string) =>
    server.request(
      '/test-mcp',
      {
        method: 'POST',
        headers: {
          host: 'api.nibleaf.test',
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'x-forwarded-host': 'other.test',
          'x-forwarded-proto': 'unsupported',
        },
        body: initializeBody,
      },
      { incoming: { socket: { remoteAddress } } },
    );
  expect((await call('203.0.113.1')).status).toBe(200);
  expect((await call('172.18.0.2')).status).toBe(400);
});
