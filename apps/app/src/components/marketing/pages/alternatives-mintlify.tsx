import { AlternativesPage } from '@/components/marketing/comparison-page';
import { useMarketingData } from '@/components/marketing/page-data';

export const load = () => import('@/lib/comparison-page').then(({ loadAlternativesPage }) => loadAlternativesPage('mintlify', 'en'));

export const Page = MintlifyAlternativesRoute;

function MintlifyAlternativesRoute() {
  const { data, nibleafPricing, stars } = useMarketingData<typeof load>();
  return <AlternativesPage data={data} nibleafPricing={nibleafPricing} stars={stars} />;
}
