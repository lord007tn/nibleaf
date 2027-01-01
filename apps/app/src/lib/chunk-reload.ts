/**
 * After a deploy, a tab still running the previous build can ask for hashed
 * chunks the server no longer serves. Vite's preload helper wraps every
 * dynamic `import()` in the client build: TanStack Router's split route
 * components and loaders, and the reader's lazy renderers. When the import, or
 * a CSS file it preloads, fails, the helper dispatches `vite:preloadError` on
 * `window`, then rethrows unless the event was cancelled. Readers recover
 * automatically. Dashboard tabs may have unsaved work.
 */

import {
  assetInMessage,
  claimDocumentRecovery,
  isOptionalLoadFailure,
  onlySpeculativeLoads,
  registerPendingPreloadDecision,
  reloadDocument,
} from '@/lib/document-recovery';

export const DASHBOARD_CHUNK = 'Dashboard chunk: ';

// The URL can already be /app while a sign-in tab is fetching the shell itself.
let dashboardMounted = false;
export function protectDashboardDrafts() {
  dashboardMounted = true;
  return () => {
    dashboardMounted = false;
  };
}

/** The chunk or stylesheet that failed, from the preload error's message, or the page as a fallback. */
function failedAsset(event: Event): string {
  const payload = (event as Event & { payload?: unknown }).payload;
  const message = payload instanceof Error ? payload.message : String(payload ?? '');
  return assetInMessage(message) ?? `page:${window.location.pathname}`;
}

function reloadOnChunkLoadFailure(event: Event): void {
  const payload = (event as Event & { payload?: unknown }).payload;
  if (dashboardMounted) {
    // Vite rethrows this same object. Keep the asset URL and stack, but avoid
    // lazyRouteComponent's independent reload on a browser import-error prefix.
    if (payload instanceof Error && !payload.message.startsWith(DASHBOARD_CHUNK)) payload.message = DASHBOARD_CHUNK + payload.message;
    return;
  }
  // A prefetch (a page the reader hasn't asked for) failed to load a chunk:
  // nothing on screen depends on it, so the page being read is never reloaded.
  // Cancelling keeps Vite from rethrowing into a prefetch nobody awaits; the
  // chunk is requested again if the reader opens that page.
  if (onlySpeculativeLoads()) {
    event.preventDefault();
    return;
  }
  // Decide one task later, once the importer has seen the error (Vite rethrows
  // this same error to it right after the event): a load the page can do
  // without (runOptionalLoad) claims its own failure and falls back, so the
  // page isn't reloaded over it. Each event consumes at most one claim, so a
  // required importer sharing the same error still gets normal recovery.
  const asset = failedAsset(event);
  registerPendingPreloadDecision(payload);
  setTimeout(() => {
    if (isOptionalLoadFailure(payload)) return;
    // One budget with the reader's navigation fallback (lib/document-recovery.ts):
    // the same chunk failing again after a reload never reloads twice, a session
    // never reloads more than a couple of times, and one failure never triggers
    // two recoveries.
    if (!claimDocumentRecovery(`chunk:${asset}`)) return;
    reloadDocument();
  }, 0);
}

/** Registers the listener on the client. It's safe to call more than once:
 *  `addEventListener` ignores a listener that's already registered. */
export function reloadOnceOnChunkLoadFailure(): void {
  window.addEventListener('vite:preloadError', reloadOnChunkLoadFailure);
}

// In development, a re-evaluated module would otherwise leave its old listener attached.
if (import.meta.hot) {
  import.meta.hot.dispose(() => window.removeEventListener('vite:preloadError', reloadOnChunkLoadFailure));
}
