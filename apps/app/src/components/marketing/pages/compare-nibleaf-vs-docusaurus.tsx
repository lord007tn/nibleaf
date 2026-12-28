import { ComparePage } from '@/components/marketing/comparison-page';
import { useMarketingData } from '@/components/marketing/page-data';

export const load = () => import('@/lib/comparison-page').then(({ loadComparisonPage }) => loadComparisonPage('nibleaf-vs-docusaurus', 'en'));

export const Page = NibleafVsDocusaurusRoute;

function NibleafVsDocusaurusRoute() {
  const { data, nibleafPricing, stars } = useMarketingData<typeof load>();
  return <ComparePage data={data} nibleafPricing={nibleafPricing} stars={stars} />;
}
