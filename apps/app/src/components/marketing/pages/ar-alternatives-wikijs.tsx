import { ArabicAlternativesPage } from '@/components/marketing/arabic-comparison-page';
import { useMarketingData } from '@/components/marketing/page-data';

export const load = () => import('@/lib/comparison-page').then(({ loadAlternativesPage }) => loadAlternativesPage('wikijs', 'ar'));

export const Page = ArabicWikiJsAlternativesRoute;

function ArabicWikiJsAlternativesRoute() {
  const { data, nibleafPricing, stars } = useMarketingData<typeof load>();
  return <ArabicAlternativesPage data={data} nibleafPricing={nibleafPricing} stars={stars} />;
}
