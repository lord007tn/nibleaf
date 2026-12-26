import { Badge } from '@nibleaf/design-system/components/ui/badge';
import { Button } from '@nibleaf/design-system/components/ui/button';
import { Skeleton } from '@nibleaf/design-system/components/ui/skeleton';
import { cn } from '@nibleaf/design-system/lib/utils';
import { useT } from '@nibleaf/i18n/react';
import type { QueryClient } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { Check, Copy, Eye, FileText, Globe2, Link2Off, PenLine, Rocket, SpellCheck, TriangleAlert, X } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { z } from 'zod';
import { InlineSkeleton } from '@/components/inline-skeleton';
import { ViewOnlyBanner } from '@/components/project/view-only-notice';
import { QueryErrorState } from '@/components/query-error-state';
import { readerProblemsQueryOptions } from '@/features/site-overview/api/query-options';
import { OverviewMain } from '@/features/site-overview/components/overview-main';
import { siteOverview } from '@/features/site-overview/model/overview';
import type { AnalyticsRange, Deployment } from '@/hooks/api';
import {
  friendlyErrorMessage,
  pickLiveDomain,
  useDeployments,
  useDomains,
  usePages,
  usePendingChanges,
  useProject,
  useProjectMembers,
  usePublishAnyway,
} from '@/hooks/api';
import { analyticsTimezone, projectAnalyticsQueryOptions } from '@/hooks/api/analytics/query-options';
import { domainsQueryOptions, projectMembersQueryOptions, projectQueryOptions } from '@/hooks/api/query-options';
import { useProjectAdminStatus } from '@/hooks/use-project-admin-status';
import { prefetchRouteData } from '@/integrations/tanstack-query/query-client';
import { isolate } from '@/lib/bidi';
import { deploymentStatusLabel, deploymentStatusVariant } from '@/lib/deployment-status';
import { useFormatters } from '@/lib/format';
import { copyToClipboard } from '@/lib/invitations';
import type { SiteAdminState } from '@/lib/project-settings-access';
import { dismissNudge, isNudgeDismissed, subscribeNudgeDismissal } from '@/lib/publish-nudge-dismissal';
import { canonicalSiteBase } from '@/lib/site-seo';

const DEFAULT_ANALYTICS_RANGE: AnalyticsRange = '30d';

/** Only a live site shows them, so this waits for the site (already on its way) to say whether it is. */
async function prefetchReaderProblems(queryClient: QueryClient, projectId: string) {
  // Like prefetchRouteData: nothing is prefetched while server rendering, and the page's own query reports a failure.
  if (typeof window === 'undefined') return;
  const project = await queryClient.ensureQueryData(projectQueryOptions(projectId)).catch(() => undefined);
  if ((project?.readyPublishes ?? 0) > 0) prefetchRouteData(queryClient, readerProblemsQueryOptions(projectId));
}

export const Route = createFileRoute('/app/projects/$projectId/')({
  // The site layout's loader already starts the site, pages and publishes; add
  // what only the overview shows (the person's role, live address, reader problems, traffic).
  loader: ({ context: { queryClient }, params: { projectId } }) => {
    prefetchRouteData(queryClient, projectMembersQueryOptions(projectId));
    prefetchRouteData(queryClient, domainsQueryOptions(projectId));
    void prefetchReaderProblems(queryClient, projectId);
    // Most sites have nothing to fix and show their traffic, so it isn't left waiting for that answer.
    prefetchRouteData(queryClient, projectAnalyticsQueryOptions(projectId, DEFAULT_ANALYTICS_RANGE, analyticsTimezone()));
  },
  component: SiteOverviewPage,
});

const ACTIVITY_SKELETON_ROWS = ['a', 'b', 'c'];
const HEADER_LINK = 'inline-flex items-center break-all text-primary hover:underline pointer-coarse:min-h-11';

/** What each site opens to: what readers of a live site ran into, or the steps to a first publish. */
function SiteOverviewPage() {
  const { projectId } = Route.useParams();
  const t = useT();
  const { date } = useFormatters();
  const { data: project, isPending: projectPending, isFetching: projectFetching, refetch: refetchProject } = useProject(projectId);
  const { data: pages } = usePages(projectId);
  const membersQuery = useProjectMembers(projectId);
  const deploymentsQuery = useDeployments(projectId);
  const { data: deployments, isPending: deploymentsPending } = deploymentsQuery;
  const { data: domains, isPending: domainsPending } = useDomains(projectId);
  // Domain settings are for Admins; while that's unknown, show neither variant.
  const { status: settingsAccess, edit: editAccess } = useProjectAdminStatus(projectId);
  // Viewers read the site: they open the pages to read, and nothing here offers them a publish.
  const viewOnly = editAccess === 'viewOnly';

  const { publishing, membersFailed, deploymentsFailed, latestDeployment, failedDeployment, liveDomain, connectingDomain, showFirstPublishNudge } =
    siteOverview({
      project,
      projectPending,
      members: membersQuery.data,
      membersError: membersQuery.isError,
      deployments,
      deploymentsPending,
      deploymentsError: deploymentsQuery.isError,
      domains,
      viewOnly,
    });
  // The publish dialog uses this same resolver, including its internal URL fallback.
  const liveHref = canonicalSiteBase(projectId, { slug: project?.slug, primaryDomain: liveDomain });

  return (
    <div className="w-full min-w-0 px-4 py-6 sm:px-6 sm:py-8 xl:px-10">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        {/* The site name, not a generic "Overview" that flips to the name a moment later. */}
        <h1 className="min-w-0 break-words font-semibold text-2xl tracking-tight">
          {projectPending ? (
            <>
              <span className="sr-only">{t('overview.title')}</span>
              <InlineSkeleton className="h-8 w-48" />
            </>
          ) : (
            (project?.name ?? t('overview.title'))
          )}
        </h1>
        {publishing === 'live' ? (
          <div className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-1 text-sm">
            {/* An address reads left to right, in an RTL page too. */}
            <a className={HEADER_LINK} dir="ltr" href={liveHref} rel="noreferrer" target="_blank">
              {liveHref.replace(/^https?:\/\//, '')}
            </a>
            <Link className={HEADER_LINK} params={{ projectId }} to="/app/projects/$projectId/analytics">
              {t('overview.viewAnalytics')}
            </Link>
          </div>
        ) : publishing === 'neverPublished' ? (
          // Nothing is live to visit yet, so offer the draft preview instead of a link to an empty site.
          <div className="flex flex-wrap items-center gap-2">
            <Button
              nativeButton={false}
              render={<Link aria-label={t('project.previewDraftAria')} params={{ projectId }} to="/app/projects/$projectId/preview" />}
              size="sm"
              variant="outline"
            >
              <Eye className="size-3.5" /> {t('project.preview')}
            </Button>
            <Button nativeButton={false} render={<Link params={{ projectId }} to="/app/projects/$projectId/editor" />} size="sm">
              {viewOnly ? <FileText className="size-3.5" /> : <PenLine className="size-3.5" />}{' '}
              {viewOnly ? t('overview.viewPages') : t('overview.openEditor')}
            </Button>
          </div>
        ) : null}
      </div>
      {viewOnly ? <ViewOnlyBanner className="mt-5 rounded-lg border" /> : null}

      {/* Publish-failure triage: what blocked the last publish, with per-page
          links into the editor and a grammar-only "Publish anyway" escape hatch. */}
      {failedDeployment ? <PublishFailureCard deployment={failedDeployment} pages={pages ?? []} projectId={projectId} viewOnly={viewOnly} /> : null}

      {/* First-publish nudge: shown until the site has one READY deployment.
          Hidden while the latest attempt is FAILED (the failure card leads). */}
      {showFirstPublishNudge ? (
        <PublishNudge
          projectId={projectId}
          settingsAccess={settingsAccess}
          permissionError={
            membersFailed ? (
              <p className="mt-1 flex flex-wrap items-center gap-x-1 text-xs" role="alert">
                <span>{t('overview.nudge.permissionsError')}</span>
                <Button
                  className="h-auto px-0 py-0 text-xs underline pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                  loading={membersQuery.isFetching}
                  onClick={() => void membersQuery.refetch()}
                  size="xs"
                  type="button"
                  variant="link"
                >
                  {t('error.tryAgain')}
                </Button>
              </p>
            ) : undefined
          }
        />
      ) : null}

      {publishing === 'neverPublished' ? (
        <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
          <div className="min-w-0 rounded-xl border border-border bg-card p-5">
            <div className="flex items-center gap-3">
              <span className="grid size-9 place-items-center rounded-lg bg-primary/10 text-primary">
                <Globe2 className="size-4" />
              </span>
              <div className="min-w-0">
                <div className="font-semibold text-sm">{t('overview.live.title')}</div>
                <div className="flex items-start gap-2">
                  <p className="min-w-0 break-words text-muted-foreground text-sm">{t('overview.live.willBeLiveAt', { url: isolate(liveHref) })}</p>
                  <Button
                    aria-label={t('deploy.copyAddress')}
                    className="shrink-0 pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                    onClick={async () => {
                      if (await copyToClipboard(liveHref)) toast.success(t('settings.apiKeys.urlCopied'));
                      else toast.error(t('settings.members.copyFailed'));
                    }}
                    size="icon-sm"
                    type="button"
                    variant="ghost"
                  >
                    <Copy aria-hidden="true" className="size-3.5" />
                  </Button>
                </div>
                <p className="mt-1 text-muted-foreground text-xs">
                  {t('overview.live.availableAfterPublish')}{' '}
                  <Link
                    className="font-medium text-primary hover:underline"
                    params={{ projectId }}
                    search={{ publish: true }}
                    to="/app/projects/$projectId/editor"
                  >
                    {t('project.publish')}
                  </Link>
                </p>
              </div>
            </div>
          </div>
          <div className="rounded-xl border border-border bg-card p-5">
            <div className="mb-3 flex items-center justify-between gap-3">
              <h2 className="font-semibold text-sm">{t('overview.activity.title')}</h2>
              <div className="flex items-center gap-3">
                {latestDeployment ? (
                  <Badge variant={deploymentStatusVariant(latestDeployment.status)}>{deploymentStatusLabel(latestDeployment.status, t)}</Badge>
                ) : null}
                {/* The full history: every publish, what each changed, and Restore. */}
                <Link
                  className="text-primary text-xs hover:underline"
                  data-testid="activity-view-all"
                  params={{ projectId }}
                  to="/app/projects/$projectId/publishes"
                >
                  {t('overview.activity.viewAll')}
                </Link>
              </div>
            </div>
            <div aria-busy={deploymentsPending || undefined} className="flex flex-col gap-2">
              {deploymentsPending ? (
                <>
                  <p className="sr-only" role="status">
                    {t('common.loading')}
                  </p>
                  {/* Shaped like an activity line: version, message, date. */}
                  {ACTIVITY_SKELETON_ROWS.map((row) => (
                    <div aria-hidden className="flex h-5 items-center justify-between gap-3" key={row}>
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <Skeleton className="h-4 w-8 shrink-0" />
                        <Skeleton className="h-4 w-1/2" />
                      </div>
                      <Skeleton className="h-3 w-16 shrink-0" />
                    </div>
                  ))}
                </>
              ) : null}
              {deploymentsFailed ? <QueryErrorState onRetry={() => void deploymentsQuery.refetch()} retrying={deploymentsQuery.isFetching} /> : null}
              {(deployments ?? []).slice(0, 3).map((deployment) => (
                // Each line opens that version: what it changed, and Restore.
                <Link
                  className="-mx-1.5 flex items-center justify-between gap-3 rounded-md px-1.5 text-sm hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring"
                  data-testid="activity-row"
                  key={deployment.id}
                  params={{ projectId, deploymentId: deployment.id }}
                  to="/app/projects/$projectId/publishes/$deploymentId"
                >
                  {/* The version tag is code (always LTR); commit messages are free
                    text in whatever language the author wrote, so they resolve
                    their own direction and truncate on their own end. */}
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="shrink-0 font-medium" dir="ltr">
                      v{deployment.version}
                    </span>
                    {/* None of these went live: a site with a finished publish shows its readers instead. */}
                    <Badge className="shrink-0" variant={deploymentStatusVariant(deployment.status)}>
                      {deploymentStatusLabel(deployment.status, t)}
                    </Badge>
                    {deployment.commitMessage ? (
                      <span className="min-w-0 truncate text-muted-foreground" dir="auto">
                        {deployment.commitMessage}
                      </span>
                    ) : null}
                  </div>
                  <span className="shrink-0 text-muted-foreground text-xs">{date(deployment.completedAt ?? deployment.createdAt)}</span>
                </Link>
              ))}
              {deployments && deployments.length === 0 ? <p className="text-muted-foreground text-sm">{t('overview.activity.empty')}</p> : null}
            </div>
          </div>
        </div>
      ) : null}

      {publishing === 'unknown' ? (
        <div className="mt-6">
          <QueryErrorState
            onRetry={() => {
              void refetchProject();
              void deploymentsQuery.refetch();
            }}
            retrying={projectFetching || deploymentsQuery.isFetching}
            title={t('overview.live.loadError')}
          />
        </div>
      ) : (
        <OverviewMain
          className="mt-6"
          connectingDomain={connectingDomain}
          domainsPending={domainsPending}
          // Another site starts from its own first rows and range.
          key={projectId}
          initialRange={DEFAULT_ANALYTICS_RANGE}
          live={publishing === 'loading' ? undefined : publishing === 'live'}
          projectId={projectId}
        />
      )}
    </div>
  );
}

const publishIssuesOf = (deployment: Deployment) => {
  const details = (deployment as Deployment & { errorDetails?: unknown }).errorDetails;
  if (!Array.isArray(details)) {
    return [];
  }
  return details.flatMap((issue) => {
    const parsed = z
      .object({
        type: z.enum(['broken-link', 'grammar']),
        pageTitle: z.string(),
        pagePath: z.string(),
        detail: z.string(),
      })
      .safeParse(issue);
    return parsed.success ? [parsed.data] : [];
  });
};

/** Why the last publish failed: the structured check issues, each linking into
 *  the editor, plus "Publish anyway" when only the grammar linter is blocking. */
function PublishFailureCard({
  projectId,
  deployment,
  pages,
  viewOnly,
}: {
  projectId: string;
  deployment: Deployment;
  pages: Array<{ id: string; path: string }>;
  viewOnly: boolean;
}) {
  const t = useT();
  const issues = publishIssuesOf(deployment);
  const grammarOnly = issues.length > 0 && issues.every((issue) => issue.type === 'grammar');

  const publishAnyway = usePublishAnyway(projectId);
  const publishAnywayWithFeedback = () => {
    publishAnyway.mutate(deployment.id, {
      onSuccess: () => {
        toast.success(t('overview.publishFailed.queued'));
      },
      // Server text is English and technical; say what happened in plain words.
      onError: (error) => toast.error(friendlyErrorMessage(t, error, 'overview.publishFailed.error')),
    });
  };

  // Map a check issue's page path back to the draft page, for an editor deep link.
  const pageIdFor = (issuePath: string): string | undefined => {
    const clean = issuePath.replace(/^\/+/, '');
    return pages.find((page) => page.path === clean)?.id;
  };

  return (
    <div className="mt-6 rounded-xl border border-destructive/30 bg-destructive/5">
      <div className="flex flex-wrap items-center gap-3 px-5 py-4">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-destructive/10 text-destructive">
          <TriangleAlert className="size-4" />
        </span>
        <div className="min-w-0 flex-1 leading-snug">
          <div className="font-semibold text-sm">{t('overview.publishFailed.title', { version: deployment.version })}</div>
          <p className="mt-0.5 text-muted-foreground text-sm">
            {deployment.errorDetails && !Array.isArray(deployment.errorDetails) && deployment.errorDetails.reason === 'review_stale'
              ? t('publish.reviewChanged')
              : grammarOnly
                ? t('overview.publishFailed.grammarOnly')
                : t('overview.publishFailed.body')}
          </p>
        </div>
        {grammarOnly ? (
          <Button
            disabled={viewOnly}
            loading={publishAnyway.isPending}
            loadingText={t('overview.publishFailed.publishing')}
            onClick={publishAnywayWithFeedback}
            size="sm"
            title={viewOnly ? t('access.viewOnly.publish') : undefined}
          >
            <Rocket className="size-3.5" />
            {t('overview.publishFailed.publishAnyway')}
          </Button>
        ) : null}
      </div>
      {issues.length > 0 ? (
        <ul className="divide-y divide-border border-border border-t">
          {issues.map((issue) => {
            const pageId = pageIdFor(issue.pagePath);
            return (
              <li key={`${issue.type}-${issue.pagePath}-${issue.detail}`} className="flex items-start gap-3 px-5 py-2.5 text-sm">
                <span className="mt-0.5 shrink-0 text-muted-foreground">
                  {issue.type === 'broken-link' ? <Link2Off className="size-3.5" /> : <SpellCheck className="size-3.5" />}
                </span>
                <div className="min-w-0 flex-1 leading-snug">
                  {pageId ? (
                    <Link
                      className="font-medium hover:underline"
                      to="/app/projects/$projectId/editor"
                      params={{ projectId }}
                      search={{ page: pageId }}
                    >
                      {issue.pageTitle || issue.pagePath}
                    </Link>
                  ) : (
                    <span className="font-medium">{issue.pageTitle || issue.pagePath}</span>
                  )}
                  <span className="ms-2 text-muted-foreground">{issue.detail}</span>
                </div>
                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-medium text-muted-foreground text-xs uppercase tracking-wide">
                  {issue.type === 'broken-link' ? t('overview.publishFailed.type.brokenLink') : t('overview.publishFailed.type.grammar')}
                </span>
              </li>
            );
          })}
        </ul>
      ) : deployment.error ? (
        // The worker's reason is English and technical: say what to do, keep the reason for support.
        <div className="border-border border-t px-5 py-3 text-sm">
          <p className="text-muted-foreground">{t('overview.publishFailed.unknown')}</p>
          <details className="mt-2 text-muted-foreground text-xs">
            <summary className="cursor-pointer select-none">{t('overview.publishFailed.technicalDetails')}</summary>
            <code className="mt-1.5 block whitespace-pre-wrap break-words" dir="ltr">
              {deployment.error}
            </code>
          </details>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Whether this site's checklist was dismissed, read during render. It used to
 * start hidden and appear after an effect, which pushed the whole page down on
 * every visit. The server render shows it (most new sites haven't dismissed it);
 * a dismissed one is hidden at hydration. A dismissal in another tab applies here too.
 */
function useNudgeDismissed(projectId: string) {
  return useSyncExternalStore(
    subscribeNudgeDismissal,
    () => isNudgeDismissed(projectId),
    () => false,
  );
}

/** First-publish checklist: shown until the site has a READY deployment. */
function PublishNudge({
  projectId,
  settingsAccess,
  permissionError,
}: {
  projectId: string;
  settingsAccess: SiteAdminState;
  permissionError?: React.ReactNode;
}) {
  const t = useT();
  const dismissed = useNudgeDismissed(projectId);
  const { count } = useFormatters();
  const content = usePendingChanges(projectId, { enabled: !dismissed });
  const domains = useDomains(projectId);
  const editDone = content.data?.hasRealContent === true;
  const domainDone = (domains.data?.length ?? 0) > 0;
  const domainConnecting = domainDone && !pickLiveDomain(domains.data ?? []);
  const progressKnown = content.data?.hasRealContent !== undefined && domains.data !== undefined;
  const doneCount = Number(editDone) + Number(domainDone);
  if (dismissed) {
    return null;
  }
  const dismiss = () => dismissNudge(projectId);

  return (
    <div className="relative mt-6 rounded-xl border border-primary/30 bg-primary/5 p-5">
      <button
        type="button"
        onClick={dismiss}
        aria-label={t('overview.nudge.dismiss')}
        title={t('overview.nudge.dismiss')}
        className="absolute end-3 top-3 cursor-pointer rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <X className="size-4" />
      </button>
      <div className="flex items-center gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
          <Rocket className="size-4" />
        </span>
        <div className="leading-snug">
          <div className="font-semibold text-sm">{t('overview.nudge.title')}</div>
          <p className="mt-0.5 text-muted-foreground text-sm">{t('overview.nudge.body')}</p>
          <p aria-atomic="true" className="mt-0.5 text-muted-foreground text-sm" role="status">
            {progressKnown ? t('overview.nudge.progress', count(doneCount)) : null}
          </p>
        </div>
      </div>
      <ol className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <NudgeStep
          n={1}
          done={editDone}
          current={content.data?.hasRealContent === false}
          title={t('overview.nudge.step1')}
          desc={t('overview.nudge.step1Desc')}
        >
          <Link className="absolute inset-0" aria-label={t('overview.nudge.step1')} to="/app/projects/$projectId/editor" params={{ projectId }} />
        </NudgeStep>
        <NudgeStep n={2} current={editDone} title={t('overview.nudge.step2')} desc={t('overview.nudge.step2Desc')}>
          <Link
            className="absolute inset-0"
            aria-label={t('overview.nudge.step2')}
            to="/app/projects/$projectId/editor"
            params={{ projectId }}
            search={{ publish: true }}
          />
        </NudgeStep>
        <NudgeStep
          n={3}
          done={domainDone}
          title={t('overview.nudge.step3')}
          desc={
            <>
              {t('overview.nudge.step3Desc')}
              {domainConnecting ? <p className="mt-1">{t('overview.nudge.connecting')}</p> : null}
              {settingsAccess === 'notAdmin' ? <p className="mt-1">{t('overview.settings.askAdmin')}</p> : null}
              {permissionError}
            </>
          }
        >
          {settingsAccess === 'admin' ? (
            <Link
              className="absolute inset-0"
              aria-label={t('overview.nudge.step3')}
              to="/app/projects/$projectId/settings"
              params={{ projectId }}
              search={{ section: 'domain' }}
            />
          ) : null}
        </NudgeStep>
      </ol>
    </div>
  );
}

function NudgeStep({
  n,
  done,
  current,
  title,
  desc,
  children,
}: {
  n: number;
  done?: boolean;
  current?: boolean;
  title: string;
  desc: React.ReactNode;
  children: React.ReactNode;
}) {
  const t = useT();
  return (
    <li
      aria-current={current ? 'step' : undefined}
      className={cn(
        'relative flex items-start gap-3 rounded-lg border border-border bg-card p-3.5 transition-colors focus-within:ring-3 focus-within:ring-ring/50 hover:bg-muted/40 [&_a]:outline-none',
        current && 'border-primary',
      )}
    >
      <span className="grid size-6 shrink-0 place-items-center rounded-full bg-primary/10 font-semibold text-primary text-xs">
        {/* Named with its step, so a list of checks says which ones are finished. */}
        {done ? <Check aria-label={t('overview.nudge.stepDone', { step: title })} className="size-4" role="img" /> : n}
      </span>
      <div className="min-w-0 leading-snug">
        <div className="font-medium text-sm">{title}</div>
        <div className="mt-0.5 text-muted-foreground text-xs">{desc}</div>
      </div>
      {children}
    </li>
  );
}
