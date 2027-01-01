import { Alert } from '@nibleaf/design-system/components/ui/alert';
import { Button } from '@nibleaf/design-system/components/ui/button';
import { useT } from '@nibleaf/i18n/react';
import { X } from 'lucide-react';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { findMainContent } from '@/components/app/skip-to-content';
import { RouteErrorTarget } from '@/components/error-page';
import { protectDashboardDrafts } from '@/lib/chunk-reload';
import { reloadDocument } from '@/lib/document-recovery';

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

async function appRevision() {
  // The app serves the document and scripts. Its API may deploy separately.
  try {
    const response = await fetch('/health', { credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(5000) });
    return response.ok ? revision(response.headers.get('x-nibleaf-revision')) : null;
  } catch {
    // Offline or unavailable isn't evidence of an update.
    return null;
  }
}

const UpdateContext = createContext<(() => void) | null>(null);

/** A new entry is a reason to check, never proof that a deploy happened. */
export function useUnknownEntry(unknown: boolean) {
  const check = useContext(UpdateContext);
  useEffect(() => {
    if (unknown) check?.();
  }, [unknown, check]);
}

export function ReloadNotice({ onDismiss }: { onDismiss?: () => void }) {
  const t = useT();
  return (
    <Alert data-reload-notice="" className="pointer-events-auto mx-auto flex w-fit items-center gap-2 px-3 py-2 shadow-sm" role="none">
      <span>{t('dashboard.update')}</span>
      <Button onClick={reloadDocument} size="sm" type="button" variant="outline">
        {t('dashboard.reload')}
      </Button>
      {onDismiss && (
        <Button aria-label={t('deploy.close')} onClick={onDismiss} size="icon-sm" type="button" variant="ghost">
          <X aria-hidden />
        </Button>
      )}
    </Alert>
  );
}

export function DashboardUpdate({ children, support }: { children: ReactNode; support?: ReactNode }) {
  const [update, setUpdate] = useState<string | null>(null);
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const lastCheck = useRef(0);
  const lastFailureCheck = useRef(0);
  const retryAfter = useRef(0);
  const pending = useRef(false);

  useLayoutEffect(protectDashboardDrafts, []);

  const check = useCallback(async (urgent = true) => {
    const build = revision(document.documentElement.dataset.revision);
    if (!build || pending.current || document.hidden) return;
    const now = Date.now();
    // Allow a slightly early interval tick. A failed import can also prompt
    // one fresh check immediately after a successful routine check.
    if (now < retryAfter.current || now - (urgent ? lastFailureCheck.current : lastCheck.current) < CHECK_INTERVAL - 1000) return;
    pending.current = true;
    const server = await appRevision();
    pending.current = false;
    if (!server) {
      retryAfter.current = Date.now() + 5000;
      return;
    }
    lastCheck.current = now;
    if (urgent) lastFailureCheck.current = now;
    setUpdate(availableUpdate(build, server, dismissed));
  }, []);

  useEffect(() => {
    if (!revision(document.documentElement.dataset.revision)) return;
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
  }, [check]);

  const notice = update && (
    <ReloadNotice
      onDismiss={() => {
        dismissed.add(update);
        setUpdate(null);
        const main = findMainContent();
        if (main) {
          if (!main.hasAttribute('tabindex')) main.tabIndex = -1;
          main.focus({ preventScroll: true });
        }
      }}
    />
  );

  return (
    <UpdateContext value={check}>
      <RouteErrorTarget value={update ? setTarget : null}>{children}</RouteErrorTarget>
      <div className="pointer-events-none fixed inset-x-0 bottom-[var(--save-region-h,0px)] z-40">
        <div className="px-2 not-empty:py-2 [body:has([data-slot=sheet-content]_[data-reload-notice])_&]:hidden" role="status">
          {target ? createPortal(notice, target) : notice}
        </div>
        {support && <div className="bg-background">{support}</div>}
      </div>
    </UpdateContext>
  );
}
