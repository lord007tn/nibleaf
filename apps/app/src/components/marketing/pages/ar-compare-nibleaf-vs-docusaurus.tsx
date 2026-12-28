import { ArabicComparePage } from '@/components/marketing/arabic-comparison-page';
import { useMarketingData } from '@/components/marketing/page-data';

export const load = () => import('@/lib/comparison-page').then(({ loadComparisonPage }) => loadComparisonPage('nibleaf-vs-docusaurus', 'ar'));

export const Page = ArabicNibleafVsDocusaurusRoute;

function ArabicNibleafVsDocusaurusRoute() {
  const { data, nibleafPricing, stars } = useMarketingData<typeof load>();
  return <ArabicComparePage data={data} nibleafPricing={nibleafPricing} stars={stars} />;
}
