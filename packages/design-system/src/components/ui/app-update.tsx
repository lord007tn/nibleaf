import { X } from 'lucide-react';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { beginRevisionCheck, revision, subscribeToRevision } from '../../lib/app-revision';
import { RouteErrorTarget } from '../../lib/chunk-reload';
import { findMainContent } from '../../lib/main-content';
import { Alert } from './alert';
import { Button } from './button';

const FALLBACK_COOLDOWN = 5 * 60_000;
// This document can leave and re-enter the dashboard without reloading.
const dismissed = new Set<string>();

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

interface ReloadProps {
  t: (key: 'dashboard.update' | 'dashboard.reload' | 'deploy.close') => string;
  onReload: () => void;
}

export function ReloadNotice({ t, onReload, onDismiss }: ReloadProps & { onDismiss?: () => void }) {
  return (
    <Alert data-reload-notice="" className="pointer-events-auto mx-auto flex w-fit items-center gap-2 px-3 py-2 shadow-sm" role="none">
      <span>{t('dashboard.update')}</span>
      <Button onClick={onReload} size="sm" type="button" variant="outline">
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

export function AppUpdate({ children, support, t, onReload, checkOnReturn }: ReloadProps & { children: ReactNode; support?: ReactNode; checkOnReturn?: boolean }) {
  const [update, setUpdate] = useState<string | null>(null);
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const nextReturnCheck = useRef(0);
  const nextFailureCheck = useRef(0);
  const pending = useRef(false);

  const check = useCallback(async (urgent = true) => {
    if (!revision(document.documentElement.dataset.revision) || pending.current || document.hidden) return;
    if (Date.now() < (urgent ? nextFailureCheck.current : nextReturnCheck.current)) return;
    pending.current = true;
    const report = beginRevisionCheck();
    const server = await appRevision();
    pending.current = false;
    // A script can fail immediately after a successful tab-return check.
    nextReturnCheck.current = Date.now() + (server ? FALLBACK_COOLDOWN : 5000);
    if (urgent || !server) nextFailureCheck.current = nextReturnCheck.current;
    report(server);
  }, []);

  useEffect(() => {
    const build = revision(document.documentElement.dataset.revision);
    if (!build) return;
    const unsubscribe = subscribeToRevision((id) => setUpdate(availableUpdate(build, id, dismissed)));
    const onReturn = () => void check(false);
    const onFailure = () => void check();
    if (checkOnReturn) document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('vite:preloadError', onFailure);
    return () => {
      unsubscribe();
      if (checkOnReturn) document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('vite:preloadError', onFailure);
    };
  }, [check, checkOnReturn]);

  const notice = update && (
    <ReloadNotice
      t={t}
      onReload={onReload}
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
