import { createFileRoute } from '@tanstack/react-router';
import { MarketingPage } from '@/components/marketing/routes';

// A marketing route: its pages, loaders and heads live in the marketing route
// table (components/marketing/routes.tsx), which loads with this route, not in
// the router tree every published docs page hydrates (#345). One route serves
// the Arabic use cases, comparisons and alternatives, because each route adds to
// that tree; the table answers 404 for every other section.
export const Route = createFileRoute('/ar/$section/$slug')({
  loader: ({ location }) => import('@/components/marketing/routes').then((routes) => routes.loadMarketingPage(location.pathname)),
  head: ({ loaderData }) => loaderData?.head ?? {},
  component: ArabicSectionRoute,
});

function ArabicSectionRoute() {
  return <MarketingPage data={Route.useLoaderData()} />;
}
