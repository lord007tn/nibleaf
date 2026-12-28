import { ArabicComparePage } from '@/components/marketing/arabic-comparison-page';
import { useMarketingData } from '@/components/marketing/page-data';

export const load = () => import('@/lib/comparison-page').then(({ loadComparisonPage }) => loadComparisonPage('nibleaf-vs-gitbook', 'ar'));

export const Page = ArabicNibleafVsGitbookRoute;

function ArabicNibleafVsGitbookRoute() {
  const { data, nibleafPricing, stars } = useMarketingData<typeof load>();
  return <ArabicComparePage data={data} nibleafPricing={nibleafPricing} stars={stars} />;
}
