import { beginRevisionCheck } from '@nibleaf/design-system/lib/app-revision';
import { REQUEST_LOCALE_HEADER } from '@nibleaf/i18n/locales';
import { getLocale } from '@nibleaf/i18n/runtime';
import { hcWithType } from '@nibleaf/server/rpc';
import { apiOrigin } from './api-origin';

// Same-origin: requests go to the dashboard origin and are proxied to the API
// (see vite.config nitro routeRules), keeping the session cookie first-party.
const API_URL = apiOrigin();

// The server mounts every module under `/api`, so the RPC client exposes an
// `.api` node. We pre-select it here so call sites read `api.app.projects` /
// `api.public.sites` (one `api`) instead of the doubled form.
const client = hcWithType(API_URL, {
  init: { credentials: 'include' },
  fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.set(REQUEST_LOCALE_HEADER, getLocale());
    const report = typeof document !== 'undefined' && document.documentElement.dataset.revision ? beginRevisionCheck() : null;
    const response = await fetch(input, { ...init, headers });
    if (report && response.ok && !response.redirected) report(response.headers.get('x-nibleaf-app-revision'));
    return response;
  },
});

/** Typed Hono RPC client for the Nibleaf API (rooted at `/api`). Sends the session cookie. */
export const api = client.api;
