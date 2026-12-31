// Isolated fixture of Site settings → Import: the real page component with the
// real design system, EN/AR catalogs and queries, for a fictional site. Every
// request is answered by interception on the fixture origin. Not the signed-in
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
const origin = 'http://import.fixture.test';
const revision = '1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d';
const report = {
  version: 1,
  provider: 'gitbook',
  createdAt: '2026-12-29T09:00:00.000Z',
  source: { repo: 'acme/handbook', ref: 'main', revision },
  target: { language: 'en', replaceExisting: false },
  guard: { revision, draft: 'draft-1', language: 'language-1', options: 'options-1' },
  importable: true,
  blockers: [],
  pages: [{ source: 'intro.md', title: 'Intro', plannedPath: '/intro', path: '/intro', status: 'changed', editedAt: '2026-12-18T09:00:00.000Z' }],
  ...Object.fromEntries(['removed', 'redirects', 'images', 'links', 'anchors', 'blocks', 'skipped', 'untranslated'].map((key) => [key, []])),
};
// [file name, source, the site already has pages, width]
const shots = [
  ['mintlify-new-site', 'mintlify', false, 1280],
  ['mintlify-existing-pages', 'mintlify', true, 1280],
  ['mintlify-existing-pages', 'mintlify', true, 390],
  ['gitbook-preview-existing-pages', 'gitbook', true, 1280],
  ['ghost-existing-pages', 'ghost', true, 1280],
  ['git', 'git', true, 1280],
];

let harness;
try {
  harness = await mkdtemp(resolve(app, '.import-capture-'));
  await writeFile(
    resolve(harness, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body class="bg-background"><div id="root"></div><script type="module" src="/main.tsx"></script></body></html>',
  );
  await writeFile(
    resolve(harness, 'styles.css'),
    '@import "@nibleaf/design-system/globals.css";\n@source "./";\n@source "../src/features/site-import";\n@source "../src/components";\n@source "../../../packages/design-system/src";\n',
  );
  await writeFile(
    resolve(harness, 'main.tsx'),
    `
import './styles.css';
import { setLanguage } from '@nibleaf/i18n/locale-state';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import { ImportTab } from '@/components/settings/import-tab';

await setLanguage(new URLSearchParams(location.search).get('locale') === 'ar' ? 'ar' : 'en');
document.documentElement.classList.add('light');
const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false }, mutations: { retry: false } } });
const rootRoute = createRootRoute({
  component: () => <main className="mx-auto w-full max-w-4xl px-5 py-7 text-foreground sm:px-8"><ImportTab projectId="site-1" /></main>,
});
const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory() });
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}><RouterProvider router={router as never} /></QueryClientProvider>,
);
`,
  );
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
        resolveId: (id) => (id.replaceAll('\\', '/').endsWith('/api-origin') ? '\0api-origin' : undefined),
        load: (id) => (id === '\0api-origin' ? 'export const apiOrigin = () => window.location.origin;' : undefined),
      },
      (await fromApp('@vitejs/plugin-react')).default(),
      (await fromApp('@tailwindcss/vite')).default(),
    ],
    build: { outDir: resolve(harness, 'dist'), target: 'esnext' },
  });
  const dist = resolve(harness, 'dist');
  const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2' };

  await withLocalOnlyBrowser({ allowedHosts: [hostKey(origin)] }, async ({ browser, attempted }) => {
    for (const locale of ['en', 'ar'])
      for (const [name, source, hasRealContent, width] of shots) {
        const text = (key) => catalogs[locale][key];
        const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: 'light', locale, reducedMotion: 'reduce' });
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await page.route(`${origin}/**`, async (route) => {
          const { pathname } = new URL(route.request().url());
          const call = `${route.request().method()} ${pathname}`;
          const json = (data) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data }) });
          if (call === 'GET /api/app/projects/site-1/deployments/changes') return json({ hasRealContent });
          if (call === 'POST /api/app/projects/site-1/settings/import/gitbook/rehearsal') return json(report);
          if (call === 'GET /api/auth/get-session') return route.fulfill({ contentType: 'application/json', body: 'null' });
          assert.ok(!pathname.startsWith('/api/'), `unexpected API call ${call}`);
          const file = resolve(dist, pathname.startsWith('/assets/') ? `.${pathname}` : 'index.html');
          assert.ok(file.startsWith(`${dist}${sep}`));
          await route.fulfill({ body: await readFile(file), contentType: mime[extname(file)] ?? 'application/octet-stream' });
        });
        await page.goto(`${origin}/?locale=${locale}`);
        await page.getByRole('radio', { name: text(`settings_import_${source}_title`), exact: true }).click();
        const existing = page.getByText(text('settings_import_existingpages'));
        if (hasRealContent && source !== 'git') await existing.waitFor();
        else assert.equal(await existing.count(), 0);
        if (source === 'gitbook') {
          await page.locator('#import-repo').fill('acme/handbook');
          await page.getByRole('button', { name: text('settings_import_rehearsal_run'), exact: true }).click();
          await page.locator('[data-slot="import-rehearsal"]').waitFor();
        }
        assert.equal(await page.evaluate(() => document.documentElement.dir || 'ltr'), locale === 'ar' ? 'rtl' : 'ltr');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${name} overflows`);
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: resolve(import.meta.dirname, `${name}-${locale}-${width}.png`), fullPage: true, animations: 'disabled' });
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
