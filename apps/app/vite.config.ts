import { readFileSync } from 'node:fs';
import { paraglideVitePlugin } from '@inlang/paraglide-js';
import mdx from '@mdx-js/rollup';
import { filterForwardingHeaders, trustedProxyAddresses } from '@nibleaf/shared/trusted-proxy';
import { createEnv } from '@t3-oss/env-core';
import tailwindcss from '@tailwindcss/vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import viteReact from '@vitejs/plugin-react';
import { nitro } from 'nitro/vite';
import remarkFrontmatter from 'remark-frontmatter';
import remarkGfm from 'remark-gfm';
import remarkMdxFrontmatter from 'remark-mdx-frontmatter';
import type { ProxyOptions } from 'vite';
import { defaultClientConditions, defineConfig, loadEnv } from 'vite';
import { z } from 'zod';
import { bundleAnalysisPlugin } from './scripts/bundle-analysis-plugin.ts';
import { dashboardCatalogPlugin } from './scripts/dashboard-catalog-plugin.ts';
import { DASHBOARD_PRELOADS_CACHE_CONTROL, dashboardPreloadPlugin } from './scripts/dashboard-preload-plugin.ts';
import { readerIconGroups } from './scripts/reader-icons.ts';
import { frameGuardRules } from './scripts/security-route-rules.ts';

// Baseline browser hardening for every dashboard, marketing, and published-site
// response. The custom server entry adds the per-response nonce-based CSP to
// HTML after TanStack Start has created its streaming response.
/** OAuth discovery documents MCP clients fetch from the dashboard origin
 *  (RFC 9728 protected resource, RFC 8414 / OpenID metadata). The API serves
 *  them at its root; see apps/server/src/modules/mcp/oauth-discovery.ts. */
const OAUTH_DISCOVERY_PREFIXES = [
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-authorization-server',
  '/.well-known/openid-configuration',
] as const;

const SECURITY_HEADERS = {
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
  'X-Content-Type-Options': 'nosniff',
};

/** Rules set further down add to these. Pages aren't here: see frameGuardRules. */
const FRAME_GUARD_RULES = frameGuardRules(new URL('./public/', import.meta.url), [
  '/assets/**',
  '/api/**',
  '/health',
  '/dashboard-preloads.json',
  ...OAUTH_DISCOVERY_PREFIXES.flatMap((prefix) => [prefix, `${prefix}/**`]),
]);

/** Message files only the published reader's lazily loaded search dialog, article
 * renderer, AI chat panel, private-site screen, page actions and help panel import, read from those
 * translators' own imports so the list can't drift (packages/i18n/src/site-search.ts,
 * site-content.ts, site-chat.ts, site-access.ts, site-page-actions.ts and site-help-panel.ts). Outside the
 * shared public-site-i18n group they load with their own chunks, not every route's. */
const LAZY_SITE_MESSAGES = new RegExp(
  `/paraglide/messages/site_(?:${['site-search.ts', 'site-content.ts', 'site-chat.ts', 'site-access.ts', 'site-page-actions.ts', 'site-help-panel.ts']
    .flatMap((file) =>
      [...readFileSync(new URL(`../../packages/i18n/src/${file}`, import.meta.url), 'utf8').matchAll(/paraglide\/messages\/site_(\w+)\.js/g)].map(
        (match) => match[1],
      ),
    )
    .join('|')})\\.js$`,
);

/** Routes a published docs page renders: the root layout and the reader under
 *  `/sites/`. Every other route (dashboard, sign-in, marketing, blog, legal,
 *  tools, invites, previews) loads its loader with its route. */
const READER_ROUTE = /^(?:__root__$|\/sites(?:\/|$))/;
/** The router's default groupings (component, errorComponent, notFoundComponent;
 *  pendingComponent stays eager so a pending UI can show at once), plus the
 *  loader in its own lazy chunk. */
const LAZY_LOADER_GROUPINGS = [['loader'], ['component'], ['errorComponent'], ['notFoundComponent']] satisfies Array<
  Array<'loader' | 'component' | 'errorComponent' | 'notFoundComponent'>
>;

export default defineConfig(({ mode }) => {
  const configEnv = createEnv({
    server: { TRUSTED_PROXY_ADDRESSES: trustedProxyAddresses, VITE_API_URL: z.url().default('http://localhost:4311') },
    runtimeEnv: loadEnv(mode, process.cwd(), ''),
    emptyStringAsUndefined: true,
  });
  const apiTarget = configEnv.VITE_API_URL;
  const devProxy: ProxyOptions = {
    target: apiTarget,
    changeOrigin: true,
    bypass(req) {
      filterForwardingHeaders(
        {
          set: (name, value) => {
            req.headers[name] = value;
          },
          has: (name) => Object.hasOwn(req.headers, name),
          delete: (name) => {
            delete req.headers[name];
          },
        },
        req.socket.remoteAddress ?? null,
        configEnv.TRUSTED_PROXY_ADDRESSES,
      );
    },
  };
  const dashboardPreload = dashboardPreloadPlugin();
  return {
    // Keep the manual i18n groups in the browser bundle. Nitro's generated
    // service namespace must stay in one SSR chunk: Rolldown otherwise splits
    // the TanStack Start entry across a cycle and leaves an invalid
    // `ssr_exports` re-export that fails only when the production server starts.
    environments: {
      client: {
        resolve: { conditions: ['nibleaf-dashboard', ...defaultClientConditions] },
        build: {
          // Dashboard routes keep their preload lists out of the router's eager chunk
          // (the one published docs load); see scripts/dashboard-preload-plugin.ts.
          modulePreload: { resolveDependencies: dashboardPreload.resolveDependencies },
          rolldownOptions: {
            output: {
              codeSplitting: {
                groups: [
                  {
                    name: 'marketing-faqs',
                    priority: 100,
                    minSize: 0,
                    test: (id) => /\/apps\/app\/src\/lib\/marketing-faqs\.ts$/.test(id.replaceAll('\\', '/')),
                  },
                  {
                    name: 'public-site-i18n',
                    // Messages of the lazily loaded search dialog and article renderer load
                    // with those chunks instead of every published page's first load.
                    test: (id) => {
                      const path = id.replaceAll('\\', '/');
                      return /\/packages\/i18n\/src\/paraglide\/messages\/site_/.test(path) && !LAZY_SITE_MESSAGES.test(path);
                    },
                  },
                  {
                    // Small modules every page needs (button, icon factory, brand mark, a few
                    // Base UI hooks, the standalone translator). Without a group Rolldown splits
                    // each into its own chunk once the dashboard shell shares them, and eight
                    // tiny files gzip ~4 KiB worse than one for every published docs page.
                    name: 'shell-ui',
                    priority: 50,
                    minSize: 0,
                    test: (id) =>
                      /\/(?:packages\/design-system\/src\/(?:components\/ui\/button|brand\/)|node_modules\/lucide-react\/dist\/esm\/(?:createLucideIcon|Icon|defaultAttributes|shared\/)|node_modules\/@base-ui\/(?:utils\/(?:useOpenChangeComplete|useValueChanged|useTimeout)|react\/direction-provider\/DirectionContext)|packages\/i18n\/src\/standalone\.ts$)/.test(
                        id.replaceAll('\\', '/'),
                      ),
                  },
                  // The icons a docs page renders, in two chunks instead of ~45 one-icon files
                  // (scripts/reader-icons.ts).
                  ...readerIconGroups(import.meta.dirname),
                  {
                    name: 'standalone-i18n',
                    test: (id) =>
                      /\/packages\/i18n\/src\/paraglide\/messages\/(?:common_loading|error_(?:backhome|badge|title|tryagain|unexpected)|notfound_(?:backhome|badge|body|title))\.js$/.test(
                        id.replaceAll('\\', '/'),
                      ),
                  },
                ],
              },
            },
          },
        },
      },
      ssr: {
        build: {
          rolldownOptions: {
            output: { codeSplitting: false },
          },
        },
      },
    },
    resolve: { tsconfigPaths: true },
    define: {
      'import.meta.env.NIBLEAF_REVISION': JSON.stringify(process.env.NIBLEAF_REVISION ?? ''),
      __MARKETING_BUILD__: JSON.stringify({
        year: new Date().getUTCFullYear(),
        stars: z.coerce.number().int().nonnegative().default(0).parse(process.env.MARKETING_GITHUB_STARS),
      }),
    },
    server: {
      port: 4310,
      // Vite's static middleware claims unknown dotted paths before Nitro in
      // development. Route imported media directly to the API at that layer.
      proxy: {
        '/api/public/git/previews': devProxy,
        '/api/public/assets': devProxy,
        ...Object.fromEntries(OAUTH_DISCOVERY_PREFIXES.map((prefix) => [prefix, devProxy])),
      },
    },
    plugins: [
      dashboardCatalogPlugin(),
      paraglideVitePlugin({
        project: '../../packages/i18n/project.inlang',
        outdir: '../../packages/i18n/src/paraglide',
        emitTsDeclarations: true,
        // site.ts and standalone.ts intentionally import per-message modules
        // for public-site tree shaking. Pin this in development too: Paraglide
        // otherwise defaults to locale modules and deletes those imports.
        outputStructure: 'message-modules',
        strategy: ['cookie', 'preferredLanguage', 'baseLocale'],
        cookieName: 'NIBLEAF_LOCALE',
      }),
      bundleAnalysisPlugin(),
      dashboardPreload.plugin,
      // Blog articles (src/content/**). `enforce: 'pre'` so .mdx compiles before the
      // React plugin sees it. remark-mdx-frontmatter turns the YAML block into an
      // `export const frontmatter` for the article module. Production metadata
      // comes from the lightweight manifest; a test deep-compares it to every MDX
      // frontmatter block so bodies never enter the homepage bundle.
      { enforce: 'pre', ...mdx({ remarkPlugins: [remarkFrontmatter, [remarkMdxFrontmatter, { name: 'frontmatter' }], remarkGfm] }) },
      tailwindcss(),
      // Same-origin /api proxy: the browser only talks to the dashboard origin, so
      // better-auth session cookies stay first-party. All /api/** → the Nibleaf API.
      // Custom-domain serving is handled in src/server.ts (request URL rewrite).
      nitro({
        plugins: ['./src/lib/trusted-proxy.server.ts'],
        // Files under /assets/ are served before any route; this answers the rest
        // with a 404 that is never cached (see the handler for why it throws).
        handlers: [{ route: '/assets/**', handler: './src/lib/asset-not-found.server.ts' }],
        routeRules: {
          '/**': { headers: SECURITY_HEADERS },
          ...FRAME_GUARD_RULES,
          // Marks static build output for the custom-domain edge, which shares one
          // cache entry per content-hashed `/assets/*` file across every hostname
          // and requires this marker (apps/custom-domain-edge/src/index.ts).
          '/assets/**': { headers: { ...FRAME_GUARD_RULES['/assets/**']?.headers, 'x-nibleaf-static-build': '1' } },
          // Rewritten by every build under the same name (scripts/dashboard-preload-plugin.ts),
          // so it lives outside the immutable, content-hashed `/assets/` and is revalidated.
          '/dashboard-preloads.json': {
            headers: { ...FRAME_GUARD_RULES['/dashboard-preloads.json']?.headers, 'cache-control': DASHBOARD_PRELOADS_CACHE_CONTROL },
          },
          // Nitro otherwise treats dotted asset keys as app/static paths before
          // the broad API proxy, leaving imported images as published-site 404s.
          '/api/public/assets/**': { proxy: `${apiTarget}/api/public/assets/**` },
          '/api/public/git/previews/**': { proxy: `${apiTarget}/api/public/git/previews/**` },
          // H3 forwards request.body as a stream, including Content-Length and
          // cookies. Do not buffer PUTs here or impose a global body-size increase:
          // only the authenticated asset upload handler admits up to 50 MiB.
          '/api/**': { ...FRAME_GUARD_RULES['/api/**'], proxy: `${apiTarget}/api/**` },
          // MCP clients discover OAuth at the public origin, outside /api.
          ...Object.fromEntries(
            OAUTH_DISCOVERY_PREFIXES.flatMap((prefix) => [
              [prefix, { ...FRAME_GUARD_RULES[prefix], proxy: `${apiTarget}${prefix}` }],
              [`${prefix}/**`, { ...FRAME_GUARD_RULES[`${prefix}/**`], proxy: `${apiTarget}${prefix}/**` }],
            ]),
          ),
        },
      }),
      tanstackStart({
        router: {
          codeSplittingOptions: {
            // A route's loader normally stays in the router's eager chunk, which
            // published docs pages load too. Only the reader's own loaders need
            // to be there; every other route's loader loads with its route.
            splitBehavior: ({ routeId }) => (READER_ROUTE.test(routeId) ? undefined : LAZY_LOADER_GROUPINGS),
          },
        },
      }),
      viteReact({ compiler: true }),
    ],
  };
});
