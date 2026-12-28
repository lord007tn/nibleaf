import { ComparePage } from '@/components/marketing/comparison-page';
import { useMarketingData } from '@/components/marketing/page-data';

export const load = () => import('@/lib/comparison-page').then(({ loadComparisonPage }) => loadComparisonPage('nibleaf-vs-gitbook', 'en'));

export const Page = NibleafVsGitbookRoute;

function NibleafVsGitbookRoute() {
  const { data, nibleafPricing, stars } = useMarketingData<typeof load>();
  return <ComparePage data={data} nibleafPricing={nibleafPricing} stars={stars} />;
}
