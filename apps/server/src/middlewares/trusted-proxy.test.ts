import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import { Hono } from 'hono';
import { afterEach, expect, it, vi } from 'vitest';
import type { HonoEnv } from '@/lib/hono/context';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});
it.each([
  [undefined, '', '192.0.2.3', 0, 'unknown'],
  ['203.0.113.7', '', '192.0.2.3, 198.51.100.5, 172.18.0.1', 2, '203.0.113.7'],
  ['172.18.0.2', '', '192.0.2.3, 198.51.100.5, 172.18.0.1', 2, '192.0.2.3'],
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
  const wrong = await request({ 'x-nibleaf-internal': 'different', 'x-nibleaf-client-ip': '192.0.2.9', 'x-forwarded-for': chain });
  expect(await wrong.text()).toBe(expected);
  const ssr = await request({ 'x-nibleaf-internal': 'test-secret', 'x-nibleaf-client-ip': '192.0.2.9', 'x-forwarded-for': chain });
  expect(await ssr.text()).toBe(peer === '172.18.0.2' || addresses ? '192.0.2.9' : expected);
});

it('groups requests on a closed socket without a remote address', async () => {
  const listener = createServer((socket) => socket.end());
  listener.listen(0, '127.0.0.1');
  try {
    await once(listener, 'listening');
    const address = listener.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
    const socket = connect(address.port, '127.0.0.1');
    await once(socket, 'close');
    expect(socket.remoteAddress).toBeUndefined();
    const { resolveClientKey } = await import('./rate-limit');
    const app = new Hono<HonoEnv>().get('/', (ctx) => ctx.text(resolveClientKey(ctx)));
    const response = await app.request('/', { headers: { 'x-forwarded-for': '192.0.2.1' } }, { incoming: { socket } });
    expect(await response.text()).toBe('unknown');
  } finally {
    listener.close();
  }
});
