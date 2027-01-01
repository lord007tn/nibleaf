import { Button } from '@nibleaf/design-system/components/ui/button';
import { useStandaloneT } from '@nibleaf/i18n/standalone';
import type { ErrorComponentProps } from '@tanstack/react-router';
import { Link, useRouter } from '@tanstack/react-router';
import { createContext, useContext, useState } from 'react';
import { DASHBOARD_CHUNK } from '@/lib/chunk-reload';
import { reloadDocument } from '@/lib/document-recovery';

/** A surrounding shell can move its recovery action into the failed route. */
export const RouteErrorTarget = createContext<((node: HTMLDivElement | null) => void) | null>(null);

export function ErrorPage({ error, reset }: ErrorComponentProps) {
  const t = useStandaloneT();
  const router = useRouter();
  const [retrying, setRetrying] = useState(false);
  const target = useContext(RouteErrorTarget);
  const missingChunk = error instanceof Error && error.message.startsWith(DASHBOARD_CHUNK);
  if (target && missingChunk) {
    return <div className="grid min-h-screen place-items-center" data-main-content="" tabIndex={-1} role="status" ref={target} />;
  }
  // In a site's help panel, home is that site's: any other page would refuse the frame.
  const { panelSite } = router.options.context;
  // Set by a loader whose retry cannot succeed in place; its text ships with that loader.
  const reloadLabel = missingChunk ? t('dashboard.reload') : (error as { reloadLabel?: string }).reloadLabel;
  // People read a plain sentence, never an exception's (usually English, technical) text.
  // Developers get the real message below in development, and in the console.
  const detail = import.meta.env.DEV && error instanceof Error ? error.message : null;
  // Visitors never see the exception, so operators must: during server rendering
  // (e.g. a published-site loader failing), log the original error with its stack.
  if (import.meta.env.SSR) console.error('[route error]', error);
  return (
    <div className="grid min-h-screen place-items-center bg-background px-6 text-center" data-main-content="" tabIndex={-1}>
      <div className="flex flex-col items-center gap-3">
        <span className="font-mono text-muted-foreground text-sm">{t('error.badge')}</span>
        <h1 className="font-semibold text-2xl tracking-tight">{t('error.title')}</h1>
        <p className="max-w-sm text-muted-foreground text-sm">{t('error.unexpected')}</p>
        {detail ? <pre className="max-w-lg whitespace-pre-wrap break-all text-start text-muted-foreground text-xs">{detail}</pre> : null}
        <div className="mt-2 flex items-center gap-2">
          <Button
            loading={retrying}
            onClick={async () => {
              // Repeating a request for a replaced build's file cannot succeed.
              if (reloadLabel) {
                reloadDocument();
                return;
              }
              setRetrying(true);
              try {
                await router.invalidate();
                reset();
              } finally {
                setRetrying(false);
              }
            }}
            variant="outline"
          >
            {reloadLabel ?? t('error.tryAgain')}
          </Button>
          <Button nativeButton={false} render={<Link to={(panelSite ? `/sites/${panelSite}` : '/') as '/'} />}>
            {t('error.backHome')}
          </Button>
        </div>
      </div>
    </div>
  );
}
