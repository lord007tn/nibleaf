import { ArabicAlternativesPage } from '@/components/marketing/arabic-comparison-page';
import { useMarketingData } from '@/components/marketing/page-data';

export const load = () => import('@/lib/comparison-page').then(({ loadAlternativesPage }) => loadAlternativesPage('mintlify', 'ar'));

export const Page = ArabicMintlifyAlternativesRoute;

function ArabicMintlifyAlternativesRoute() {
  const { data, nibleafPricing, stars } = useMarketingData<typeof load>();
  return <ArabicAlternativesPage data={data} nibleafPricing={nibleafPricing} stars={stars} />;
}
