import '../../../packages/auth/src/otp-http.fixture';
import { auth } from '@nibleaf/auth/server';
import { Hono } from 'hono';
import { expect, it, vi } from 'vitest';
import { requestFingerprint, sha256 } from './actions/reader-access';
import app from './routes';

const { codes, queued } = vi.hoisted(() => ({ codes: new Map<string, string>(), queued: vi.fn() }));

vi.mock('@nibleaf/database', () => ({ prisma: { user: { findUnique: async () => null } } }));
vi.mock('@nibleaf/bullmq', () => ({ QueueNames: { EMAIL: 'email' }, createJob: queued }));
vi.mock('@nibleaf/email', () => ({
  renderVerificationCodeEmail: ({ code }: { code: string }) => ({ text: code }),
}));
vi.mock('./env', () => ({ env: { NODE_ENV: 'production', ADMIN_URL: 'http://localhost:4315' } }));
vi.mock('./modules', () => ({ default: new Hono() }));
vi.mock('./modules/mcp', () => ({ default: new Hono() }));
vi.mock('./modules/mcp/oauth-discovery', () => ({ oauthDiscovery: new Hono() }));

vi.mock('./middlewares/app', () => ({ default: new Hono() }));
vi.mock('./actions/import-draft', () => ({ versionImporting: vi.fn() }));
vi.mock('./lib/access', () => ({ optionalSiteAccess: vi.fn() }));
const peer = '203.0.113.91';
const bindings = { incoming: { socket: { remoteAddress: peer } } };
it('supplies the direct peer to reader fingerprints before route limits', async () => {
  app.get('/fingerprint', (ctx) => ctx.json(requestFingerprint(ctx)));
  const response = await app.request('/fingerprint', {}, bindings);
  expect(await response.json()).toMatchObject({ ipHash: sha256(peer) });
});
it('uses the direct peer for Better Auth rate keys', async () => {
  const context = await auth.$context;
  const consume = vi.fn(async () => ({ allowed: true, retryAfter: null }));
  const previous = context.options.rateLimit;
  try {
    const rateLimit = { ...previous, customStorage: { consume } };
    context.options.rateLimit = rateLimit;
    await app.request('/api/auth/list-sessions', {}, bindings);
    expect(consume).toHaveBeenCalledWith(expect.stringContaining(peer), expect.any(Object));
  } finally {
    context.options.rateLimit = previous;
  }
});
it('uses the direct origin for customer sign-in and records the session peer', async () => {
  queued.mockImplementation(async (_queue, { data }) => codes.set(data.to, data.text));
  const email = 'visitor@example.test';
  const post = (path: string, body: object) =>
    app.request(
      `http://localhost:4310/api/auth/${path}`,
      { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-host': 'localhost:4315' }, body: JSON.stringify(body) },
      bindings,
    );
  await post('email-otp/send-verification-otp', { email, type: 'sign-in' });
  expect(codes.has(email)).toBe(true);
  const response = await post('sign-in/email-otp', { email, otp: codes.get(email), acceptTerms: true });
  const cookie = response.headers.get('set-cookie')?.split(';')[0] ?? '';
  const session = await auth.api.getSession({ headers: new Headers({ cookie }) });
  expect(session?.session.ipAddress).toBe(peer);
});
