import { createFileRoute } from '@tanstack/react-router';
import NewProposalPage from '@/features/change-proposals/components/new-proposal-page';
import { projectMembersQueryOptions } from '@/hooks/api/query-options';
import { prefetchRouteData } from '@/integrations/tanstack-query/query-client';
import { boundedText, readSearch } from '@/lib/search-params';

export const Route = createFileRoute('/app/projects/$projectId/proposals/new')({
  validateSearch: (search) => readSearch(search, { pageId: boundedText(1) }),
  // The published page is not prefetched: the form reads it fresh each time it opens.
  loader: ({ context: { queryClient }, params: { projectId } }) => {
    prefetchRouteData(queryClient, projectMembersQueryOptions(projectId));
  },
  // A component imported as is: the code splitter moves it (and its imports)
  // out of the route tree, which every page, published docs included, loads.
  component: NewProposalPage,
});
