import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  handler: vi.fn(),
}));
vi.mock('@tanstack/react-start/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-start/server')>()),
  createStartHandler: () => mocks.handler,
}));
vi.mock('@/env.server', () => ({ serverEnv: { APP_URL: 'https://nibleaf.com', PORT: 4450, TRUSTED_PROXY_HOPS: 0 } }));
vi.mock('@nibleaf/i18n', () => ({ translateFn: () => 'translation' }));
vi.mock('@/lib/blog', () => ({ BLOG_ENTRIES: [] }));

import server from './server';

beforeEach(() => {
  mocks.handler.mockImplementation(
    async () => new Response('<!doctype html><html><script>console.log("static")</script></html>', { headers: { 'content-type': 'text/html' } }),
  );
});

it.each([
  '/',
  '/ar',
  '/pricing',
  '/about',
  '/developers',
  '/ar/compare/nibleaf-vs-mintlify',
  '/ar/alternatives/readme',
  '/ar/alternatives/wikijs',
  '/ar/blog',
])('shares eligible marketing HTML at %s with hash CSP', async (path) => {
  const first = await server.fetch(new Request(`https://nibleaf.com${path}`));
  const second = await server.fetch(new Request(`https://nibleaf.com${path}`, { headers: { 'user-agent': 'Googlebot' } }));
  expect(first.headers.get('cache-control')).toBe('public, max-age=60, s-maxage=300');
  expect(first.headers.get('content-security-policy')).toContain('sha256-');
  expect(first.headers.get('content-security-policy')).toBe(second.headers.get('content-security-policy'));
  expect(await first.text()).toBe(await second.text());
  const head = await server.fetch(new Request(`https://nibleaf.com${path}`, { method: 'HEAD' }));
  expect(await head.text()).toBe('');
  expect(head.headers.get('content-security-policy')).toBe(first.headers.get('content-security-policy'));
});

it.each([
  ['https://nibleaf.com/', { cookie: 'better-auth.session_token=fixture' }],
  ['https://nibleaf.com/', { cookie: 'other=fixture' }],
  ['https://nibleaf.com/', { authorization: 'Bearer fixture' }],
  ['https://nibleaf.com/?anything=1', {}],
  ['https://nibleaf.com/sign-in', {}],
  ['https://nibleaf.com/app', {}],
  ['https://nibleaf.com/ar/sign-in', {}],
])('keeps sensitive or non-marketing requests private: %s %j', async (url, headers) => {
  const response = await server.fetch(new Request(url, { headers }));
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(response.headers.get('content-security-policy')).toContain('nonce-');
});

it.each([
  ['text/html', '/ar/pricing', 'href="/pricing"'],
  ['text/markdown', '/about', '(https://nibleaf.com/pricing)'],
])('links to https from a request the proxy forwarded as http: %s %s', async (accept, path, body) => {
  mocks.handler.mockImplementation(
    async () =>
      new Response('<!doctype html><html><body><main><h1>Page</h1><a href="/pricing">Pricing</a></main></body></html>', {
        headers: { 'content-type': 'text/html' },
      }),
  );
  const response = await server.fetch(new Request(`http://nibleaf.com${path}`, { headers: { accept, 'x-forwarded-proto': 'https' } }));
  const discovery = `<https://nibleaf.com${path}.md>; rel="alternate"; type="text/markdown", <https://nibleaf.com/llms.txt>; rel="describedby"`;
  // Only the Markdown copy names the page as canonical; the page itself says so in its HTML.
  expect(response.headers.get('link')).toBe(accept === 'text/markdown' ? `<https://nibleaf.com${path}>; rel="canonical", ${discovery}` : discovery);
  expect(await response.text()).toContain(body);
});

it.each(['/ar/compare/nibleaf-vs-gitbook', '/ar/alternatives/mintlify', '/ar/blog'])('serves %s.md as the Markdown of its page', async (path) => {
  mocks.handler.mockImplementation(
    async () => new Response('<!doctype html><html><body><main><h1>صفحة</h1></main></body></html>', { headers: { 'content-type': 'text/html' } }),
  );
  const response = await server.fetch(new Request(`https://nibleaf.com${path}.md`));
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/markdown');
  expect(response.headers.get('link')).toContain(`<https://nibleaf.com${path}>; rel="canonical"`);
  expect(await response.text()).toContain('# صفحة');
});

it('ignores a forwarded scheme that is not http or https', async () => {
  const response = await server.fetch(new Request('https://nibleaf.com/about', { headers: { 'x-forwarded-proto': 'https://a.invalid/' } }));
  expect(response.headers.get('link')).toBe(
    '<https://nibleaf.com/about.md>; rel="alternate"; type="text/markdown", <https://nibleaf.com/llms.txt>; rel="describedby"',
  );
});

it('names /pricing as canonical on /pricing.md and ignores a forwarded scheme that is not http or https', async () => {
  const response = await server.fetch(new Request('https://nibleaf.com/pricing.md', { headers: { 'x-forwarded-proto': 'https://a.invalid/' } }));
  expect(response.headers.get('link')).toBe(
    '<https://nibleaf.com/pricing>; rel="canonical", <https://nibleaf.com/pricing.md>; rel="alternate"; type="text/markdown", <https://nibleaf.com/llms.txt>; rel="describedby"',
  );
  expect(await response.text()).not.toContain('a.invalid');
});

it.each(['https://a.invalid/', 'gopher'])('keeps a forwarded scheme of %s out of redirects and security.txt', async (scheme) => {
  const headers = { 'x-forwarded-proto': scheme };
  const redirect = await server.fetch(new Request('https://nibleaf.com/pricing/', { headers }));
  expect(redirect.status).toBe(308);
  expect(redirect.headers.get('location')).toBe('https://nibleaf.com/pricing');
  const security = await (await server.fetch(new Request('https://nibleaf.com/.well-known/security.txt', { headers }))).text();
  expect(security).toContain('Canonical: https://nibleaf.com/.well-known/security.txt');
});

it('takes the scheme from the first entry of a forwarded list', async () => {
  const redirect = await server.fetch(new Request('http://nibleaf.com/pricing/', { headers: { 'x-forwarded-proto': 'https, http' } }));
  expect(redirect.headers.get('location')).toBe('https://nibleaf.com/pricing');
});

it('gives the search crawler every rule the other crawlers get', async () => {
  const robots = await (await server.fetch(new Request('https://nibleaf.com/robots.txt'))).text();
  const groups = robots.split('\n\n').filter((group) => group.startsWith('User-agent:'));
  const rules = groups.map((group) => group.split('\n').slice(1));
  expect(groups.map((group) => group.split('\n')[0])).toEqual(['User-agent: OAI-SearchBot', 'User-agent: *']);
  expect(rules[0]).toEqual(rules[1]);
  expect(rules[0]).toContain('Disallow: /reset-password');
});

it('preserves content negotiation when rendering a marketing HEAD as GET', async () => {
  const accept = 'text/markdown, text/html;q=0.5';
  const get = await server.fetch(new Request('https://nibleaf.com/pricing', { headers: { accept } }));
  const head = await server.fetch(new Request('https://nibleaf.com/pricing', { method: 'HEAD', headers: { accept } }));
  expect(head.status).toBe(get.status);
  expect(head.headers.get('content-type')).toBe(get.headers.get('content-type'));
  expect(await head.text()).toBe('');
});
