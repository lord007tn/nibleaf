// Isolated component fixture of Site settings → Visibility & access: the real
// section (features/reader-access) with the real design system, EN/AR catalogs,
// queries and mutations, for a fictional site. Every request is answered by
// interception on the fixture origin; admin status is stubbed. Not the signed-in
// dashboard and not production. No server starts.
//
// Run it while holding the repository's heavy-step lock; it takes no lock itself.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { hostKey, withLocalOnlyBrowser } from '../../../tests/integration/lib/capture-env.mjs';

const root = resolve(import.meta.dirname, '../../..');
const app = resolve(root, 'apps/app');
const require = createRequire(resolve(app, 'package.json'));
const fromApp = async (name) => import(pathToFileURL(require.resolve(name)).href);
const catalog = async (locale) => JSON.parse(await readFile(resolve(root, `packages/i18n/messages/${locale}.json`), 'utf8'));
const catalogs = { en: await catalog('en'), ar: await catalog('ar') };
const origin = 'http://readers.fixture.test';
const at = '2026-12-28T10:00:00.000Z';

const audience = { id: 'audience-1', name: 'Customers' };
const siteData = () => ({
  accessMode: 'READERS',
  readerEmailDomains: ['partner.example'],
  readerAccessRequests: true,
  accessRequests: [],
  readers: ['Ana', 'Sam', 'Lee'].map((name, index) => ({
    id: `reader-${index}`,
    email: `${name.toLowerCase()}@example.com`,
    name,
    status: name === 'Lee' ? 'REVOKED' : 'ACTIVE',
    createdAt: at,
    activatedAt: at,
    revokedAt: name === 'Lee' ? at : null,
    lastSeenAt: at,
    audiences: [{ audience }],
    _count: { sessions: 1 },
  })),
  audiences: [{ ...audience, grants: [{ pageId: 'page-1' }], _count: { readers: 3 } }],
  jwt: {
    enabled: true,
    issuer: 'https://portal.example.com',
    audience: 'docs',
    jwksUrl: 'https://portal.example.com/jwks.json',
    publicJwks: null,
    groupsClaim: 'groups',
    claimMapping: { customer: 'audience-1' },
    sessionTtlMinutes: 480,
    maxTokenAgeSeconds: 300,
    clockToleranceSecs: 30,
  },
  audit: [{ id: 'a1', action: 'READER_REVOKED', createdAt: at }],
  restorableEmergency: null,
});

let harness;
try {
  harness = await mkdtemp(resolve(app, '.readers-capture-'));
  await writeFile(
    resolve(harness, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body class="bg-background"><div id="root"></div><script type="module" src="/main.tsx"></script></body></html>',
  );
  await writeFile(
    resolve(harness, 'styles.css'),
    '@import "@nibleaf/design-system/globals.css";\n@source "./";\n@source "../src/features/reader-access";\n@source "../src/components";\n@source "../src/lib/forms";\n@source "../../../packages/design-system/src";\n',
  );
  await writeFile(
    resolve(harness, 'main.tsx'),
    `
import './styles.css';
import { ConfirmProvider } from '@nibleaf/design-system/components/ui/confirm';
import { Toaster } from '@nibleaf/design-system/components/ui/sonner';
import { setLanguage } from '@nibleaf/i18n/locale-state';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot } from 'react-dom/client';
import { ReaderAccessSettings } from '@/features/reader-access/components/reader-access-settings';

await setLanguage(new URLSearchParams(location.search).get('locale') === 'ar' ? 'ar' : 'en');
document.documentElement.classList.add('light');
const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false }, mutations: { retry: false } } });
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}>
    <ConfirmProvider>
      <main className="mx-auto w-full max-w-4xl px-5 py-7 text-foreground sm:px-8"><ReaderAccessSettings project={{ id: 'site-1' } as never} /></main>
    </ConfirmProvider>
    <Toaster theme="light" />
  </QueryClientProvider>,
);
`,
  );
  const stubs = {
    '/hooks/use-project-admin-status': "export const useProjectAdminStatus = () => ({ status: 'admin', edit: 'edit' });",
    '/api-origin': 'export const apiOrigin = () => window.location.origin;',
  };
  const { build } = await fromApp('vite');
  await build({
    configFile: false,
    root: harness,
    logLevel: 'error',
    resolve: { alias: [{ find: /^@\//, replacement: `${resolve(app, 'src')}/` }] },
    plugins: [
      {
        name: 'stubs',
        enforce: 'pre',
        // Matched by ending: the @/ alias has already made the import a full path.
        resolveId: (id) => {
          const stub = Object.keys(stubs).find((ending) => id.replaceAll('\\', '/').endsWith(ending));
          return stub ? `\0${stub}` : undefined;
        },
        load: (id) => (id.startsWith('\0') ? stubs[id.slice(1)] : undefined),
      },
      (await fromApp('@vitejs/plugin-react')).default(),
      (await fromApp('@tailwindcss/vite')).default(),
    ],
    build: { outDir: resolve(harness, 'dist'), target: 'esnext' },
  });
  const dist = resolve(harness, 'dist');
  const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2' };

  const open = async (context, locale) => {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    let data = siteData();
    const base = '/api/app/projects/site-1/reader-access';
    await page.route(`${origin}/**`, async (route) => {
      const { pathname } = new URL(route.request().url());
      const call = `${route.request().method()} ${pathname}`;
      const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      if (call === `GET ${base}`) return json({ data });
      if (call === 'GET /api/auth/get-session') return json(null);
      if (call === 'GET /api/app/projects/site-1/pages') return json({ data: [] });
      if (call === `POST ${base}/jwt/test`)
        return json({ error: { code: 'http:bad_request', message: 'refused', details: { reason: 'jwt_no_audience' } } }, 400);
      if (call === `POST ${base}/emergency-revoke`) {
        const now = new Date().toISOString();
        const metadata = { readers: 2, emailDomains: data.readerEmailDomains, accessRequestsDisabled: true, jwtDisabled: true };
        data = {
          ...data,
          readerEmailDomains: [],
          readerAccessRequests: false,
          jwt: { ...data.jwt, enabled: false },
          readers: data.readers.map((reader) => (reader.revokedAt ? reader : { ...reader, status: 'REVOKED', revokedAt: now })),
          audit: [{ id: 'a2', action: 'EMERGENCY_REVOKE', createdAt: now, metadata }, ...data.audit],
          restorableEmergency: { id: 'a2', createdAt: now, readers: 2 },
        };
        return json({ data: metadata });
      }
      assert.ok(!pathname.startsWith('/api/'), `unexpected API call ${call}`);
      const file = resolve(dist, pathname.startsWith('/assets/') ? `.${pathname}` : 'index.html');
      assert.ok(file.startsWith(`${dist}${sep}`));
      await route.fulfill({ body: await readFile(file), contentType: mime[extname(file)] ?? 'application/octet-stream' });
    });
    await page.goto(`${origin}/?locale=${locale}`);
    const text = (key) => catalogs[locale][key];
    await page.getByRole('button', { name: text('settings_visibility_advanced_title') }).click();
    await page.evaluate(() => document.fonts.ready);
    return { page, errors, text };
  };

  await withLocalOnlyBrowser({ allowedHosts: [hostKey(origin)] }, async ({ browser, attempted }) => {
    for (const locale of ['en', 'ar'])
      for (const width of [1440, 390]) {
        const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce', colorScheme: 'light' });
        const { page, errors, text } = await open(context, locale);
        const button = (key) => page.getByRole('button', { name: text(key), exact: true });
        const shot = async (scene, fullPage = false) => {
          await page.waitForTimeout(400);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${scene} overflows`);
          await page.screenshot({ path: resolve(import.meta.dirname, `${scene}-${locale}-${width}.png`), fullPage, animations: 'disabled' });
        };
        await page.locator('[name="reader-jwt-test-token"]').fill('header.payload.signature');
        await button('settings_authentication_reader_jwttest').click();
        await page.getByText(text('settings_authentication_reader_jwtnoaudience')).waitFor();
        await shot('token-refused');
        const emergency = button('settings_authentication_reader_emergencyaction');
        await emergency.click();
        await page.getByText(text('settings_authentication_reader_emergencyconfirm')).waitFor();
        await shot('confirm');
        await page.locator('[data-slot="action-dialog"] button[type="submit"]').click();
        await button('settings_authentication_reader_restoreemergencyaction').waitFor();
        await page.locator('[data-slot="action-dialog"]').waitFor({ state: 'detached' });
        await emergency.scrollIntoViewIfNeeded();
        await shot('after', true);
        await button('settings_authentication_reader_restoreemergencyaction').click();
        await shot('restore');
        assert.deepEqual(errors, []);
        await context.close();
      }
    assert.equal(attempted.length, 0);
    console.log(`captured; outside requests attempted: ${attempted.length}`);
  });
} finally {
  if (harness) {
    assert.ok(harness.startsWith(`${app}${sep}`));
    await rm(harness, { recursive: true, force: true });
  }
}
