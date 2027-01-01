import { ThemeProvider } from '@nibleaf/design-system/theme';
import { documentInterfaceLocale } from '@nibleaf/i18n/locale-state';
import type { QueryClient } from '@tanstack/react-query';
import { createRootRouteWithContext, HeadContent, Outlet, Scripts, useRouter } from '@tanstack/react-router';
import { type ReactNode, useState } from 'react';
import { RootMarketingAnalytics } from '@/components/root-marketing-analytics';
import { keepHelpPanelToItsSite } from '@/lib/help-panel-guard';
import { useRememberMarketingLanguage } from '@/lib/remember-marketing-language';
import { useRootDocument } from '@/lib/root-document';
import { siteThemeNoFlashScript } from '@/lib/site-theme-bootstrap';
import appCss from '@/styles.css?url';

/** Available to every route's `beforeLoad` / `loader` as `context`. */
export interface RouterContext {
  queryClient: QueryClient;
  /** Set in the browser when this document is a site's help panel (lib/help-panel-guard.ts). */
  panelSite?: string;
}

export const Route = createRootRouteWithContext<RouterContext>()({
  beforeLoad: (options): void => keepHelpPanelToItsSite(options),
  head: ({ matches }) => {
    const document = [{ charSet: 'utf-8' }, { name: 'viewport', content: 'width=device-width, initial-scale=1' }];
    // A published docs site carries its own name, icon and theme color (see
    // siteHead): Nibleaf's branding stays on the product and marketing pages.
    if (matches.some((match) => (match.routeId as string) === '/sites/$projectId')) {
      return { meta: document, links: [{ rel: 'stylesheet', href: appCss }] };
    }
    return {
      meta: [...document, { title: 'Nibleaf' }, { name: 'application-name', content: 'Nibleaf' }, { name: 'theme-color', content: '#181612' }],
      links: [
        { rel: 'stylesheet', href: appCss },
        { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
        { rel: 'icon', href: '/favicon-32x32.png', type: 'image/png', sizes: '32x32' },
        { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
        { rel: 'manifest', href: '/site.webmanifest' },
      ],
    };
  },
  component: RootComponent,
});

function RootComponent() {
  return (
    <RootDocument>
      <Outlet />
    </RootDocument>
  );
}

function RootDocument({ children }: { children: ReactNode }) {
  const nonce = useRouter().options.ssr?.nonce;
  const { lang, dir, pathname, siteProjectId, siteThemeDefault } = useRootDocument();
  const siteThemeBootstrap = siteProjectId ? siteThemeNoFlashScript(siteProjectId, siteThemeDefault) : null;
  // The interface locale of a product request's server render, unchanged for
  // the page's life: locale hooks hydrate against it, and the browser keeps it
  // until the visitor picks another language (@nibleaf/i18n runtime). Marketing
  // and reader renders have none, so their HTML carries no attribute.
  const [serverLocale] = useState(documentInterfaceLocale);
  // Keep the document's original revision through sign-in and other client navigations.
  const [revision] = useState(() =>
    siteProjectId ? undefined : import.meta.env.SSR ? process.env.NIBLEAF_REVISION : document.documentElement.dataset.revision,
  );
  useRememberMarketingLanguage(pathname);
  return (
    <html lang={lang} dir={dir} data-locale={serverLocale} data-revision={revision} suppressHydrationWarning>
      <head>
        {nonce ? <meta property="csp-nonce" content={nonce} /> : null}
        {siteProjectId ? <meta name="nibleaf-site-project" content={siteProjectId} /> : null}
        <HeadContent />
      </head>
      <body>
        <ThemeProvider applyDocumentTheme={!siteProjectId} initialThemeScript={siteThemeBootstrap ?? undefined}>
          {children}
        </ThemeProvider>
        <RootMarketingAnalytics pathname={pathname} siteProjectId={siteProjectId} language={lang === 'ar' ? 'ar' : 'en'} />
        <Scripts />
      </body>
    </html>
  );
}
