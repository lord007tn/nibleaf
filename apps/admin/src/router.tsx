import { Button } from '@nibleaf/design-system/components/ui/button';
import { isChunkFailure, markChunkFailure, RouteErrorTarget } from '@nibleaf/design-system/lib/chunk-reload';
import { useT } from '@nibleaf/i18n/react';
import { createRouter as createTanStackRouter, type ErrorComponentProps } from '@tanstack/react-router';
import { createIsomorphicFn } from '@tanstack/react-start';
import { useContext } from 'react';
import { getQueryContext, QueryProvider } from '@/integrations/tanstack-query/root-provider';
import { ssrNonce } from '@/lib/ssr-nonce.server';
import { routeTree } from './routeTree.gen';

const requestNonce = createIsomorphicFn()
  .server(() => ssrNonce.getStore())
  .client(() => undefined);

function NotFound() {
  const t = useT();
  return <div className="grid min-h-screen place-items-center bg-background text-muted-foreground text-sm">{t('admin.error.notFound')}</div>;
}

function ErrorComponent({ error }: ErrorComponentProps) {
  const t = useT();
  const target = useContext(RouteErrorTarget);
  if (isChunkFailure(error)) {
    return (
      <div className="grid min-h-screen place-items-center bg-background" data-main-content="" role="status" tabIndex={-1} ref={target}>
        {!target && (
          <div className="flex flex-col items-center gap-3 px-6 text-center">
            <p className="text-muted-foreground text-sm">{t('error.unexpected')}</p>
            <Button onClick={() => window.location.reload()} type="button">
              {t('dashboard.reload')}
            </Button>
          </div>
        )}
      </div>
    );
  }
  return <div className="grid min-h-screen place-items-center bg-background text-destructive text-sm">{t('error.unexpected')}</div>;
}

export function getRouter() {
  // Install before the first route import, including during hydration.
  if (typeof window !== 'undefined') window.addEventListener('vite:preloadError', markChunkFailure);
  const queryContext = getQueryContext();
  const router = createTanStackRouter({
    routeTree,
    ssr: { nonce: requestNonce() },
    context: queryContext,
    defaultNotFoundComponent: NotFound,
    defaultErrorComponent: ErrorComponent,
    scrollRestoration: true,
    defaultPreload: 'intent',
    defaultPreloadStaleTime: 0,
    Wrap: ({ children }) => <QueryProvider queryClient={queryContext.queryClient}>{children}</QueryProvider>,
  });
  return router;
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
