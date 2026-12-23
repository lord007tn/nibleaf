import { Button } from '@nibleaf/design-system/components/ui/button';
import { Skeleton, SkeletonListRow } from '@nibleaf/design-system/components/ui/skeleton';
import { cn } from '@nibleaf/design-system/lib/utils';
import { useT } from '@nibleaf/i18n/react';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { ViewsAreaChart } from '@/components/analytics/views-area-chart';
import { QueryErrorState } from '@/components/query-error-state';
import type { AnalyticsRange } from '@/hooks/api';
import { useProjectAnalytics } from '@/hooks/api/analytics';
import { useProjectAdminStatus } from '@/hooks/use-project-admin-status';
import { useReaderProblems } from '../api/hooks';
import { attentionCoverage } from '../model/attention';
import { NeedsAttention } from './needs-attention';

const SKELETON_ROWS = ['a', 'b', 'c'];

/**
 * The overview's one main region. A live site shows what needs attention (what
 * readers ran into, and for Admins a custom domain that isn't connected yet), or
 * its traffic when there is nothing to fix; a site that was never published has
 * no readers yet and shows only the chart.
 */
export function OverviewMain({
  projectId,
  live,
  connectingDomain,
  domainsPending,
  initialRange,
  className,
}: {
  projectId: string;
  /** Undefined while it isn't known yet. */
  live: boolean | undefined;
  /** The custom domain still being set up; null when there is none, undefined when that isn't known. */
  connectingDomain: string | null | undefined;
  domainsPending: boolean;
  /** The range the route's loader already asked for. */
  initialRange: AnalyticsRange;
  className?: string;
}) {
  const t = useT();
  const region = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState<AnalyticsRange>(initialRange);
  const { status: settingsAccess, edit: editAccess, retrying: roleRetrying, retry: retryRole } = useProjectAdminStatus(projectId);
  // Asking for the role again makes it pending: what is already shown stays, locked.
  const [roleRetried, setRoleRetried] = useState(false);
  const readerProblems = useReaderProblems(projectId, live === true);
  const analytics = useProjectAnalytics(projectId, range);

  const problems = readerProblems.data?.problems ?? [];
  const sources = readerProblems.data?.sources;
  const coverage = attentionCoverage(sources);
  // Only Admins can finish it.
  const domainToFinish = settingsAccess === 'admin' && connectingDomain ? connectingDomain : undefined;
  const listing = problems.length > 0 || domainToFinish !== undefined;
  const rolePending = editAccess === 'pending' && !roleRetried;
  const roleUnknown = editAccess === 'unknown' || (editAccess === 'pending' && roleRetried);
  // Wait for whatever the region will end up showing, so it changes once.
  const loading =
    live === undefined ||
    (live &&
      (readerProblems.isPending ||
        domainsPending ||
        (rolePending && (problems.length > 0 || Boolean(connectingDomain))) ||
        (!listing && analytics.isPending)));
  // A failed request and an analytics outage (a successful "unavailable" response) are both unknown, never "no traffic".
  const trafficUnknown = analytics.isError || analytics.data?.availability === 'unavailable';

  // A dismissed row takes the focused menu button with it, and the last one the
  // whole list: focus goes to the region, which stays.
  const dismissing = useRef(false);
  const listed = problems.length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the rows change
  useEffect(() => {
    if (dismissing.current && document.activeElement === document.body) region.current?.focus({ preventScroll: true });
    dismissing.current = false;
  }, [listed]);

  const checkAgain = (
    <StatusLine
      action={
        <Button loading={readerProblems.isFetching} onClick={() => void readerProblems.refetch()} size="sm" type="button" variant="outline">
          {t('error.tryAgain')}
        </Button>
      }
    >
      {t('overview.attention.partial')}
    </StatusLine>
  );

  const askRoleAgain = () => {
    setRoleRetried(true);
    void retryRole();
  };
  // Every change stays locked while the role is unknown, so say why and offer a way out.
  const roleLine = (
    <StatusLine
      action={
        <Button loading={roleRetrying} onClick={askRoleAgain} size="sm" type="button" variant="outline">
          {t('error.tryAgain')}
        </Button>
      }
      alert
    >
      {t('overview.nudge.permissionsError')}
    </StatusLine>
  );

  let content: ReactNode;
  if (loading) content = <MainSkeleton />;
  else if (live && listing)
    content = (
      <>
        {roleUnknown ? roleLine : null}
        <NeedsAttention
          connectingDomain={domainToFinish}
          onDismissing={() => {
            dismissing.current = true;
          }}
          problems={problems}
          projectId={projectId}
          viewOnly={editAccess !== 'edit'}
        />
        {coverage === 'failed' ? checkAgain : null}
      </>
    );
  else
    content = (
      <>
        {/* One message per outage: while traffic is unknown too, its own Try again reads everything. */}
        {live && roleUnknown && !trafficUnknown ? roleLine : null}
        {live && coverage === 'failed' && !trafficUnknown ? checkAgain : null}
        {/* Anyone who can't finish the domain, or whose domains didn't load, isn't told that all is well. */}
        {live && coverage === 'clear' && connectingDomain === null ? (
          <StatusLine
            action={
              sources?.search === 'off' && settingsAccess === 'admin' ? (
                <Link className="text-primary hover:underline" params={{ projectId }} to="/app/projects/$projectId/analytics/search">
                  {t('analytics.search.enable.action')}
                </Link>
              ) : null
            }
          >
            {t('overview.attention.empty')}
          </StatusLine>
        ) : null}
        {trafficUnknown ? (
          <QueryErrorState
            description={analytics.isError ? undefined : t('analytics.state.unavailable.body')}
            onRetry={() => {
              void analytics.refetch();
              if (live && coverage === 'failed') void readerProblems.refetch();
              if (live && roleUnknown) askRoleAgain();
            }}
            retrying={analytics.isFetching}
            title={analytics.isError ? undefined : t('analytics.state.unavailable.title')}
          />
        ) : null}
        <ViewsAreaChart
          data={analytics.data?.timeseries ?? []}
          // "Publish a site and share it" reads wrong once the site is live.
          empty={live ? t('overview.viewsEmptyLive') : undefined}
          loading={analytics.isPending}
          onRangeChange={setRange}
          range={range}
          refreshing={analytics.isPlaceholderData}
          title={t('overview.viewsTitle')}
          unavailable={trafficUnknown}
        />
      </>
    );

  return (
    // As tall as the status line and the chart, the taller first paint of the two outcomes.
    <div className={cn('flex min-h-109 flex-col gap-4 outline-none sm:min-h-102', className)} ref={region} tabIndex={-1}>
      {content}
    </div>
  );
}

/** One line about what the region could check, with what can be done about it. */
function StatusLine({ children, action, alert }: { children: ReactNode; action?: ReactNode; alert?: boolean }) {
  return (
    <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2 text-sm" role={alert ? 'alert' : undefined}>
      <p>{children}</p>
      {action}
    </div>
  );
}

function MainSkeleton() {
  const t = useT();
  return (
    <div aria-busy="true">
      <p className="sr-only" role="status">
        {t('common.loading')}
      </p>
      <Skeleton className="h-7 w-40" />
      <div aria-hidden className="mt-2 divide-y divide-border">
        {SKELETON_ROWS.map((row) => (
          <SkeletonListRow className="min-h-18" key={row} withIcon={false} />
        ))}
      </div>
    </div>
  );
}
