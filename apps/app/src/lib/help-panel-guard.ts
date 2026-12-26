import { type ParsedLocation, redirect } from '@tanstack/react-router';

const SITE_ROUTE = '/sites/$projectId';

/**
 * The site whose help panel this browser document was loaded as (`?embed=panel`),
 * or undefined for every other page. The server let the site's listed websites
 * frame this document, so it stays that site's panel for as long as it lives. An
 * address that names no site gives an empty id, which no page can match.
 */
export function helpPanelDocumentSite(customDomainProjectId?: string): string | undefined {
  if (typeof window === 'undefined' || new URLSearchParams(window.location.search).get('embed') !== 'panel') return undefined;
  return customDomainProjectId ?? /^\/sites\/([^/]+)/.exec(window.location.pathname)?.[1] ?? '';
}

/**
 * Runs before every client-side navigation (the root route's `beforeLoad`).
 * Whether a page may be framed is decided by its response headers, and the
 * router changes pages without a response. So a help panel document may only
 * show its own site's panel: a link, redirect rule, Back or anything else that
 * leads to another page (sign-in, the dashboard, another site) loads it as a
 * document, and its own headers decide.
 */
export function keepHelpPanelToItsSite({
  context: { panelSite },
  location,
  matches,
  preload,
}: {
  context: { panelSite?: string };
  location: ParsedLocation;
  matches: ReadonlyArray<{ routeId: unknown; params: unknown; search: unknown }>;
  preload: boolean;
}): void {
  if (panelSite === undefined || preload) return;
  const isOwnPanel = ({ routeId, params, search }: (typeof matches)[number]) =>
    routeId === SITE_ROUTE && (params as { projectId?: string }).projectId === panelSite && (search as { embed?: string }).embed === 'panel';
  if (matches.some(isOwnPanel)) return;
  // Without its fragment: the address bar already shows this address, and a
  // browser takes the same address with a fragment for a jump, not a load.
  throw redirect({ href: location.publicHref.replace(/#.*$/s, ''), reloadDocument: true });
}
