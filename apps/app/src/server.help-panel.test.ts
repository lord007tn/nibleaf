import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ got: vi.fn(), startHandler: vi.fn() }));
vi.mock('@tanstack/react-start/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-start/server')>()),
  createStartHandler: () => mocks.startHandler,
  defaultStreamHandler: vi.fn(),
}));
vi.mock('got', () => ({ default: mocks.got }));
vi.mock('@nibleaf/i18n', () => ({ translateFn: () => 'synthetic translation' }));
vi.mock('@/lib/blog', () => ({ BLOG_ENTRIES: [] }));
vi.mock('@/env.server', () => ({
  serverEnv: { APP_URL: 'http://localhost:4310', CUSTOM_DOMAIN_EDGE_SECRET: '', INTERNAL_API_SECRET: '', PORT: 4310, TRUSTED_PROXY_HOPS: 0 },
}));

import server from './server';

/*
 * Who may show the docs in a frame. Only a panel address of a public site with
 * the add-on on, and only for the websites its Admin listed; every other
 * response stays blocked exactly as before.
 */
const PRODUCT = 'https://app.example.com';
const LANGUAGES = [
  { code: 'en', isDefault: true },
  { code: 'ar', isDefault: false },
  { code: 'pt-BR', isDefault: false },
];

type Site = { visibility?: string; origins?: unknown; primaryDomain?: string | null; addons?: unknown };
/** The published sites, by id; `null` is an API that fails. */
let sites: Record<string, Site | null>;
const HOSTS: Record<string, string> = { 'docs.acme.test': 'acme', 'old.acme.test': 'moved', 'docs.other.test': 'other' };

const answer = (body: unknown, statusCode = 200) => ({ body, ok: statusCode < 300, statusCode, headers: {} });
const html = (init: ResponseInit = {}) => new Response('<!doctype html><title>Docs</title>', { ...init, headers: { 'content-type': 'text/html' } });

beforeEach(() => {
  vi.clearAllMocks();
  sites = {
    acme: { visibility: 'public', origins: [PRODUCT] },
    other: { visibility: 'public', origins: ['https://app.other.test'] },
    moved: { visibility: 'public', origins: [PRODUCT], primaryDomain: 'docs.acme.test' },
    off: { visibility: 'public' },
    private: { visibility: 'private', origins: [PRODUCT] },
    down: null,
  };
  mocks.startHandler.mockImplementation(async () => html());
  mocks.got.mockImplementation(async (target: string) => {
    const url = new URL(target);
    if (url.pathname.endsWith('/domains/resolve')) return answer({ data: { projectId: HOSTS[url.searchParams.get('host') ?? ''] ?? null } });
    if (url.pathname.endsWith('/domains/slug')) return answer({ data: { projectId: null } });
    const site = sites[url.pathname.split('/').pop() ?? ''];
    if (site === null) return answer({}, 503);
    if (!site) return answer({ error: {} }, 404);
    return answer({
      data: {
        languages: LANGUAGES,
        project: {
          primaryDomain: site.primaryDomain ?? null,
          config: {
            visibility: site.visibility,
            addons: site.addons ?? { feedback: true, ...(site.origins ? { helpPanel: { allowedOrigins: site.origins } } : {}) },
          },
        },
      },
    });
  });
});

const open = (url: string, init?: RequestInit) => server.fetch(new Request(url, { headers: { accept: 'text/html' }, ...init }));
const ancestors = (response: Response) =>
  response.headers
    .get('content-security-policy')
    ?.split('; ')
    .find((directive) => directive.startsWith('frame-ancestors'));
const expectBlocked = (response: Response) => {
  expect(response.headers.get('x-frame-options')).toBe('SAMEORIGIN');
  if (response.headers.get('content-type')?.includes('text/html')) expect(ancestors(response)).toBe("frame-ancestors 'self'");
};
const APP = 'http://localhost:4310/sites';

describe('a help panel address', () => {
  it.each([`${APP}/acme/guide?embed=panel`, 'https://docs.acme.test/guide?embed=panel', 'https://docs.acme.test/?embed=panel&section=install'])(
    'may be framed by exactly the listed websites: %s',
    async (url) => {
      const response = await open(url);
      expect(response.status).toBe(200);
      expect(ancestors(response)).toBe(`frame-ancestors 'self' ${PRODUCT}`);
      expect(response.headers.has('x-frame-options')).toBe(false);
      expect(response.headers.get('x-robots-tag')).toBe('noindex');
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      // The rest of the policy is the ordinary page's.
      expect(response.headers.get('content-security-policy')).toContain("object-src 'none'");
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    },
  );

  it('answers HEAD like GET', async () => {
    const response = await open(`${APP}/acme/guide?embed=panel`, { method: 'HEAD' });
    expect(ancestors(response)).toBe(`frame-ancestors 'self' ${PRODUCT}`);
  });

  it('shows the site’s own not-found page in the panel', async () => {
    mocks.startHandler.mockImplementation(async () => html({ status: 404 }));
    const response = await open(`${APP}/acme/missing?embed=panel`);
    expect(response.status).toBe(404);
    expect(ancestors(response)).toBe(`frame-ancestors 'self' ${PRODUCT}`);
  });

  it('works when the page’s response headers can’t be changed in place', async () => {
    mocks.startHandler.mockImplementation(async () => {
      const response = html();
      Object.defineProperty(response, 'headers', {
        value: new Proxy(response.headers, {
          get: (target, key) => {
            if (key === 'set' || key === 'delete') throw new TypeError('immutable');
            const value = Reflect.get(target, key);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        }),
      });
      return response;
    });
    const response = await open(`${APP}/acme/guide?embed=panel`);
    expect(ancestors(response)).toBe(`frame-ancestors 'self' ${PRODUCT}`);
    expect(response.headers.has('x-frame-options')).toBe(false);
  });
});

describe('everything else stays blocked', () => {
  it.each([
    ['no embed value', `${APP}/acme/guide`],
    ['another value', `${APP}/acme/guide?embed=1`],
    ['a different case', `${APP}/acme/guide?embed=PANEL`],
    ['the value twice', `${APP}/acme/guide?embed=panel&embed=panel`],
    ['the value with another', `${APP}/acme/guide?embed=panel&embed=other`],
    ['a custom domain without it', 'https://docs.acme.test/guide'],
    ['the add-on off', `${APP}/off/guide?embed=panel`],
    ['a private site', `${APP}/private/guide?embed=panel`],
    ['an API that fails', `${APP}/down/guide?embed=panel`],
    ['an unknown site', `${APP}/nobody/guide?embed=panel`],
    ['the dashboard', 'http://localhost:4310/app?embed=panel'],
    ['sign-in', 'http://localhost:4310/sign-in?embed=panel'],
    ['the home page', 'http://localhost:4310/?embed=panel'],
    ['the app’s own paths on a docs domain', 'https://docs.acme.test/sites/acme/guide?embed=panel'],
    ['a docs domain nobody connected', 'https://unknown.test/guide?embed=panel'],
  ])('%s', async (_name, url) => expectBlocked(await open(url)));

  it('a signed-in reader of a private site', async () => {
    expectBlocked(await open(`${APP}/private/guide?embed=panel`, { headers: { accept: 'text/html', cookie: 'session=reader' } }));
  });

  it('a site whose visibility is missing', async () => {
    sites.acme = { origins: [PRODUCT] };
    expectBlocked(await open(`${APP}/acme/guide?embed=panel`));
  });

  it('a server error', async () => {
    mocks.startHandler.mockImplementation(async () => html({ status: 500 }));
    expectBlocked(await open(`${APP}/acme/guide?embed=panel`));
  });

  it('a form post', async () => expectBlocked(await open(`${APP}/acme/guide?embed=panel`, { method: 'POST' })));

  it.each([
    ['a wildcard', ['*']],
    ['a wildcard host', ['https://*.example.com']],
    ['a value that adds a directive', ["https://a.test; script-src 'unsafe-inline'"]],
    ['a value that adds a source', ['https://a.test https://b.test']],
    ['a path', ['https://a.test/app']],
    ['plain http', ['http://a.test']],
    ['something that isn’t a list', PRODUCT],
  ])('stored websites that aren’t exact origins: %s', async (_name, origins) => {
    sites.acme = { visibility: 'public', origins };
    expectBlocked(await open(`${APP}/acme/guide?embed=panel`));
  });

  it('keeps the good websites when one stored value is bad', async () => {
    sites.acme = { visibility: 'public', origins: ['*', PRODUCT] };
    expect(ancestors(await open(`${APP}/acme/guide?embed=panel`))).toBe(`frame-ancestors 'self' ${PRODUCT}`);
  });

  it('one site’s websites never reach another site', async () => {
    expect(ancestors(await open(`${APP}/other/guide?embed=panel`))).toBe("frame-ancestors 'self' https://app.other.test");
    expect(ancestors(await open('https://docs.other.test/guide?embed=panel'))).toBe("frame-ancestors 'self' https://app.other.test");
  });

  it('stops at once when the add-on is turned off', async () => {
    await open(`${APP}/acme/guide?embed=panel`);
    sites.acme = { visibility: 'public' };
    expectBlocked(await open(`${APP}/acme/guide?embed=panel`));
  });

  it('a request that claims the permission itself', async () => {
    expectBlocked(
      await open(`${APP}/off/guide?embed=panel`, {
        headers: { accept: 'text/html', 'x-frame-options': 'ALLOWALL', 'x-nibleaf-frame-ancestors': PRODUCT, origin: PRODUCT },
      }),
    );
  });

  it('adds no header of its own', async () => {
    const plain = [...(await open(`${APP}/acme/guide`)).headers.keys()];
    const panel = [...(await open(`${APP}/acme/guide?embed=panel`)).headers.keys()];
    expect(panel.filter((name) => !plain.includes(name))).toEqual(['x-robots-tag']);
  });
});

describe('the panel’s language', () => {
  it.each([
    ['ar-SA', '/ar/guide'],
    ['ar_EG', '/ar/guide'],
    ['AR', '/ar/guide'],
    ['pt', '/pt-BR/guide'],
    ['pt-PT', '/pt-BR/guide'],
    ['en-GB', '/guide'],
    ['ja', '/guide'],
  ])('opens %s at %s, once', async (language, path) => {
    for (const base of [`${APP}/acme`, 'https://docs.acme.test']) {
      const prefix = base.startsWith(APP) ? '/sites/acme' : '';
      const response = await open(`${base}/guide?embed=panel&lang=${language}&section=install`);
      expect(response.status).toBe(302);
      expect(response.headers.get('cache-control')).toContain('no-store');
      const location = response.headers.get('location') ?? '';
      expect(location).toBe(`${prefix}${path}?embed=panel&section=install`);
      expect((await open(new URL(location, base).href)).status).toBe(200);
    }
  });

  it('swaps the language already in the path', async () => {
    expect((await open(`${APP}/acme/ar/guide?embed=panel&lang=en`)).headers.get('location')).toBe('/sites/acme/guide?embed=panel');
    expect((await open(`${APP}/acme/ar/guide?embed=panel&lang=ar`)).headers.get('location')).toBe('/sites/acme/ar/guide?embed=panel');
    // A language the site doesn't have keeps the page as linked.
    expect((await open(`${APP}/acme/ar/guide?embed=panel&lang=ja`)).headers.get('location')).toBe('/sites/acme/ar/guide?embed=panel');
  });

  it('leaves an ordinary page’s language rules alone', async () => {
    expect((await open(`${APP}/acme/guide?lang=ar-SA`)).status).toBe(200);
    expect((await open(`${APP}/acme/guide?lang=ar`)).status).toBe(308);
  });

  it.each(['//evil.test', '/%2F%2Fevil.test', '/%5C%5Cevil.test'])('never leaves the docs: %s', async (path) => {
    const base = 'https://docs.acme.test';
    const location = (await open(`${base}${path}?embed=panel&lang=ar-SA`)).headers.get('location');
    if (location) expect(new URL(location, base).origin).toBe(base);
  });
});

describe('redirects inside the panel', () => {
  const redirectTo = (location: string) =>
    mocks.startHandler.mockImplementation(async () => new Response(null, { status: 308, headers: { location } }));

  it('an address the site moved stays a panel', async () => {
    redirectTo('/sites/acme/new-guide#install');
    expect((await open(`${APP}/acme/old?embed=panel`)).headers.get('location')).toBe('/sites/acme/new-guide?embed=panel#install');
  });

  it.each(['https://elsewhere.test/page', '//elsewhere.test/page'])('leaves %s as it is', async (location) => {
    redirectTo(location);
    expect((await open(`${APP}/acme/old?embed=panel`)).headers.get('location')).toBe(location);
  });

  it('changes nothing for an ordinary page', async () => {
    redirectTo('/sites/acme/new-guide');
    expect((await open(`${APP}/acme/old`)).headers.get('location')).toBe('/sites/acme/new-guide');
  });

  it('follows the site’s primary domain with the panel’s address', async () => {
    expect((await open(`${APP}/moved/guide?embed=panel`)).headers.get('location')).toBe('https://docs.acme.test/guide?embed=panel');
  });
});

describe('embed.js', () => {
  it.each([`${APP}/moved/guide`, 'https://old.acme.test/guide'])('rechecks the primary domain before redirecting %s', async (url) => {
    expect((await open(url)).status).toBe(301);
    sites.moved = { visibility: 'private', primaryDomain: 'docs.acme.test' };
    expect((await open(url)).headers.get('location')).toBeNull();
  });

  it('rechecks the script after a site becomes private', async () => {
    expect((await script(`${APP}/moved/embed.js`)).body).not.toContain('"linkOnly":true');
    sites.moved = { visibility: 'private' };
    expect((await script(`${APP}/moved/embed.js`)).body).toContain('"linkOnly":true');
  });

  const script = async (url: string, init?: RequestInit) => {
    const response = await server.fetch(new Request(url, init));
    return { response, body: await response.text() };
  };

  it.each([`${APP}/acme/embed.js`, 'https://docs.acme.test/embed.js'])('is a script other websites may load: %s', async (url) => {
    const { response, body } = await script(url);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/javascript; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('public, max-age=300');
    expect(response.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.has('set-cookie')).toBe(false);
    expect(body).not.toContain('__HELP_PANEL_CONFIG__');
    expect(body).not.toContain('linkOnly":true');
    expect(mocks.startHandler).not.toHaveBeenCalled();
  });

  it('answers HEAD without a body', async () => {
    const { response, body } = await script(`${APP}/acme/embed.js`, { method: 'HEAD' });
    expect(response.headers.get('content-type')).toContain('javascript');
    expect(body).toBe('');
  });

  it.each([`${APP}/moved/embed.js`, 'https://old.acme.test/embed.js'])('names the main domain when loaded from another address: %s', async (url) => {
    expect((await script(url)).body).toContain('"base":"https://docs.acme.test"');
  });

  it.each(['off', 'private', 'down', 'nobody'])('only links to the docs when they can’t be framed: %s', async (id) => {
    const { response, body } = await script(`${APP}/${id}/embed.js`);
    expect(body).toContain('"linkOnly":true');
    expect(response.headers.get('cache-control')).toBe('public, max-age=60');
  });

  it('says nothing about a private site’s main domain', async () => {
    sites.private = { visibility: 'private', primaryDomain: 'secret.acme.test' };
    expect((await script(`${APP}/private/embed.js`)).body).not.toContain('secret.acme.test');
  });

  it('isn’t served for the app itself or an unknown domain', async () => {
    for (const url of ['http://localhost:4310/embed.js', 'https://unknown.test/embed.js']) {
      expect((await script(url)).response.headers.get('content-type')).not.toContain('javascript');
    }
  });
});
