import { ArabicAlternativesPage } from '@/components/marketing/arabic-comparison-page';
import { useMarketingData } from '@/components/marketing/page-data';

export const load = () => import('@/lib/comparison-page').then(({ loadAlternativesPage }) => loadAlternativesPage('readme', 'ar'));

export const Page = ArabicReadmeAlternativesRoute;

function ArabicReadmeAlternativesRoute() {
  const { data, nibleafPricing, stars } = useMarketingData<typeof load>();
  return <ArabicAlternativesPage data={data} nibleafPricing={nibleafPricing} stars={stars} />;
}
