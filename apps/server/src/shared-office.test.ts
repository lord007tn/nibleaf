import '../../../packages/auth/src/otp-http.fixture';
import { Hono } from 'hono';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { env } from './env';
import { errorMiddleware } from './errors/handler';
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
vi.mock('./server', () => ({
  default: new Hono().onError(errorMiddleware({ isDevelopment: false })),
}));

const origin = 'http://localhost:4310';
const office = '192.0.2.1';
const post = (path: string, body: object, ip: string, referer = '/sign-up') =>
  app.request(`${origin}/api/auth/${path}`, {
    method: 'POST',
    headers: { origin, referer: origin + referer, 'content-type': 'application/json', ...(ip && { 'x-forwarded-for': ip }) },
    body: JSON.stringify(body),
  });
const send = (email: string, ip = office, referer?: string) => post('email-otp/send-verification-otp', { email, type: 'sign-in' }, ip, referer);
const verify = (email: string, otp: string, ip = office) => post('sign-in/email-otp', { email, otp, acceptTerms: true }, ip);
const advance = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000);
const limited = (response: Response, seconds: number) => {
  expect(response.status).toBe(429);
  expect(response.headers.get('retry-after') ?? response.headers.get('x-retry-after')).toBe(String(seconds));
};

let day = 0;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.UTC(2026, 0, ++day));
  codes.clear();
  queued.mockClear().mockImplementation(async (_queue, { data }) => {
    codes.set(data.to, data.text);
  });
});
afterEach(() => {
  vi.useRealTimers();
});

it.each([office, ''])('admits twenty colleagues including an invite and two resends (forwarded IP "%s")', async (ip) => {
  const emails = Array.from({ length: 20 }, (_, i) => `person-${day}-${i}@example.test`);
  for (const [i, email] of emails.entries()) {
    const page = i === 0 ? `/sign-up?invite=team&email=${encodeURIComponent(email)}` : '/sign-up';
    expect((await send(email, ip, page)).status, email).toBe(200);
  }
  for (const email of emails.slice(2)) {
    expect((await verify(email, codes.get(email) ?? '', ip)).headers.get('set-cookie')).toContain('session_token');
  }
  advance(60);
  limited(await send(emails[0] ?? '', ip), 240);
  advance(240);
  for (const email of emails.slice(0, 2)) {
    expect((await send(email, ip)).status).toBe(200);
    expect((await verify(email, codes.get(email) ?? '', ip)).headers.get('set-cookie')).toContain('session_token');
  }
  expect(queued).toHaveBeenCalledTimes(22);
});

it('limits one recipient across client addresses and case variants', async () => {
  for (let i = 1; i <= 3; i++) expect((await send('one@example.test', `192.0.2.${i}`)).status).toBe(200);
  limited(await send(' ONE@example.test ', '192.0.2.4'), 300);
  expect(queued).toHaveBeenCalledTimes(3);
});

it('keeps three guesses per window even after replacing the code', async () => {
  const email = 'rotate@example.test';
  expect((await send(email)).status).toBe(200);
  for (let i = 0; i < 3; i++) expect((await verify(email, 'wrong')).status).toBe(400);
  expect((await send(email)).status).toBe(200);
  advance(60);
  limited(await verify(email, codes.get(email) ?? ''), 240);
  expect((await verify(email, codes.get(email) ?? '', '192.0.2.2')).status).toBe(200);
});

it('locks the stored code after three wrong guesses across addresses', async () => {
  const email = 'lock@example.test';
  expect((await send(email)).status).toBe(200);
  for (let i = 1; i <= 3; i++) expect((await verify(email, 'wrong', `192.0.2.${i}`)).status).toBe(400);
  advance(300);
  const response = await verify(email, codes.get(email) ?? '', '192.0.2.4');
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ code: 'TOO_MANY_ATTEMPTS' });
});

it('bounds distinct recipients per address over five minutes and one hour', async () => {
  for (let batch = 0; batch < 3; batch++) {
    for (let i = 0; i < 20; i++) expect((await send(`bulk-${batch}-${i}@example.test`)).status).toBe(200);
    if (batch === 0) limited(await send('extra@example.test'), 300);
    advance(300);
  }
  limited(await send('extra@example.test'), 2700);
  expect(queued).toHaveBeenCalledTimes(60);
  advance(2700);
  expect((await send('extra@example.test')).status).toBe(200);
});

it('releases the oldest recipient slot after five minutes', async () => {
  const email = 'staggered@example.test';
  for (let i = 0; i < 3; i++) {
    expect((await send(email)).status).toBe(200);
    advance(120);
  }
  expect((await send(email)).status).toBe(200);
  limited(await send(email), 60);
  advance(60);
  expect((await send(email)).status).toBe(200);
});

it('keeps session traffic separate and capped', async () => {
  const session = () => app.request(`${origin}/api/auth/get-session`, { headers: { 'x-forwarded-for': office } });
  for (let i = 0; i < 30; i++) expect((await session()).status).toBe(200);
  limited(await session(), 60);
  expect((await send('session@example.test')).status).toBe(200);
});

it('limits checks across a network over five minutes and one hour', async () => {
  for (let batch = 0; batch < 3; batch++) {
    for (let i = 0; i < 40; i++) expect((await verify(`missing-${i}@example.test`, 'wrong', '2001:db8::1')).status).toBe(400);
    if (!batch) limited(await verify('more@example.test', 'wrong', '2001:db8::2'), 300);
    advance(300);
  }
  limited(await verify('more@example.test', 'wrong', '2001:db8::3'), 2700);
});

it.each([
  ['2001:db8::1', '2001:0db8:0:0:ffff::2'],
  [office, '::ffff:192.0.2.1'],
])('shares the send ceiling between %s and %s before charging recipients', async (first, second) => {
  for (let i = 0; i < 20; i++) expect((await send(`net-${day}-${i}@example.test`, first)).status).toBe(200);
  for (let i = 0; i < 4; i++) limited(await send(`over-${i}@example.test`, second), 300);
  for (let i = 0; i < 3; i++) expect((await send('over-0@example.test', '198.51.100.1')).status).toBe(200);
});

it('shares invalid recipients within only their address', async () => {
  const path = 'email-otp/send-verification-otp';
  await post(path, {}, office);
  await app.request(`${origin}/api/auth/${path}`, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', 'x-forwarded-for': office },
    body: '{',
  });
  await send('not-an-email');
  limited(await send('bad email@example.test'), 300);
  limited(await send(`${'a'.repeat(321)}@example.test`), 300);
  expect((await send('also-invalid', '192.0.2.2')).status).toBe(400);
  expect((await send(`${'a'.repeat(321)}@example.test`, '192.0.2.2')).status).toBe(400);
  expect(queued).not.toHaveBeenCalled();
});

it('leaves local sign-in outside the production OTP budgets', async () => {
  const previous = env.NODE_ENV;
  try {
    Object.assign(env, { NODE_ENV: 'development' });
    for (let i = 0; i < 4; i++) expect((await send('local@example.test')).status).toBe(200);
  } finally {
    Object.assign(env, { NODE_ENV: previous });
  }
});

it('does not spend office slots on recipient refusals', async () => {
  for (let i = 0; i < 3; i++) await send('repeat@example.test', '192.0.2.2');
  limited(await send('repeat@example.test'), 300);
  for (let i = 0; i < 20; i++) expect((await send(`valid-${i}@example.test`)).status).toBe(200);
});

it('lets the owner check a fresh code after unrelated guesses', async () => {
  const email = 'owner@example.test';
  for (let i = 0; i < 3; i++) expect((await verify(email, 'wrong', '192.0.2.2')).status).toBe(400);
  await send(email);
  expect((await verify(email, codes.get(email) ?? '')).status).toBe(200);
});

it('keeps the admin origin account-only', async () => {
  const admin = 'http://localhost:4315';
  const request = (path: string, body: object) =>
    app.request(`${origin}/api/auth/${path}`, {
      method: 'POST',
      headers: { origin: admin, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const email = 'customer@example.test';
  expect(await (await request('email-otp/send-verification-otp', { email, type: 'sign-in' })).json()).toEqual({ success: true });
  expect(queued).not.toHaveBeenCalled();
  expect((await request('sign-in/email-otp', { email, otp: '123456' })).status).toBe(400);
});
