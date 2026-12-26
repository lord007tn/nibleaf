import { Button } from '@nibleaf/design-system/components/ui/button';
import { DataList, DataListEmpty, DataListItem, DataListSkeleton } from '@nibleaf/design-system/components/ui/data-list';
import { EmptyState } from '@nibleaf/design-system/components/ui/empty-state';
import { PageContainer } from '@nibleaf/design-system/components/ui/page-container';
import { PageHeader } from '@nibleaf/design-system/components/ui/page-header';
import { SegmentedControl, SegmentedControlItem } from '@nibleaf/design-system/components/ui/segmented-control';
import { useT } from '@nibleaf/i18n/react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { ChevronRight, FileDiff } from 'lucide-react';
import { QueryErrorState } from '@/components/query-error-state';
import { proposalsQueryOptions } from '../api/query-options';
import { ProposalBadge } from './proposal-badge';
import { ProposalPeople } from './proposal-people';

/** The site's proposals, the latest activity first. */
export default function ProposalsPage() {
  const { projectId } = useParams({ from: '/app/projects/$projectId/proposals/' });
  const status = useSearch({ from: '/app/projects/$projectId/proposals/' }).status ?? 'open';
  const navigate = useNavigate();
  const t = useT();
  const proposals = useInfiniteQuery(proposalsQueryOptions(projectId, status));
  const items = proposals.data?.pages.flatMap((page) => page.items) ?? [];
  const show = (next: 'open' | 'closed') =>
    void navigate({ to: '/app/projects/$projectId/proposals', params: { projectId }, search: next === 'closed' ? { status: next } : {} });

  return (
    <PageContainer width="wide">
      <PageHeader
        actions={
          <SegmentedControl aria-label={t('proposals.filter')} role="group">
            <SegmentedControlItem active={status === 'open'} onClick={() => show('open')}>
              {t('proposals.open')}
            </SegmentedControlItem>
            <SegmentedControlItem active={status === 'closed'} onClick={() => show('closed')}>
              {t('proposals.closed')}
            </SegmentedControlItem>
          </SegmentedControl>
        }
        title={t('proposals.title')}
      />
      {proposals.isPending ? (
        <DataListSkeleton bordered loadingLabel={t('common.loading')} rows={5} withLeading={false} />
      ) : proposals.isError && items.length === 0 ? (
        <QueryErrorState onRetry={() => void proposals.refetch()} retrying={proposals.isFetching} />
      ) : items.length === 0 ? (
        <DataListEmpty bordered>
          <EmptyState headingLevel={2} icon={<FileDiff />} title={t(status === 'open' ? 'proposals.emptyOpen' : 'proposals.emptyClosed')} />
        </DataListEmpty>
      ) : (
        <div className="flex flex-col gap-4">
          <DataList aria-label={t('proposals.title')} bordered>
            {items.map((item) => (
              <DataListItem
                badges={<ProposalBadge state={item.state} />}
                className="relative hover:bg-muted/50"
                description={<ProposalPeople author={item.author} reviewer={item.reviewer} />}
                key={item.id}
                title={
                  // The link covers the whole row.
                  <Link
                    className="after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-ring focus-visible:after:-outline-offset-2"
                    dir="auto"
                    params={{ projectId, proposalId: item.id }}
                    to="/app/projects/$projectId/proposals/$proposalId"
                  >
                    {item.title}
                  </Link>
                }
                trailing={<ChevronRight aria-hidden className="size-4 self-center text-muted-foreground rtl:rotate-180" />}
              />
            ))}
          </DataList>
          {proposals.hasNextPage ? (
            <Button className="self-start" loading={proposals.isFetchingNextPage} onClick={() => void proposals.fetchNextPage()} variant="outline">
              {t('editor.history.more')}
            </Button>
          ) : null}
        </div>
      )}
    </PageContainer>
  );
}
