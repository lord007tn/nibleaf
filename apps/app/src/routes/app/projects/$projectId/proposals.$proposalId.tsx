import { createFileRoute } from '@tanstack/react-router';
import { proposalQueryOptions } from '@/features/change-proposals/api/query-options';
import ProposalPage from '@/features/change-proposals/components/proposal-page';
import { prefetchRouteData } from '@/integrations/tanstack-query/query-client';
import { flag, readSearch } from '@/lib/search-params';

export const Route = createFileRoute('/app/projects/$projectId/proposals/$proposalId')({
  validateSearch: (search) => readSearch(search, { edit: flag }),
  loader: ({ context: { queryClient }, params: { projectId, proposalId } }) => {
    prefetchRouteData(queryClient, proposalQueryOptions(projectId, proposalId));
  },
  // A component imported as is: the code splitter moves it (and its imports)
  // out of the route tree, which every page, published docs included, loads.
  component: ProposalPage,
});
