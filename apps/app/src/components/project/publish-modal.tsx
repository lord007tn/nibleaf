import { Button } from '@nibleaf/design-system/components/ui/button';
import { Input } from '@nibleaf/design-system/components/ui/input';
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@nibleaf/design-system/components/ui/sheet';
import { Skeleton } from '@nibleaf/design-system/components/ui/skeleton';
import { TooltipButton } from '@nibleaf/design-system/components/ui/tooltip-button';
import { cn } from '@nibleaf/design-system/lib/utils';
import type { MessageKey } from '@nibleaf/i18n';
import { useLocale } from '@nibleaf/i18n/react';
import { Link } from '@tanstack/react-router';
import { ArrowLeft, type LucideIcon, Minus, Pencil, Plus, Rocket } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ChangeLines } from '@/features/publish/components/change-lines';
import { ReaderChecks } from '@/features/reader-checks/components/reader-checks';
import { friendlyErrorMessage, useBranches, useDomains, usePendingChanges, usePublish } from '@/hooks/api';
import { pickLiveDomain } from '@/hooks/api/domain-state';
import type { Deployment, PendingChange, Project, PublishCheck } from '@/hooks/api/types';
import { useProjectAdminStatus } from '@/hooks/use-project-admin-status';
import { type FirstPublishAttribution, readFirstPublishAttribution } from '@/lib/first-publish-activation';
import { useFormatters } from '@/lib/format';
import { languageName } from '@/lib/language-name';
import { canonicalSiteBase } from '@/lib/site-seo';
import { PagePath } from './api-mentions';
import { ROW_STEP, SHEET_TOAST, ShowMore } from './check-row';
import { PublishChecks } from './publish-checks';
import { RedirectIssue } from './redirect-issue';

interface PublishModalProps {
  project: Project;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after the publish mutation is fired, to hand off to the deploy pipeline. */
  onPublished: (deployment: Deployment, attribution: FirstPublishAttribution | null) => void;
  beforePublish?: () => Promise<void> | Promise<boolean>;
}

const hasCheckErrors = (checks: readonly PublishCheck[] | undefined): boolean => checks?.some((check) => check.severity === 'error') ?? false;

/** Visual treatment per change status. */
const STATUS_META: Record<PendingChange['status'], { icon: LucideIcon; dot: string; chip: string; labelKey: MessageKey; order: number }> = {
  added: { icon: Plus, dot: 'bg-emerald-500', chip: 'text-emerald-600 dark:text-emerald-400', labelKey: 'publish.added', order: 0 },
  modified: { icon: Pencil, dot: 'bg-amber-500', chip: 'text-amber-600 dark:text-amber-400', labelKey: 'publish.modified', order: 1 },
  removed: { icon: Minus, dot: 'bg-rose-500', chip: 'text-rose-600 dark:text-rose-400', labelKey: 'publish.removed', order: 2 },
};

/** The publish sheet, on one screen: which pages will change since the last
 *  deploy (with a line-by-line review), one row per check, then an optional
 *  note. A side sheet, full height, so Publish never scrolls away. */
export function PublishModal({ project, open, onOpenChange, onPublished, beforePublish }: PublishModalProps) {
  const { locale, t } = useLocale();
  const { count: plural } = useFormatters();
  const changesId = useId();
  const publish = usePublish(project.id);
  const domains = useDomains(project.id);
  const redirectRole = useProjectAdminStatus(open ? project.id : undefined);
  // Only compute the diff while the dialog is open (it re-reads on each open).
  const {
    data: pending,
    isPending: loadingChanges,
    isFetching: refreshingChanges,
    isError: preflightFailed,
    refetch: refreshPreflight,
  } = usePendingChanges(project.id, { enabled: open });

  const [message, setMessage] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [shownChanges, setShownChanges] = useState(ROW_STEP);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const publishInFlight = useRef(false);
  // The dialog opens on its primary action, not on the optional note.
  const primaryAction = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const attemptToken = useRef(0);
  const mounted = useRef(true);
  const currentlyOpen = useRef(open);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      attemptToken.current += 1;
    };
  }, []);

  useLayoutEffect(() => {
    currentlyOpen.current = open;
    if (!open) {
      attemptToken.current += 1;
      publishInFlight.current = false;
      setPreparing(false);
      setShownChanges(ROW_STEP);
    }
  }, [open]);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      attemptToken.current += 1;
      publishInFlight.current = false;
      setPreparing(false);
    }
    onOpenChange(nextOpen);
  };

  // Sort: added → modified → removed, then by path, and only name the language
  // when the site is multilingual (otherwise it is just noise).
  const { sorted, multiLang } = useMemo(() => {
    const changes = pending?.changes ?? [];
    const langs = new Set(changes.map((c) => c.languageCode).filter(Boolean));
    const ordered = [...changes].sort((a, b) => STATUS_META[a.status].order - STATUS_META[b.status].order || a.path.localeCompare(b.path));
    return { sorted: ordered, multiLang: langs.size > 1 };
  }, [pending]);

  const count = sorted.length;
  const redirectIssues = pending?.redirectIssues ?? [];
  const checks = pending?.checks ?? [];
  // Version names for the checks, so same-address pages in two versions stay apart.
  const { data: branches } = useBranches(open ? project.id : undefined);
  const versionNames = useMemo(() => new Map((branches ?? []).map((branch) => [branch.id, branch.name])), [branches]);
  const checkingChanges = loadingChanges || refreshingChanges;
  // A check error is something the publish would fail on; warnings never block.
  const checksBlock = !checkingChanges && hasCheckErrors(checks);
  const neverPublished = pending?.hasBaseline === false;
  // An empty page list is not always "nothing to publish": the list only compares
  // pages, while settings, redirects and languages also ship with a publish. The
  // server says when nothing at all would change (upToDate). A first publish
  // needs at least one page to put online.
  const hasPages = sorted.some((change) => change.kind === 'PAGE');
  const nothingToPublish = !checkingChanges && !preflightFailed && (neverPublished ? !hasPages : pending?.upToDate === true);
  // Every blocked state says why, which also keeps the action focusable: a check
  // in progress included, so a background re-check never takes focus away from
  // it (a natively disabled button would drop focus to the page).
  const publishBlockedReason = checkingChanges
    ? t('publish.checking')
    : preflightFailed
      ? t('publish.preflightFailed')
      : redirectIssues.length > 0
        ? t('publish.redirectsBlocked')
        : checksBlock
          ? t('publish.checks.blockedReason')
          : nothingToPublish
            ? t(neverPublished ? 'publish.addPageFirst' : 'publish.upToDate')
            : undefined;
  const publishBlocked = checkingChanges || publishBlockedReason !== undefined;

  // Focus opens on the primary action. While the first check runs it can't take
  // focus, so the dialog itself holds it (never the optional note) and hands it to
  // the action once the check settles, unless the person has moved on already.
  const handedFocus = useRef(false);
  // What a check error blocks is fixed in its open row, so focus starts there.
  const focusStart = useCallback(
    () => (checksBlock && popup.current?.querySelector<HTMLElement>('[data-check-group] button[aria-expanded="true"]')) || primaryAction.current,
    [checksBlock],
  );
  useEffect(() => {
    if (!open) {
      handedFocus.current = false;
      return;
    }
    if (checkingChanges || handedFocus.current) return;
    handedFocus.current = true;
    const active = document.activeElement;
    if (!active || active === document.body || active === popup.current || active === primaryAction.current) focusStart()?.focus();
  }, [open, checkingChanges, focusStart]);

  const doPublish = async () => {
    if (publishInFlight.current || publishBlocked) {
      return;
    }
    const token = ++attemptToken.current;
    const isCurrentAttempt = () => mounted.current && currentlyOpen.current && attemptToken.current === token;
    publishInFlight.current = true;
    setPreparing(true);
    try {
      const allowed = await beforePublish?.();
      if (!isCurrentAttempt()) return;
      if (allowed === false) {
        publishInFlight.current = false;
        setPreparing(false);
        return;
      }
    } catch {
      if (!isCurrentAttempt()) return;
      toast.error(t('editor.saveError'), SHEET_TOAST);
      publishInFlight.current = false;
      setPreparing(false);
      return;
    }
    // A save can change redirects or the reviewed pages. Re-read preflight
    // after the save barrier instead of publishing from a cached review.
    const latestPreflight = await refreshPreflight().catch(() => null);
    if (!isCurrentAttempt()) return;
    if (
      !latestPreflight ||
      latestPreflight.isError ||
      !latestPreflight.data ||
      (latestPreflight.data.redirectIssues?.length ?? 0) > 0 ||
      hasCheckErrors(latestPreflight.data.checks)
    ) {
      if (!latestPreflight || latestPreflight.isError || !latestPreflight.data) toast.error(t('publish.preflightFailed'), SHEET_TOAST);
      else if (hasCheckErrors(latestPreflight.data.checks)) toast.error(t('publish.checks.blockedReason'), SHEET_TOAST);
      publishInFlight.current = false;
      setPreparing(false);
      return;
    }
    if (pending?.reviewedStateHash && latestPreflight.data.reviewedStateHash !== pending.reviewedStateHash) {
      toast.error(t('publish.reviewChanged'), SHEET_TOAST);
      publishInFlight.current = false;
      setPreparing(false);
      return;
    }
    const trimmed = message.trim();
    const firstPublishAttribution = readFirstPublishAttribution();
    publish.mutate(
      {
        reviewedStateHash: latestPreflight.data.reviewedStateHash,
        ...(trimmed ? { message: trimmed } : {}),
        ...(firstPublishAttribution ? { firstPublishAttribution } : {}),
      },
      {
        onSuccess: (deployment) => {
          setMessage('');
          onOpenChange(false);
          onPublished(deployment, firstPublishAttribution);
        },
        onError: (error) => toast.error(friendlyErrorMessage(t, error, 'publish.failed'), SHEET_TOAST),
        onSettled: () => {
          if (!isCurrentAttempt()) return;
          publishInFlight.current = false;
          setPreparing(false);
        },
      },
    );
  };

  // Saving the draft, re-checking and sending the publish read as one action.
  const publishing = preparing || publish.isPending;
  const site = {
    slug: project.slug,
    // Only a domain readers can open (ownership, DNS and HTTPS).
    primaryDomain: domains.data ? pickLiveDomain(domains.data)?.domain : undefined,
  };
  const changeKey = useCallback((change: PendingChange) => `${change.id}:${change.status}`, []);
  const selectedChange = sorted.find((change) => changeKey(change) === selectedKey) ?? sorted[0] ?? null;

  useEffect(() => {
    if (sorted.length === 0) {
      setSelectedKey(null);
      setReviewing(false);
      return;
    }
    const first = sorted[0];
    if (first && (!selectedKey || !sorted.some((change) => changeKey(change) === selectedKey))) {
      setSelectedKey(changeKey(first));
    }
  }, [sorted, selectedKey, changeKey]);

  const hasChanges = count > 0 && !(neverPublished && !hasPages);
  // Navigation groups change too: only call them pages when they all are.
  const changesTitle = !hasChanges
    ? t('publish.changes')
    : neverPublished
      ? t('publish.firstPublishHint')
      : sorted.every((change) => change.kind === 'PAGE')
        ? t('publish.pagesChanged', plural(count))
        : t('pending.count', plural(count));

  // One scroll region between a fixed header and footer: Publish and Cancel stay
  // on screen, and the checks are never a scroller inside a scroller.
  return (
    <Sheet open={open} onOpenChange={handleOpenChange}>
      <SheetContent
        className={cn(
          'gap-0 p-0 data-[side=right]:w-full',
          reviewing ? 'data-[side=right]:sm:max-w-[min(64rem,100vw)]' : 'data-[side=right]:sm:max-w-[37.5rem]',
        )}
        data-testid="publish-sheet"
        initialFocus={() => {
          const start = focusStart();
          return start && !start.matches(':disabled') ? start : popup.current;
        }}
        ref={popup}
        showCloseButton={false}
        side="right"
      >
        <SheetHeader className="shrink-0 gap-1 border-border border-b px-5 py-4 sm:px-6">
          {reviewing ? (
            <div className="flex items-center justify-between gap-3">
              <SheetTitle className="sr-only">{t('publish.reviewTitle')}</SheetTitle>
              <SheetDescription className="sr-only">{t('publish.reviewSubtitle')}</SheetDescription>
              <Button variant="ghost" size="sm" className="-ms-2" onClick={() => setReviewing(false)}>
                <ArrowLeft className="size-4 rtl:-scale-x-100" /> {t('publish.backToSummary')}
              </Button>
              <TooltipButton
                disabled={publishBlocked}
                disabledReason={publishBlockedReason}
                loading={publishing}
                onClick={doPublish}
                ref={primaryAction}
                size="sm"
              >
                <Rocket className="size-4" />
                {t('publish.now')}
              </TooltipButton>
            </div>
          ) : (
            <>
              <SheetTitle className="font-semibold text-base tracking-tight">{t('publish.title')}</SheetTitle>
              <SheetDescription className="flex flex-wrap items-baseline gap-x-3">
                <bdi>{project.name}</bdi>
                {/* A web address reads left to right in every language (otherwise Arabic
                    shows "…/docs.example.com" with the scheme clipped). */}
                <span className="break-all font-mono text-xs" dir="ltr">
                  {canonicalSiteBase(project.id, site)}
                </span>
              </SheetDescription>
            </>
          )}
        </SheetHeader>

        {reviewing && selectedChange ? (
          <div className="flex min-h-0 flex-1 flex-col sm:grid sm:grid-cols-[16rem_minmax(0,1fr)]">
            <aside className="flex max-h-[35dvh] min-h-0 flex-col border-border border-b sm:max-h-none sm:border-e sm:border-b-0">
              <div className="shrink-0 border-border border-b px-4 py-3">
                <div className="font-semibold text-sm">{t('publish.reviewTitle')}</div>
                <div className="text-muted-foreground text-xs">{t('publish.reviewSubtitle')}</div>
              </div>
              <ul className="min-h-0 flex-1 overflow-y-auto p-2">
                {sorted.map((change) => {
                  const meta = STATUS_META[change.status];
                  const Icon = meta.icon;
                  const active = changeKey(change) === changeKey(selectedChange);
                  return (
                    <li key={changeKey(change)}>
                      <button
                        aria-current={active ? 'true' : undefined}
                        type="button"
                        onClick={() => setSelectedKey(changeKey(change))}
                        className={cn(
                          'flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-start text-sm pointer-coarse:min-h-11',
                          active ? 'bg-primary/10 text-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                        )}
                      >
                        <span className={cn('grid size-5 shrink-0 place-items-center rounded-full text-white', meta.dot)}>
                          <Icon className="size-3" strokeWidth={2.5} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">
                            <bdi>{change.title || change.path}</bdi>
                          </span>
                          <span className="block truncate text-start font-mono text-xs" dir="ltr">
                            /{change.path}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </aside>
            <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-muted/30 text-foreground">
              <div className="shrink-0 border-border border-b px-5 py-4 sm:px-6">
                <p className={cn('font-medium text-sm', STATUS_META[selectedChange.status].chip)}>{t(STATUS_META[selectedChange.status].labelKey)}</p>
                <h2 className="mt-1.5 break-words font-semibold text-xl" dir="auto">
                  {selectedChange.title || selectedChange.path}
                </h2>
                <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground text-sm">
                  <span className="break-all" dir="ltr">
                    /{selectedChange.path}
                  </span>
                  {selectedChange.additions > 0 || selectedChange.deletions > 0 ? (
                    <span className="flex gap-2 font-mono text-xs tabular-nums" dir="ltr">
                      <span className="text-emerald-700 dark:text-emerald-400">+{selectedChange.additions}</span>
                      <span className="text-rose-700 dark:text-rose-400">−{selectedChange.deletions}</span>
                    </span>
                  ) : null}
                </p>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
                <ChangeLines change={selectedChange} />
              </div>
            </section>
          </div>
        ) : null}
        {/* Only hidden during a review: a half-typed search question must still be there after it. */}
        <div className="flex min-h-0 flex-1 flex-col" hidden={reviewing && selectedChange !== null}>
          <div className="min-h-0 flex-1 overflow-y-auto" data-testid="publish-body">
            <div className="flex min-h-full flex-col gap-6 px-5 py-4 sm:px-6">
              {redirectIssues.length > 0 ? (
                <div role="alert">
                  <p className="font-medium text-destructive text-sm">{t('publish.redirectsBlocked')}</p>
                  <ul className="mt-2 space-y-1.5 text-sm">
                    {redirectIssues.map((issue) => (
                      <RedirectIssue issue={issue} key={`${issue.code}-${issue.rowIndexes.join('-')}-${issue.sequence.join('-')}`} />
                    ))}
                  </ul>
                  {redirectRole.isError ? (
                    <div className="mt-3 flex flex-wrap items-center gap-2 text-sm" role="status">
                      <p>{t('publish.redirectRoleError')}</p>
                      <Button
                        className="min-h-11"
                        loading={redirectRole.retrying}
                        onClick={() => void redirectRole.retry()}
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        {t('common.retry')}
                      </Button>
                    </div>
                  ) : redirectRole.status === 'admin' ? (
                    <Link
                      className="mt-2 inline-flex min-h-11 items-center text-primary text-sm underline"
                      to="/app/projects/$projectId/settings"
                      params={{ projectId: project.id }}
                      search={{ section: 'redirects' }}
                      onClick={() => onOpenChange(false)}
                    >
                      {t('publish.editRedirects')}
                    </Link>
                  ) : redirectRole.status === 'notAdmin' ? (
                    <p className="mt-3 text-sm">{t('publish.redirectsAskAdmin')}</p>
                  ) : (
                    <p className="mt-3 text-muted-foreground text-sm" role="status">
                      {t('publish.redirectRolePending')}
                    </p>
                  )}
                </div>
              ) : null}

              {preflightFailed ? (
                <div role="alert">
                  <p className="font-medium text-destructive text-sm">{t('publish.preflightFailed')}</p>
                  <p className="mt-1 text-muted-foreground text-sm">{t('publish.preflightFailedHint')}</p>
                </div>
              ) : null}

              {/* What this publish will push live. */}
              {preflightFailed && !pending ? null : (
                <section aria-labelledby="publish-changes-heading">
                  <div className="flex min-h-11 items-center justify-between gap-3">
                    <h3 className="font-medium text-sm" id="publish-changes-heading">
                      {changesTitle}
                    </h3>
                    {hasChanges ? (
                      <Button
                        className="shrink-0 pointer-coarse:min-h-11"
                        disabled={checkingChanges}
                        onClick={() => setReviewing(true)}
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        {t('publish.reviewDiff')}
                      </Button>
                    ) : null}
                  </div>
                  {checkingChanges ? (
                    <p className="sr-only" role="status">
                      {t('publish.checking')}
                    </p>
                  ) : null}
                  {loadingChanges ? (
                    <div aria-busy="true" className="divide-y divide-border">
                      {['w-32', 'w-24', 'w-40'].map((width) => (
                        <div aria-hidden className="flex min-h-10 items-center justify-between gap-4" key={width}>
                          <Skeleton className={cn('h-4', width)} />
                          <Skeleton className="h-3 w-28" />
                        </div>
                      ))}
                    </div>
                  ) : hasChanges ? (
                    <div className="flex flex-col gap-2">
                      <ul
                        aria-busy={refreshingChanges || undefined}
                        className={cn('divide-y divide-border transition-opacity', refreshingChanges && 'opacity-60')}
                        id={changesId}
                      >
                        {sorted.slice(0, shownChanges).map((change) => (
                          <li
                            className="flex min-h-10 flex-wrap items-center justify-between gap-x-4 rounded-sm py-1.5 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                            data-row
                            key={changeKey(change)}
                            tabIndex={-1}
                          >
                            <span className="flex min-w-0 flex-wrap items-baseline gap-x-3">
                              <bdi className={cn('min-w-0 break-words', change.status === 'removed' && 'text-muted-foreground line-through')}>
                                {change.title || change.path}
                              </bdi>
                              {change.status === 'removed' ? <span className="text-destructive">{t('publish.removed')}</span> : null}
                              {multiLang && change.languageCode ? (
                                <span className="text-muted-foreground">{languageName(change.languageCode, undefined, locale)}</span>
                              ) : null}
                            </span>
                            <PagePath path={change.path} />
                          </li>
                        ))}
                      </ul>
                      <ShowMore listId={changesId} onShow={setShownChanges} shown={shownChanges} total={count} />
                    </div>
                  ) : (
                    <p className="text-muted-foreground text-sm" data-testid="publish-empty">
                      {t(neverPublished ? 'publish.addPageFirst' : pending?.upToDate ? 'publish.upToDate' : 'publish.noneHint')}
                    </p>
                  )}
                </section>
              )}

              {/* A failed re-check keeps the search questions: one may be half typed. */}
              {preflightFailed && !pending ? null : (
                <PublishChecks
                  checks={checks}
                  failed={preflightFailed}
                  intentional={pending?.intentionalApiMentions}
                  loading={loadingChanges}
                  mentionsUnchecked={pending?.apiMentionsUnchecked}
                  onFix={() => handleOpenChange(false)}
                  onRetry={() => void refreshPreflight()}
                  projectId={project.id}
                  // Advisory: their results never reach publishBlockedReason.
                  questions={(row) => (
                    <ReaderChecks
                      onNavigate={() => handleOpenChange(false)}
                      project={project}
                      ready={!checkingChanges}
                      site={site}
                      stateHash={pending?.reviewedStateHash}
                      {...row}
                    />
                  )}
                  retrying={refreshingChanges}
                  versionNames={versionNames}
                />
              )}

              {/* At the end of the sheet, so checks that arrive above don't push it down. */}
              <div className="mt-auto flex flex-col gap-2">
                <label className="font-medium text-sm" htmlFor="publish-message">
                  {t('publish.whatChanged')}
                </label>
                <Input
                  id="publish-message"
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !publish.isPending) doPublish();
                  }}
                />
              </div>
            </div>
          </div>
        </div>

        {!reviewing ? (
          <SheetFooter className="mt-0 shrink-0 flex-row gap-2.5 border-border border-t px-5 py-4 sm:px-6">
            <SheetClose render={<Button variant="outline" className="flex-none px-4 pointer-coarse:min-h-11" size="lg" />}>
              {t('common.cancel')}
            </SheetClose>
            <TooltipButton
              className="flex-1 pointer-coarse:min-h-11"
              disabled={publishBlocked}
              disabledReason={publishBlockedReason}
              loading={publishing}
              onClick={doPublish}
              ref={primaryAction}
              size="lg"
            >
              <Rocket className="size-4" />
              {t('publish.now')}
            </TooltipButton>
          </SheetFooter>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
