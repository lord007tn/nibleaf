import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { request } from 'node:http';
import { fileURLToPath } from 'node:url';

// Run against the built app in CI. Nitro's route rules can write over the
// headers the server entry chose, so only a real response shows which
// `X-Frame-Options` a page carries. Every page must refuse to be framed, except
// a help panel address of a site whose Admin listed the websites that may.
// The site API is the dependency-free mock, on the port the build proxies to.
//
// Each expected page names the status it answers with and the route the app
// rendered, read from the HTML. So a "Not found" page that happens to refuse
// framing can't pass as the sign-in page.
// The app must know its own port (`PORT`): it reads the site API through itself.
const origin = process.argv[2] ?? 'http://127.0.0.1:3000';
const APP_HOST = 'nibleaf.com';
const CUSTOM_HOST = 'help.localhost';
const REFUSED = "frame-ancestors 'self'";
const LISTED = `${REFUSED} https://app.example.com http://localhost:4320`;

/** Node's client, because fetch can't set `Host` and rewrites a path before it sends it. */
const get = (path, { method = 'GET', host = APP_HOST, accept = 'text/html' } = {}) =>
  new Promise((resolve, reject) => {
    const { hostname, port } = new URL(origin);
    const req = request({ hostname, port, path, method, headers: { host, accept } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => resolve({ body, headers: res.headers, status: res.statusCode }));
    });
    req.setTimeout(30_000, () => req.destroy(new Error(`Frame header check timed out on ${path}`)));
    req.on('error', reject);
    req.end();
  });
const ancestors = ({ headers }) => headers['content-security-policy']?.split('; ').find((directive) => directive.startsWith('frame-ancestors'));
const isHtml = ({ headers }) => headers['content-type']?.includes('text/html') ?? false;
/** The routes the router matched, outermost first, as it wrote them for hydration (`i:"#sites#$projectId…"`). */
const renderedRoutes = ({ body }) => [...body.matchAll(/\bi:"((?:#|__root__)[^"\\]*)/g)].map(([, id]) => id.replaceAll('#', '/'));

const SITE = '/sites/$projectId';
const failures = [];
let checked = 0;
/** One request and everything expected of its answer. All of them run, so one report shows every wrong page. */
const check = async (path, { status = 200, route, location, frame = REFUSED, html = Boolean(route), ...options }) => {
  const label = `${options.method ?? 'GET'} ${options.host ?? APP_HOST}${path}`;
  try {
    const response = await get(path, options);
    const seen = `${response.status} ${response.headers['content-type'] ?? 'no type'} ${response.headers.location ?? ''}`;
    assert.ok([status].flat().includes(response.status), `status: ${seen}`);
    if (location) assert.match(response.headers.location ?? '', location, `redirect: ${seen}`);
    if (html) assert.ok(isHtml(response), `not a page: ${seen}`);
    if (route) {
      const routes = renderedRoutes(response);
      assert.ok(routes.at(-1)?.startsWith(route), `rendered ${JSON.stringify(routes)} instead of ${route}`);
    }
    assert.equal(response.headers['x-frame-options'], frame === LISTED ? undefined : 'SAMEORIGIN', `X-Frame-Options: ${seen}`);
    if (isHtml(response)) assert.equal(ancestors(response), frame);
    if (frame === LISTED) assert.equal(response.headers['x-robots-tag'], 'noindex');
    checked += 1;
  } catch (error) {
    failures.push(`${label}\n    ${error.message.split('\n').join('\n    ')}`);
  }
};

const mock = spawn(process.execPath, [fileURLToPath(new URL('../../../scripts/site-preview-mock.mjs', import.meta.url)), '--port', '4311'], {
  stdio: ['ignore', 'pipe', 'inherit'],
});
try {
  await Promise.race([
    once(mock.stdout, 'data'),
    once(mock, 'exit').then(() => {
      throw new Error('The site API mock did not start; is port 4311 in use?');
    }),
  ]);

  // Where a click must never land in someone else's page. The dashboard's own
  // pages need a session, which needs the database: signed out, they redirect.
  for (const query of ['', '?embed=panel']) {
    await check(`/sign-in${query}`, { route: '/(auth)/sign-in' });
    await check(`/sign-up${query}`, { route: '/(auth)/sign-up' });
    await check(`/forgot-password${query}`, { route: '/(auth)/forgot-password' });
    await check(`/reset-password${query}`, { route: '/(auth)/reset-password' });
    await check(`/verify-email${query}`, { route: '/(auth)/verify-email' });
    await check(`/accept-invite/some-id${query}`, { route: '/accept-invite/$invitationId' });
    await check(`/join/some-token${query}`, { route: '/join/$token' });
    await check(`/oauth/consent${query}`, { route: '/oauth/consent' });
    await check(`/oauth/project${query}`, { route: '/oauth/project' });
    await check(`/git-preview/some-token${query}`, { status: [200, 500], route: '/git-preview/$token' });
    for (const path of ['/app', '/app/projects/some-id/settings', '/app/o/some-team', '/welcome/name']) {
      await check(`${path}${query}`, { status: [302, 307], location: /^\/sign-in\b/ });
    }
    await check(`/${query}`, { html: true });
    await check(`/pricing${query}`, { html: true });
    await check(`/no-such-page${query}`, { status: 404, html: true });
  }

  // The docs outside panel mode, and every address that only resembles a panel's.
  const page = { route: SITE };
  await check('/sites/preview-help', page);
  await check('/sites/preview-help?EMBED=panel', page);
  // The router drops a value it doesn't know, and so never turns one into a panel's address.
  for (const query of ['embed=1', 'embed=PANEL', 'embed=panel&embed=panel', 'embed=panel&embed=1', 'embed']) {
    await check(`/sites/preview-help?${query}`, { status: 307, location: /^\/sites\/preview-help$/ });
  }
  await check('/sites/preview-harbor?embed=panel', page);
  await check('/sites/preview-private?embed=panel', page);
  await check('/sites/missing-site?embed=panel', { route: SITE, status: [200, 404] });
  await check('/sites/preview-help/mock-500?embed=panel', { status: 500, html: true });
  await check('/sites/preview-help?embed=panel', { method: 'POST', status: [200, 404, 405] });
  await check('/sites/preview-help/%2e%2e/%2e%2e/sign-in?embed=panel', { route: '/(auth)/sign-in' });
  await check('/', { host: CUSTOM_HOST, route: SITE });
  await check('/no-such-page', { host: CUSTOM_HOST, route: SITE, status: 404 });
  await check('/sites/preview-help?embed=panel', { host: CUSTOM_HOST, status: [200, 404], html: true });
  // Redirects, and answers that aren't pages.
  await check('/sites/preview-help/?embed=panel', { status: 308, location: /\/sites\/preview-help\?embed=panel$/ });
  await check('/sites/help-docs?embed=panel', { status: 301, location: /^\/sites\/preview-help\?embed=panel$/ });
  await check('/sites/preview-help-moved?embed=panel', { status: 301, location: /^https:\/\/help\.localhost\/\?embed=panel$/ });
  await check('/sites/preview-help/to-sign-in?embed=panel', { status: 308, location: /\/sign-in/ });
  await check('/_serverFn/some-id', { status: [400, 403, 404, 405, 500] });
  await check('/?embed=panel', { host: 'unknown.localhost', status: 404 });

  // Answered without the server entry: files, and the API and OAuth proxies.
  for (const path of ['/favicon.svg', '/site.webmanifest', '/brand/missing', '/api/anything', '/.well-known/oauth-protected-resource', '/health']) {
    const response = await get(path, { accept: '*/*' });
    if (!response.headers['x-frame-options']) failures.push(`${path} answered ${response.status} without X-Frame-Options`);
  }
  // Never HTML, so nothing to frame, but it must not become a page either.
  const malformed = await get('/sites/preview-help/%E0%A4%A?embed=panel');
  if (malformed.status !== 400 || isHtml(malformed)) failures.push(`A malformed address answered ${malformed.status}`);

  // The panel itself: the only pages another website may frame.
  const panel = { frame: LISTED, route: SITE };
  await check('/sites/preview-help?embed=panel', panel);
  await check('/sites/preview-help?embed=panel', { ...panel, route: undefined, html: true, method: 'HEAD' });
  await check('/sites/preview-help?embed=%70anel', panel);
  await check('/sites/preview-help/no-such-page?embed=panel', { ...panel, status: 404 });
  // An encoded slash stays inside the site's own address.
  await check('/sites/preview-help/..%2f..%2fsign-in?embed=panel', { ...panel, status: 404 });
  await check('/?embed=panel', { ...panel, host: CUSTOM_HOST });
  await check('/sign-in?embed=panel', { ...panel, host: CUSTOM_HOST, status: 404 });

  const script = await get('/sites/preview-help/embed.js', { accept: '*/*' });
  assert.equal(script.status, 200);
  assert.match(script.headers['content-type'] ?? '', /javascript/);
  assert.equal(script.headers['cross-origin-resource-policy'], 'cross-origin');
  assert.match(script.body, /attachShadow/);
} finally {
  mock.kill();
}
if (failures.length) {
  console.error(`Frame headers: ${failures.length} wrong, ${checked} right.\n\n${failures.join('\n')}`);
  process.exit(1);
}
console.log(`Frame headers: ${checked} answers are right; only the help panel lets its listed websites frame it.`);
