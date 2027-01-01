import { Alert } from '@nibleaf/design-system/components/ui/alert';
import { Button } from '@nibleaf/design-system/components/ui/button';
import { useT } from '@nibleaf/i18n/react';
import { X } from 'lucide-react';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { RouteErrorTarget } from '@/components/error-page';
import { reloadDocument } from '@/lib/document-recovery';

// A dedicated Vite constant keeps this out of the reader's import.meta.env.
declare const __NIBLEAF_REVISION__: string;
const CHECK_INTERVAL = 5 * 60_000;
// This document can leave and re-enter the dashboard without reloading.
const dismissed = new Set<string>();

function revision(value: string | null | undefined) {
  const id = value?.trim();
  return id && !/^(?:dev|development|unknown|undefined|null|local|latest|0+)$/i.test(id) ? id : null;
}

export function availableUpdate(build: string | undefined, server: string | null, ignored: ReadonlySet<string>) {
  const current = revision(build);
  const next = revision(server);
  return current && next && current !== next && !ignored.has(next) ? next : null;
}

const UpdateContext = createContext<(() => void) | null>(null);

/** A new entry is a reason to check, never proof that a deploy happened. */
export function useUnknownEntry(unknown: boolean) {
  const check = useContext(UpdateContext);
  const target = useContext(RouteErrorTarget);
  useEffect(() => {
    if (unknown) check?.();
  }, [unknown, check]);
  return target;
}

export function DashboardUpdate({ children }: { children: ReactNode }) {
  const t = useT();
  const [update, setUpdate] = useState<string | null>(null);
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const lastCheck = useRef(0);
  const pending = useRef(false);
  const lastFailureCheck = useRef(0);
  const build = typeof __NIBLEAF_REVISION__ === 'undefined' ? '' : __NIBLEAF_REVISION__;
  const check = useCallback(
    async (urgent = true) => {
      if (!revision(build) || pending.current || document.hidden) return;
      const now = Date.now();
      if (now - (urgent ? lastFailureCheck.current : lastCheck.current) < CHECK_INTERVAL) return;
      if (urgent) lastFailureCheck.current = now;
      lastCheck.current = now;
      pending.current = true;
      try {
        // Ordinary dashboard API responses don't carry the revision. Only health does.
        const response = await fetch('/api/app/health', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
        if (!response.ok) return;
        const next = availableUpdate(build, response.headers.get('x-nibleaf-revision'), dismissed);
        if (next) setUpdate(next);
      } catch {
        // Offline or unavailable isn't evidence of an update.
      } finally {
        pending.current = false;
      }
    },
    [build],
  );

  useEffect(() => {
    if (!revision(build)) return;
    const whenVisible = () => void check(false);
    const onFailure = () => void check();
    whenVisible();
    const timer = window.setInterval(whenVisible, CHECK_INTERVAL);
    document.addEventListener('visibilitychange', whenVisible);
    window.addEventListener('vite:preloadError', onFailure);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', whenVisible);
      window.removeEventListener('vite:preloadError', onFailure);
    };
  }, [build, check]);

  const notice = update ? (
    <Alert className="relative z-30 mx-auto flex w-fit items-center gap-2 px-3 py-2" role="status">
      <span>{t('dashboard.update')}</span>
      <Button onClick={reloadDocument} size="sm" type="button" variant="outline">
        {t('dashboard.reload')}
      </Button>
      <Button
        aria-label={t('overview.nudge.dismiss')}
        onClick={() => {
          dismissed.add(update);
          setUpdate(null);
        }}
        size="icon-sm"
        type="button"
        variant="ghost"
      >
        <X aria-hidden />
      </Button>
    </Alert>
  ) : null;

  return (
    <UpdateContext value={check}>
      {target ? createPortal(notice, target) : notice}
      <RouteErrorTarget value={update ? setTarget : null}>{children}</RouteErrorTarget>
    </UpdateContext>
  );
}
