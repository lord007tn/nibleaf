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
const origin = process.argv[2] ?? 'http://127.0.0.1:3000';
const LISTED = "frame-ancestors 'self' https://app.example.com http://localhost:4320";

/** Node's client, because fetch can't set `Host`. */
const get = (path, { method = 'GET', headers = {} } = {}) =>
  new Promise((resolve, reject) => {
    const req = request(new URL(path, origin), { method, headers: { accept: 'text/html', ...headers } }, (res) => {
      res.resume();
      res.on('end', () => resolve({ headers: res.headers, status: res.statusCode }));
    });
    req.setTimeout(30_000, () => req.destroy(new Error(`Frame header check timed out on ${path}`)));
    req.on('error', reject);
    req.end();
  });
const ancestors = (response) => response.headers['content-security-policy']?.split('; ').find((directive) => directive.startsWith('frame-ancestors'));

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

  const blocked = [
    '/sites/preview-help',
    '/sites/preview-help?embed=1',
    '/sites/preview-harbor?embed=panel',
    '/sites/preview-private?embed=panel',
    '/sites/missing-site?embed=panel',
    '/sign-in?embed=panel',
    '/app?embed=panel',
    '/pricing?embed=panel',
    '/?embed=panel',
  ];
  for (const path of blocked) {
    const response = await get(path);
    assert.equal(response.headers['x-frame-options'], 'SAMEORIGIN', `${path} answered ${response.status}`);
    if (response.headers['content-type']?.includes('text/html')) assert.equal(ancestors(response), "frame-ancestors 'self'", path);
  }
  // Answered without the server entry: files, and the API and OAuth proxies.
  for (const path of ['/favicon.svg', '/site.webmanifest', '/brand/missing', '/api/anything', '/.well-known/oauth-protected-resource', '/health']) {
    const response = await get(path, { headers: { accept: '*/*' } });
    assert.ok(response.headers['x-frame-options'], `${path} answered ${response.status} without X-Frame-Options`);
  }

  for (const method of ['GET', 'HEAD']) {
    const panel = await get('/sites/preview-help?embed=panel', { method });
    assert.equal(panel.status, 200, `${method} panel`);
    assert.equal(panel.headers['x-frame-options'], undefined, `${method} panel`);
    assert.equal(ancestors(panel), LISTED, `${method} panel`);
    assert.equal(panel.headers['x-robots-tag'], 'noindex', `${method} panel`);
  }
  const script = await get('/sites/preview-help/embed.js', { headers: { accept: '*/*' } });
  assert.equal(script.status, 200);
  assert.match(script.headers['content-type'] ?? '', /javascript/);
  assert.equal(script.headers['cross-origin-resource-policy'], 'cross-origin');
  console.log(`Frame headers: ${blocked.length} pages refuse framing; the help panel allows only its listed websites.`);
} finally {
  mock.kill();
}
