// First, before anything that uses zod: turns off its eval probe in the browser (READER-23).
import '@/lib/zod-csp';
import { documentInterfaceLocale } from '@nibleaf/i18n/locale-state';
import { common_refresh } from '@nibleaf/i18n/messages/common_refresh';
import { QueryClientProvider } from '@tanstack/react-query';
import { type AnyRouter, createRouter as createTanStackRouter } from '@tanstack/react-router';
import { createIsomorphicFn } from '@tanstack/react-start';
import { ErrorPage } from '@/components/error-page';
import { NotFound } from '@/components/not-found';
import { PageLoader } from '@/components/page-loader';
import { createQueryClient } from '@/integrations/tanstack-query/query-client';
import { reloadOnceOnChunkLoadFailure } from '@/lib/chunk-reload';
import { hydratedCustomDomainProjectId, rewriteCustomDomainInput, rewriteCustomDomainOutput } from '@/lib/custom-domain-rewrite';
import { currentRouteNeedsDashboardLocale, holdHydrationForDashboardLocale, trackDashboardLocaleRouter } from '@/lib/dashboard-locale-boot';
import { helpPanelDocumentSite } from '@/lib/help-panel-guard';
import { ssrNonce } from '@/lib/ssr-nonce.server';
import { routeTree } from './routeTree.gen';

const requestNonce = createIsomorphicFn()
  .server(() => ssrNonce.getStore() || undefined)
  .client(() => undefined);

// getRouter runs once in the browser before hydration, so the stale-chunk
// recovery is in place before any route chunk loads, on every page.
const recoverFromStaleChunks = createIsomorphicFn()
  .server(() => undefined)
  .client(reloadOnceOnChunkLoadFailure);

// The always-loaded chunk has no room for this word in every language, so product
// documents carry it for the one notice that can show before any chunk loads.
const dehydrateRefreshLabel = createIsomorphicFn()
  .server(() => {
    const locale = documentInterfaceLocale();
    return locale ? { refreshLabel: common_refresh({}, { locale }) } : undefined;
  })
  .client(() => undefined);

const prepareMarketingRouter = createIsomorphicFn()
  .server((router: AnyRouter) => {
    if (ssrNonce.getStore() !== '') return;
    // Start dehydrates immediately after load(), before its render callback.
    // Normalize the request-local matches at that boundary, rather than editing
    // serialized JavaScript whose shape can change across Router upgrades.
    const load = router.load.bind(router);
    router.load = async (options) => {
      await load(options);
      for (const match of router.stores.matches.get()) match.updatedAt = 0;
    };
  })
  .client(() => undefined);

export function getRouter() {
  recoverFromStaleChunks();
  const customDomainProjectId = hydratedCustomDomainProjectId();
  // One cache for every route (dashboard, auth, invitations, published sites),
  // available to loaders as `context.queryClient` and to components through the
  // provider below. getRouter runs per request on the server, so requests never
  // share a cache.
  const queryClient = createQueryClient();
  const router = createTanStackRouter({
    routeTree,
    context: { queryClient, panelSite: helpPanelDocumentSite(customDomainProjectId) },
    Wrap: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    // Start captures the hydration nonce before invoking the stream callback.
    ssr: { nonce: requestNonce() },
    defaultNotFoundComponent: NotFound,
    defaultErrorComponent: ErrorPage,
    // Branded loading screen for route transitions that resolve loaders/data.
    // The delay avoids a flash on fast navigations; the min duration prevents a
    // jarring flicker once it does show.
    defaultPendingComponent: PageLoader,
    defaultPendingMs: 200,
    defaultPendingMinMs: 400,
    scrollRestoration: true,
    defaultPreload: 'intent',
    defaultPreloadStaleTime: 0,
    // Runs in the browser before React hydrates. A page whose server HTML marks
    // code-split reader content (`data-hydration-module`, written by the
    // islands in lib/reader-hydration-modules.ts) loads it first, so hydrating
    // keeps that HTML instead of swapping it for a fallback. Product documents
    // that translate through the dashboard catalog first load the server's
    // interface catalog, and stay as server HTML until it is available, so they
    // never hydrate in another language. Auth, marketing and published docs
    // never load that catalog.
    // Nothing is sent for other documents, which the router's type does not express.
    dehydrate: dehydrateRefreshLabel as () => { refreshLabel?: string },
    hydrate: (dehydrated) => {
      const dashboard = currentRouteNeedsDashboardLocale();
      const reader = document.querySelector('[data-hydration-module]');
      if (!dashboard && !reader) return;
      return (async () => {
        if (dashboard) await holdHydrationForDashboardLocale(dehydrated?.refreshLabel);
        if (reader) {
          await import('@/lib/reader-hydration-modules').then((module) => module.loadServerRenderedReaderModules(document)).catch(() => undefined);
        }
      })();
    },
    rewrite: customDomainProjectId
      ? {
          input: ({ url }) => rewriteCustomDomainInput(url, customDomainProjectId),
          output: ({ url }) => rewriteCustomDomainOutput(url, customDomainProjectId),
        }
      : undefined,
  });
  prepareMarketingRouter(router);
  if (typeof document !== 'undefined') trackDashboardLocaleRouter(router);
  return router;
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
