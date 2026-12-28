// #956: Organization → Usage & billing, before and after the Cloud-only notices were
// removed. The actual signed-in shell, organization route and Billing page, built
// with Vite; fictional API answers come from request interception. No server, port,
// database or real account is used.
//
// "before" builds the page, the usage model and the changed messages from the base
// commit, "after" from the working tree. Everything else is the working tree in both.
//
//   node .github/assets/usage-billing-notices/capture.mjs [folder for the captures not kept here]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { acquireDevstackLock, hostKey, withLocalOnlyBrowser } from '../../../tests/integration/lib/capture-env.mjs';

const root = resolve(import.meta.dirname, '../../..');
const appDir = resolve(root, 'apps/app');
const appRequire = createRequire(resolve(appDir, 'package.json'));
const fromApp = async (name) => import(pathToFileURL(appRequire.resolve(name)).href);
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const base = git('merge-base', 'HEAD', 'origin/main');
const baseFile = (path) => execFileSync('git', ['show', `${base}:${path}`], { cwd: root, encoding: 'utf8', maxBuffer: 2 ** 26 });
const baseSources = Object.fromEntries(
  [
    'apps/app/src/routes/app/o/$orgSlug/billing.tsx',
    'apps/app/src/features/usage/components/usage-overview.tsx',
    'apps/app/src/features/usage/model/usage.ts',
  ].map((path) => [path, baseFile(path)]),
);
/** The base commit's text for the messages this change removed or reworded, by product key. */
const baseMessages = Object.fromEntries(
  ['en', 'ar'].map((locale) => {
    const messages = JSON.parse(baseFile(`packages/i18n/messages/${locale}.json`));
    return [
      locale,
      {
        'organization.billing.notice.title': messages.organization_billing_notice_title,
        'organization.billing.notice.description': messages.organization_billing_notice_description,
        'settings.usage.plan.free': messages.settings_usage_plan_free,
        'settings.usage.reason.meteringDisabled': messages.settings_usage_reason_meteringDisabled,
      },
    ];
  }),
);
const otherCaptures = process.argv[2];
// Never listened on: every request to it is answered by page.route below.
const origin = 'http://usage-billing.fixture.test';

// A fictional organization.
const names = { latin: 'Acme Docs' };
const id = (n) => `00000000-0000-4000-8000-00000000000${n}`;
const organizations = Object.entries(names).map(([key, name], index) => ({
  key,
  id: id(index + 1),
  label: `<id#${index + 1}>`,
  slug: `org-${key}`,
  name,
  logo: null,
  orgRole: 'owner',
  canCreateWebsite: true,
  sendInvitationEmails: true,
}));
const user = { id: id(9), name: 'Layla Haddad', email: 'layla@example.test', image: null };
const date = '2026-11-12T00:00:00.000Z';

const COUNTED = { published_page: '42', editor_seat: '3', asset_storage_byte: '18874368', custom_domain: '1' };
const METERED = {
  build: '17',
  public_page_view: '1280',
  search_query: '96',
  ai_answer: '12',
  ai_input_token: '48210',
  ai_output_token: '9120',
  embedded_chunk: '310',
  indexed_content_byte: '524288',
};
/** Usage as the server answers it with counting on, and off (apps/server/src/actions/usage.ts). */
const meters = (counting) => [
  ...Object.entries(COUNTED).map(([key, quantity]) => reading(key, quantity)),
  ...Object.entries(METERED).map(([key, quantity]) => reading(key, counting ? quantity : null)),
];
const reading = (key, quantity) => ({
  key,
  unit: key.endsWith('_byte') ? 'byte' : 'count',
  quantity,
  limit: null,
  ratio: null,
  state: quantity === null ? 'unknown' : 'unlimited',
  availability: quantity === null ? 'unavailable' : 'complete',
  unavailableReason: quantity === null ? 'metering_disabled' : null,
});

const answer = (pathname, counting) => {
  const data = (value) => ({ data: value });
  if (pathname === '/api/auth/get-session')
    return {
      session: { id: 'fixture', userId: user.id, expiresAt: '2099-01-01T00:00:00.000Z' },
      user: { ...user, emailVerified: true, createdAt: date, updatedAt: date },
    };
  if (pathname === '/api/app/me/switcher')
    return data({
      organizations: organizations.map((org) => ({ ...org, websiteCount: 0 })),
      recent: [],
      landing: { id: organizations[0].id, slug: organizations[0].slug },
    });
  if (pathname === '/api/app/notifications/unread-count') return data({ count: 3 });
  for (const org of organizations) {
    if (pathname === `/api/app/organizations/by-slug/${org.slug}`) return data({ ...org, administrators: [{ name: user.name }] });
    if (pathname === `/api/app/organizations/${org.id}/usage`)
      return data({
        plan: { key: 'free' },
        period: { start: '2026-12-01T00:00:00.000Z', endExclusive: '2027-01-01T00:00:00.000Z' },
        availability: counting ? 'complete' : 'partial',
        meters: meters(counting),
        websites: [{ projectId: id(5), name: 'Developer docs', meters: meters(counting) }],
        incomplete: !counting,
      });
  }
  return null;
};

const fixture = `
import { setLanguage } from '@nibleaf/i18n/locale-state';
import { QueryClientProvider } from '@tanstack/react-query';
import { createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';
import { CommandPaletteProvider } from '../src/components/app/command-palette';
import { SwitcherProvider } from '../src/components/app/org-switcher/switcher-provider';
import { SkipToContent } from '../src/components/app/skip-to-content';
import { AppProviders } from '../src/components/app-providers';
import { createQueryClient } from '../src/integrations/tanstack-query/query-client';
import { Route as billing } from '../src/routes/app/o/$orgSlug/billing';
import { Route as organization } from '../src/routes/app/o/$orgSlug/route';
import { ProjectProvider } from '../src/stores/active-project';

await setLanguage(new URLSearchParams(location.search).get('locale') === 'ar' ? 'ar' : 'en');
document.documentElement.classList.add('light');
document.documentElement.style.colorScheme = 'light';
const queryClient = createQueryClient();
const routeSession = await (await fetch('/api/auth/get-session')).json();
// The signed-in shell from routes/app/route.tsx, without its server session check.
function Shell() {
  return (
    <AppProviders>
      <div data-dashboard-shell="">
        <SkipToContent />
        <ProjectProvider>
          <SwitcherProvider>
            <CommandPaletteProvider>
              <Outlet />
            </CommandPaletteProvider>
          </SwitcherProvider>
        </ProjectProvider>
      </div>
    </AppProviders>
  );
}
const root = createRootRoute({ component: Outlet });
const app = createRoute({ getParentRoute: () => root, path: '/app', beforeLoad: () => ({ routeSession }), component: Shell });
const organizationRoute = organization.update({ getParentRoute: () => app, path: 'o/$orgSlug' } as never);
const billingRoute = billing.update({ getParentRoute: () => organizationRoute, path: 'billing' } as never);
const router = createRouter({ routeTree: root.addChildren([app.addChildren([organizationRoute.addChildren([billingRoute])])]), context: { queryClient } });
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queryClient}>
    <RouterProvider router={router} />
  </QueryClientProvider>,
);
`;

/** In the page: the text above the first meter, the notices in it, and whether anything spills sideways. */
function measure() {
  const main = document.querySelector('[data-meter]').closest('main') ?? document.body;
  const first = main.querySelector('[data-meter]');
  const above = (element) => element.compareDocumentPosition(first) === Node.DOCUMENT_POSITION_FOLLOWING;
  const heading = main.querySelector('h1');
  return {
    notices: [...main.querySelectorAll('svg')].filter(
      (icon) => above(icon) && heading.compareDocumentPosition(icon) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).length,
    meterBadges: [...new Set([...main.querySelectorAll('[data-meter] [data-slot="status-badge"]')].map((badge) => badge.textContent))],
    clippedBadges: [...main.querySelectorAll('[data-slot="status-badge"]')].filter((badge) => badge.scrollWidth > badge.clientWidth + 1).length,
    cutMeterNames: [...main.querySelectorAll('[data-meter] :is(h3, h4) span')].filter((name) => name.scrollWidth > name.clientWidth).length,
    pageOverflow: document.documentElement.scrollWidth > innerWidth,
    htmlDir: document.documentElement.dir,
    text: main.innerText,
  };
}

const withBaseMessages = (source) => {
  const replaced = source.replace(
    'const activeLocale =',
    () => `const base = (${JSON.stringify(baseMessages)} as Record<string, Record<string, string>>)[locale ?? 'en']?.[key];
  if (base) return base;
  const activeLocale =`,
  );
  assert.notEqual(replaced, source);
  return replaced;
};

const owner = `fix/956-usage-billing-notices ${new Date().toISOString()}`;
const lock = await acquireDevstackLock(owner);
const harness = await mkdtemp(resolve(appDir, '.usage-billing-capture-'));
try {
  await writeFile(
    resolve(harness, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Usage & billing</title></head><body><div id="root"></div><script type="module" src="./main.tsx"></script></body></html>',
  );
  await writeFile(resolve(harness, 'main.tsx'), `import './styles.css';\n${fixture}`);
  await writeFile(resolve(harness, 'styles.css'), '@import "@nibleaf/design-system/globals.css";\n@source "../src";\n');

  const { build } = await fromApp('vite');
  const dists = {};
  for (const phase of ['before', 'after']) {
    dists[phase] = resolve(harness, `dist-${phase}`);
    await build({
      configFile: false,
      root: harness,
      base: '/',
      logLevel: 'error',
      define: { 'import.meta.env.VITE_SITE_BASE_DOMAIN': JSON.stringify('docs.example.test') },
      resolve: { alias: { '@': resolve(appDir, 'src') } },
      plugins: [
        (await fromApp('@vitejs/plugin-react')).default(),
        (await fromApp('@tailwindcss/vite')).default(),
        {
          name: 'usage-billing-capture',
          enforce: 'pre',
          resolveId(source) {
            if (source.startsWith('@nibleaf/')) return appRequire.resolve(source);
          },
          load(file) {
            const path = file.replaceAll('\\', '/');
            if (phase === 'before') {
              const changed = Object.keys(baseSources).find((source) => path.endsWith(`/${source}`));
              if (changed) return baseSources[changed];
              if (path.endsWith('/packages/i18n/src/translate.ts')) return withBaseMessages(readFileSync(file, 'utf8'));
            }
            // Plain Vite has no Start import-protection transform: use the browser halves.
            if (path.endsWith('/src/services/api-origin.ts')) return 'export const apiOrigin = () => window.location.origin;';
            if (path.endsWith('/src/lib/site-origin.ts')) return 'export const customDomainOrigin = () => undefined;';
            if (path.endsWith('/src/functions/site-search.ts'))
              return 'export const searchSiteFn = () => { throw new Error("outside this fixture"); };';
          },
        },
      ],
      build: { outDir: dists[phase], emptyOutDir: true, target: 'esnext' },
    });
  }

  const wide = { width: 1280, height: 900, mobile: false };
  const phone = { width: 390, height: 844, mobile: true };
  const runs = [];
  for (const locale of ['en', 'ar']) {
    for (const phase of ['before', 'after'])
      for (const size of [wide, phone]) runs.push({ phase, locale, size, counting: false, sidebar: true, kept: true });
    for (const size of [wide, phone]) runs.push({ phase: 'after', locale, size, counting: true, sidebar: true, kept: false });
    for (const counting of [true, false]) runs.push({ phase: 'after', locale, size: wide, counting, sidebar: false, kept: false });
  }
  await withLocalOnlyBrowser({ allowedHosts: [hostKey(origin)] }, async ({ browser, attempted }) => {
    const capture = async ({ phase, locale, size, counting, sidebar, kept }) => {
      const context = await browser.newContext({
        viewport: { width: size.width, height: size.height },
        isMobile: size.mobile,
        hasTouch: size.mobile,
        reducedMotion: 'reduce',
        colorScheme: 'light',
        locale,
        timezoneId: 'UTC',
      });
      const page = await context.newPage();
      const pageErrors = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      await page.route(`${origin}/**`, async (route) => {
        const request = route.request();
        const { pathname } = new URL(request.url());
        if (pathname.startsWith('/api/')) {
          const json = request.method() === 'GET' || pathname === '/api/auth/get-session' ? answer(pathname, counting) : null;
          return route.fulfill({ json: json ?? { data: [] } });
        }
        const dist = dists[phase];
        const file = resolve(dist, pathname.startsWith('/assets/') ? `.${pathname}` : 'index.html');
        assert.ok(file.startsWith(`${dist}${sep}`));
        const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
        return route.fulfill({ body: await readFile(file), contentType: types[extname(file)] ?? 'application/octet-stream' });
      });
      await page.goto(`${origin}/app/o/${organizations[0].slug}/billing?locale=${locale}`);
      await page.locator('[data-meter]').first().waitFor({ timeout: 20_000 });
      if (!sidebar) {
        await page.locator('[data-slot="sidebar-trigger"]').first().click();
        await page.locator('[data-slot="sidebar"][data-state="collapsed"]').waitFor({ timeout: 10_000 });
      }
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(400);
      const { text, ...result } = await page.evaluate(measure);
      const name = [phase, locale, size.width, counting ? 'counting-on' : '', sidebar ? '' : 'sidebar-collapsed'].filter(Boolean).join('-');
      const folder = kept ? import.meta.dirname : otherCaptures;
      if (folder) await page.screenshot({ path: resolve(folder, `${name}.png`), animations: 'disabled' });
      await context.close();
      console.log(JSON.stringify({ name, ...result, pageErrors }));
      assert.deepEqual(pageErrors, []);
      assert.equal(result.htmlDir, locale === 'ar' ? 'rtl' : 'ltr');
      if (phase === 'before') return;
      assert.equal(result.notices, 0, name);
      assert.equal(result.clippedBadges, 0, name);
      assert.equal(result.cutMeterNames, 0, name);
      assert.equal(result.pageOverflow, false, name);
      assert.doesNotMatch(text, /Nibleaf Cloud|beta|server|تجريبي|بيتا|خادم/i, name);
    };
    // Four pages at a time: quick, without crowding the machine.
    for (let i = 0; i < runs.length; i += 4) await Promise.all(runs.slice(i, i + 4).map(capture));
    assert.equal(attempted.length, 0);
  });
} finally {
  assert.ok(harness.startsWith(`${appDir}${sep}`));
  await rm(harness, { recursive: true, force: true });
  await lock.release();
}
