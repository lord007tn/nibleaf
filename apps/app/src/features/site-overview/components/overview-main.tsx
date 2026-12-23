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
 * The overview's one main region. A live site shows what readers ran into, or
 * its traffic when there is nothing to fix; a site that was never published has
 * no readers yet and shows only the chart.
 */
export function OverviewMain({
  projectId,
  live,
  initialRange,
  className,
}: {
  projectId: string;
  /** Undefined while it isn't known yet. */
  live: boolean | undefined;
  /** The range the route's loader already asked for. */
  initialRange: AnalyticsRange;
  className?: string;
}) {
  const t = useT();
  const region = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState<AnalyticsRange>(initialRange);
  const { status: settingsAccess, edit: editAccess } = useProjectAdminStatus(projectId);
  const readerProblems = useReaderProblems(projectId, live === true);
  const analytics = useProjectAnalytics(projectId, range);

  const problems = readerProblems.data?.problems ?? [];
  const sources = readerProblems.data?.sources;
  const coverage = attentionCoverage(sources);
  // Wait for whatever the region will end up showing, so it changes once.
  const loading =
    live === undefined || (live && (readerProblems.isPending || (problems.length > 0 ? editAccess === 'pending' : analytics.isPending)));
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

  let content: ReactNode;
  if (loading) content = <MainSkeleton />;
  else if (live && problems.length > 0)
    content = (
      <>
        <NeedsAttention
          onDismissing={() => {
            dismissing.current = true;
          }}
          problems={problems}
          projectId={projectId}
          viewOnly={editAccess === 'viewOnly'}
        />
        {coverage === 'failed' ? checkAgain : null}
      </>
    );
  else
    content = (
      <>
        {/* One message per outage: while traffic is unknown too, its own Try again reads both. */}
        {live && coverage === 'failed' && !trafficUnknown ? checkAgain : null}
        {live && coverage === 'clear' ? (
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

/** One line about the reader problems, with what can be done about it. */
function StatusLine({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2 text-sm">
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
