/*
 * The websites an Admin lets show the docs in the help panel. An origin from
 * here ends up in a Content-Security-Policy header, so the same parser runs when
 * an Admin saves it and again where the header is built.
 */

export const HELP_PANEL_MAX_ORIGINS = 20;

/** Scheme and host as typed, before `URL` gets to repair or decode anything. */
const TYPED = /^https?:\/\/[^\s\\/?#@*,;'"]+\/?$/i;
/** What may reach the header: no wildcard, separator or quote can match. */
const CANONICAL = /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?$/;
/** Plain HTTP is only for a developer's own computer. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

/** The website's exact origin (lowercase, punycode, no default port), or null when it isn't one we allow. */
export function parseHelpPanelOrigin(value: string): string | null {
  const typed = value.trim();
  if (!TYPED.test(typed)) return null;
  let url: URL;
  try {
    url = new URL(typed);
  } catch {
    return null;
  }
  if (url.protocol === 'http:' && !LOCAL_HOSTS.has(url.hostname)) return null;
  return CANONICAL.test(url.origin) ? url.origin : null;
}

/** The valid, distinct origins in untrusted JSON; anything else is dropped. */
export function helpPanelOrigins(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const origins = value.flatMap((item) => (typeof item === 'string' ? (parseHelpPanelOrigin(item) ?? []) : []));
  return [...new Set(origins)].slice(0, HELP_PANEL_MAX_ORIGINS);
}
