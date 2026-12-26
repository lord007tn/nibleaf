import { createFileRoute } from '@tanstack/react-router';
import { proposalsQueryOptions } from '@/features/change-proposals/api/query-options';
import ProposalsPage from '@/features/change-proposals/components/proposals-page';
import { oneOf, readSearch } from '@/lib/search-params';

export const Route = createFileRoute('/app/projects/$projectId/proposals/')({
  validateSearch: (search) => readSearch(search, { status: oneOf(['closed']) }),
  loaderDeps: ({ search }) => ({ status: search.status ?? ('open' as const) }),
  // Start the first page on navigation (or link hover) without holding it: the
  // list renders its skeleton at once.
  loader: ({ context: { queryClient }, params: { projectId }, deps: { status } }) => {
    if (typeof window !== 'undefined') void queryClient.prefetchInfiniteQuery(proposalsQueryOptions(projectId, status));
  },
  // A component imported as is: the code splitter moves it (and its imports)
  // out of the route tree, which every page, published docs included, loads.
  component: ProposalsPage,
});
