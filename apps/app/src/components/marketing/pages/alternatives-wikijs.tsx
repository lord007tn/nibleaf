import { AlternativesPage } from '@/components/marketing/comparison-page';
import { useMarketingData } from '@/components/marketing/page-data';

export const load = () => import('@/lib/comparison-page').then(({ loadAlternativesPage }) => loadAlternativesPage('wikijs', 'en'));

export const Page = WikiJsAlternativesRoute;

function WikiJsAlternativesRoute() {
  const { data, nibleafPricing, stars } = useMarketingData<typeof load>();
  return <AlternativesPage data={data} nibleafPricing={nibleafPricing} stars={stars} />;
}
