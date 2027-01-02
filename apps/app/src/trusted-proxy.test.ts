import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import plugin from './lib/trusted-proxy.server';

it('registers the Nitro request hook before the API proxy', () => {
  expect(readFileSync(new URL('../vite.config.ts', import.meta.url), 'utf8')).toMatch(/plugins:\s*\['.\/src\/lib\/trusted-proxy.server.ts'\]/);
  const hook = vi.fn();
  plugin({ hooks: { hook } } as unknown as Parameters<typeof plugin>[0]);
  expect(hook).toHaveBeenCalledWith('request', expect.any(Function));
  const prepare = hook.mock.calls[0]?.[1];
  for (const remoteAddress of ['203.0.113.7', undefined]) {
    const headers = new Headers({
      'x-forwarded-for': '192.0.2.1',
      'x-forwarded-host': 'docs.example',
      'x-forwarded-proto': 'https',
      connection: 'X-Forwarded-For',
    });
    prepare({ req: { headers, runtime: { node: { req: { socket: { remoteAddress } } } } } });
    expect(headers.get('x-forwarded-for')).toBe(remoteAddress ?? null);
    expect(headers.has('x-forwarded-host')).toBe(false);
    expect(headers.has('x-forwarded-proto')).toBe(false);
    expect(headers.get('connection')?.toLowerCase() ?? '').not.toContain('x-forwarded-for');
  }
  const headers = new Headers({ 'x-forwarded-for': '192.0.2.1' });
  prepare({ req: { headers } });
  expect(headers.get('x-forwarded-for')).toBe('192.0.2.1');
});

it('stamps the frontend revision on proxied API responses, overriding the upstream value', () => {
  const hook = vi.fn();
  plugin({ hooks: { hook } } as unknown as Parameters<typeof plugin>[0]);
  const stamp = hook.mock.calls.find(([name]) => name === 'response')?.[1];
  vi.stubEnv('NIBLEAF_REVISION', 'frontend');
  try {
    const response = new Response('ok', { headers: { 'x-nibleaf-app-revision': 'upstream', 'x-nibleaf-revision': 'api' } });
    stamp(response, { req: new Request('https://app.example/api/app/projects') });
    expect(response.headers.get('x-nibleaf-app-revision')).toBe('frontend');
    expect(response.headers.get('x-nibleaf-revision')).toBe('api');
    const page = new Response('html');
    stamp(page, { req: new Request('https://app.example/app') });
    expect(page.headers.has('x-nibleaf-app-revision')).toBe(false);
  } finally {
    vi.unstubAllEnvs();
  }
});
