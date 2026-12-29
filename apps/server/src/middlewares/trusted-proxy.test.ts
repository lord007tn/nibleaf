import { Hono } from 'hono';
import { afterEach, expect, it, vi } from 'vitest';
import type { HonoEnv } from '@/lib/hono/context';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});
it.each([
  ['203.0.113.7', '', '192.0.2.3', 0, '203.0.113.7'],
  ['172.18.0.2', '', '192.0.2.3', 0, '192.0.2.3'],
  ['172.18.0.2', '', '192.0.2.3, 198.51.100.5', 1, '192.0.2.3'],
  ['203.0.113.7', '203.0.113.7', '192.0.2.3', 0, '192.0.2.3'],
  ['2001:db8::a', '', '192.0.2.3', 0, '2001:db8:0:0::/64'],
] as const)('selects the rate limit key for %s with additional proxies "%s" and chain %s', async (peer, addresses, chain, hops, expected) => {
  vi.stubEnv('TRUSTED_PROXY_ADDRESSES', addresses);
  vi.stubEnv('TRUSTED_PROXY_HOPS', String(hops));
  vi.stubEnv('INTERNAL_API_SECRET', 'test-secret');
  const { rateLimit, resolveClientKey } = await import('./rate-limit');
  const app = new Hono<HonoEnv>();
  app.use(rateLimit({ windowMs: 60_000, max: 10 }));
  app.get('/', (ctx) => ctx.text(resolveClientKey(ctx)));
  const request = (headers: Record<string, string>) => app.request('/', { headers }, { incoming: { socket: { remoteAddress: peer } } });
  expect(await (await request({ 'x-forwarded-for': chain })).text()).toBe(expected);
  const ssr = await request({ 'x-nibleaf-internal': 'test-secret', 'x-nibleaf-client-ip': '192.0.2.9', 'x-forwarded-for': chain });
  expect(await ssr.text()).toBe(peer === '172.18.0.2' ? '192.0.2.9' : expected);
});
