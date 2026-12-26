import { normalizeRedirectPath, resolveRedirectTarget } from '@nibleaf/validators/redirects';
import { redirect } from '@tanstack/react-router';
import { getSiteFn } from '@/functions/site';
import { helpPanelDocumentSite } from '@/lib/help-panel-guard';
import { isCustomDomainSite, siteBasePath } from '@/lib/site-paths';
import { buildSiteRedirectHref } from '@/lib/site-redirect-href';

/**
 * A full address, for the help panel it is followed from: this site's own pages
 * stay in panel mode, or their headers would refuse the frame. Any other
 * address is left as the rule gives it. During SSR the server entry does this
 * (lib/help-panel-request.server.ts).
 */
function keepOwnPagesInPanel(projectId: string, href: string): string {
  if (helpPanelDocumentSite(projectId) === undefined) return href;
  const url = new URL(href);
  const base = siteBasePath(projectId, isCustomDomainSite(projectId));
  if (url.origin !== window.location.origin || !`${url.pathname}/`.startsWith(`${base}/`) || url.searchParams.has('embed')) return href;
  url.searchParams.set('embed', 'panel');
  return url.href;
}

/**
 * Honor a configured `config.redirects` entry for `path`. Consulted only when a
 * page fails to resolve (404), so old/renamed URLs issue a real 308 to their new
 * home instead of dead-ending — preserving inbound links and SEO equity.
 *
 * Runs in the page route loader, so during SSR the thrown redirect becomes an
 * actual HTTP 308 (crawler-visible) and on the client a normal navigation.
 * Works for both app-origin (`/sites/:id/*`) and custom-domain (root) serving.
 */
export async function redirectIfConfigured(projectId: string, path: string, lang?: string, fullPath?: string): Promise<void> {
  let from: string;
  try {
    from = normalizeRedirectPath(path);
  } catch {
    return;
  }
  const shell = await getSiteFn({ data: { projectId, language: lang } }).catch(() => null);
  if (!shell) {
    return; // site itself is unavailable — let the caller render its not-found state
  }
  const storedRedirects = (shell.project.config as { redirects?: unknown } | null)?.redirects;
  const redirects = Array.isArray(storedRedirects) ? storedRedirects : [];
  const validRedirects = redirects.filter(
    (rule): rule is { from: string; to: string } => typeof rule?.from === 'string' && typeof rule?.to === 'string',
  );
  const to =
    resolveRedirectTarget(validRedirects, from) ?? (fullPath ? resolveRedirectTarget(validRedirects, normalizeRedirectPath(fullPath)) : null);
  if (!to) {
    return;
  }
  // External targets, including the final target of an internal chain, redirect verbatim.
  // Always as a document: the router would otherwise open an address on this
  // origin (sign-in, the dashboard, another site) inside the page that is open,
  // and its own response headers would never apply.
  if (/^https?:\/\//i.test(to)) {
    throw redirect({ href: keepOwnPagesInPanel(projectId, to), statusCode: 308, reloadDocument: true });
  }
  let href: string;
  try {
    href = buildSiteRedirectHref({
      projectId,
      target: to,
      lang,
      customDomain: isCustomDomainSite(projectId),
      defaultLanguage: shell.languages.find((item) => item.isDefault)?.code,
      languages: shell.languages,
    });
  } catch {
    return;
  }
  throw redirect({ href, statusCode: 308 });
}
