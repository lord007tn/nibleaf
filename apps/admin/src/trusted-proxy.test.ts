import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import plugin from './lib/trusted-proxy.server';

it('registers the Nitro request hook before the API proxy', () => {
  expect(readFileSync(new URL('../vite.config.ts', import.meta.url), 'utf8')).toMatch(/plugins:\s*\['.\/src\/lib\/trusted-proxy.server.ts'\]/);
  const hook = vi.fn();
  plugin({ hooks: { hook } } as unknown as Parameters<typeof plugin>[0]);
  expect(hook).toHaveBeenCalledWith('request', expect.any(Function));
  const prepare = hook.mock.calls[0]?.[1];
  const headers = new Headers({ 'x-forwarded-for': '192.0.2.1', 'x-forwarded-host': 'docs.example' });
  prepare({ req: { headers, runtime: { node: { req: { socket: { remoteAddress: '203.0.113.1' } } } } } });
  expect(headers.get('x-forwarded-for')).toBe('203.0.113.1');
  expect(headers.has('x-forwarded-host')).toBe(false);
});
