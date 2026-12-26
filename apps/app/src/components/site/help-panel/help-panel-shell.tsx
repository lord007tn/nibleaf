import { siteT } from '@nibleaf/i18n/site';
import { siteHelpPanelT } from '@nibleaf/i18n/site-help-panel';
import { Outlet } from '@tanstack/react-router';
import { Search } from 'lucide-react';
import { type ComponentProps, type MouseEvent, type Ref, useEffect } from 'react';
import { DocumentationThemeProvider } from '@/components/site/documentation-theme-provider';
import { SiteReaderContext, type SiteReaderContextValue } from '@/components/site/site-reader-context';
import { preloadSiteSearch, SiteSearch } from '@/components/site/site-search';
import type { SiteShell } from '@/hooks/api/types';
import { postToProduct } from '@/lib/help-panel';
import { redirectToHelpPanelTarget } from '@/lib/help-panel-target';
import { siteNavigationHref } from '@/lib/site-link-navigation';
import { withoutEmbedParams } from '@/lib/site-paths';
import { SiteAnalyticsProvider } from '@/providers/site-analytics-provider';
import { usePanelAccess } from './use-panel-access';

/** Anything Escape closes before it closes the panel itself. */
const OPEN_POPUP = '[role="dialog"], [role="menu"], [role="listbox"], dialog[open]';

/** A link out of these docs opens in a new tab: the panel only ever shows docs. */
const openOutsideLinksInNewTab = (projectId: string) => (event: MouseEvent) => {
  const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
  if (!anchor || anchor.target || anchor.hasAttribute('download')) return;
  const here = window.location;
  const isSamePage = anchor.origin === here.origin && anchor.pathname === here.pathname && anchor.search === here.search;
  if (isSamePage && anchor.hash) return;
  if (siteNavigationHref(event.nativeEvent, projectId, here)) return;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
};

/** Same address as the panel shows now, set as the reader reaches for the link. */
const pointAtOpenPage = (event: { currentTarget: HTMLAnchorElement }) => {
  event.currentTarget.href = withoutEmbedParams(window.location.href);
};

/**
 * The reader inside a product's help panel (`?embed=panel`): the article with a
 * slim header instead of the site's own chrome. Analytics and chat scripts a
 * site adds, its banner, footer and switchers stay on the docs site.
 */
function HelpPanelShell({ site, ...props }: { site: SiteShell } & Omit<ComponentProps<typeof PanelReader>, 'allowedOrigins'>) {
  if (!usePanelAccess(props.projectId, site))
    return <HelpPanelUnavailable lang={props.readerContext.lang ?? 'en'} direction={props.theme.direction} />;
  return <PanelReader {...props} allowedOrigins={site.project.config?.addons?.helpPanel?.allowedOrigins ?? []} />;
}

function PanelReader({
  projectId,
  siteName,
  announcement,
  allowedOrigins,
  analytics,
  theme,
  readerContext,
  headerRef,
  search,
}: {
  projectId: string;
  siteName: string;
  announcement: string;
  allowedOrigins: readonly string[];
  analytics: Omit<ComponentProps<typeof SiteAnalyticsProvider>, 'children' | 'projectId'>;
  theme: Omit<ComponentProps<typeof DocumentationThemeProvider>, 'children' | 'className' | 'context'>;
  readerContext: SiteReaderContextValue;
  headerRef: Ref<HTMLDivElement>;
  /** Absent when the site turned search off. */
  search?: ComponentProps<typeof SiteSearch>;
}) {
  const t = siteT(readerContext.lang);
  const panelT = siteHelpPanelT(readerContext.lang);
  const originsKey = allowedOrigins.join(' ');
  const { direction } = theme;
  useEffect(() => {
    const origins = originsKey.split(' ').filter(Boolean);
    postToProduct({ type: 'ready', dir: direction }, origins);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector(OPEN_POPUP)) postToProduct({ type: 'close' }, origins);
    };
    // Before the popup's own handler, while it is still open.
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [originsKey, direction]);
  return (
    <SiteAnalyticsProvider projectId={projectId} {...analytics}>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-site-route-announcer>
        {announcement}
      </div>
      <DocumentationThemeProvider
        {...theme}
        className="flex min-h-screen flex-col bg-background [&_code]:[direction:ltr] [&_pre]:[direction:ltr]"
        context="reader"
      >
        <SiteReaderContext.Provider value={readerContext}>
          <div className="contents" onClickCapture={openOutsideLinksInNewTab(projectId)}>
            <div ref={headerRef} className="sticky top-0 z-30 bg-background" data-theme-region="header-shell">
              {/* The product's page draws the close button over the empty inline end. */}
              <header className="flex h-14 items-center gap-1 ps-4 pe-14" data-theme-region="header">
                <a href={readerContext.homeHref} className="flex min-h-11 min-w-0 flex-1 items-center font-semibold text-sm">
                  <span className="truncate">{siteName}</span>
                </a>
                {readerContext.openSearch ? (
                  <button
                    aria-label={t('searchDocumentation')}
                    className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:text-foreground"
                    onClick={readerContext.openSearch}
                    onFocus={preloadSiteSearch}
                    onPointerEnter={preloadSiteSearch}
                    type="button"
                  >
                    <Search aria-hidden className="size-5" />
                  </button>
                ) : null}
                <a
                  className="inline-flex min-h-11 shrink-0 items-center px-2 text-muted-foreground text-sm transition-colors hover:text-foreground"
                  href={readerContext.homeHref}
                  onClick={pointAtOpenPage}
                  onFocus={pointAtOpenPage}
                  onPointerDown={pointAtOpenPage}
                  rel="noopener"
                  target="_blank"
                >
                  {panelT('openDocs')}
                </a>
              </header>
            </div>
            <main
              id="site-content"
              tabIndex={-1}
              className={theme.theme.layout.shell === 'reference' ? 'min-w-0 px-4 outline-none' : 'min-w-0 outline-none'}
            >
              <Outlet />
            </main>
          </div>
          {search ? <SiteSearch {...search} besideCloseButton /> : null}
        </SiteReaderContext.Provider>
      </DocumentationThemeProvider>
    </SiteAnalyticsProvider>
  );
}

/**
 * The panel when there are no docs to show: a private site, or none published
 * here. Never the private site's sign-in form. A frame in another website must
 * not ask for credentials, so the reader signs in on the docs site itself.
 */
function HelpPanelUnavailable({ lang, direction }: { lang: string; direction: 'ltr' | 'rtl' }) {
  return (
    <div className="grid min-h-screen place-items-center bg-background p-6" lang={lang} dir={direction}>
      <a
        className="inline-flex min-h-11 items-center rounded-lg bg-primary px-4 font-medium text-primary-foreground text-sm"
        href="?"
        onClick={pointAtOpenPage}
        onFocus={pointAtOpenPage}
        onPointerDown={pointAtOpenPage}
        rel="noopener"
        target="_blank"
      >
        {siteHelpPanelT(lang)('openDocs')}
      </a>
    </div>
  );
}

/** Everything only a help panel needs, in the one chunk only a help panel loads (helpPanelModule). */
export default { Shell: HelpPanelShell, Unavailable: HelpPanelUnavailable, redirectToTarget: redirectToHelpPanelTarget };
