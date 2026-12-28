import { ArabicComparePage } from '@/components/marketing/arabic-comparison-page';
import { useMarketingData } from '@/components/marketing/page-data';

export const load = () => import('@/lib/comparison-page').then(({ loadComparisonPage }) => loadComparisonPage('nibleaf-vs-mintlify', 'ar'));

export const Page = ArabicNibleafVsMintlifyRoute;

function ArabicNibleafVsMintlifyRoute() {
  const { data, nibleafPricing, stars } = useMarketingData<typeof load>();
  return <ArabicComparePage data={data} nibleafPricing={nibleafPricing} stars={stars} />;
}
