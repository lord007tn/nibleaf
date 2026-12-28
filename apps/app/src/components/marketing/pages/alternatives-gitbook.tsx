import { AlternativesPage } from '@/components/marketing/comparison-page';
import { useMarketingData } from '@/components/marketing/page-data';

export const load = () => import('@/lib/comparison-page').then(({ loadAlternativesPage }) => loadAlternativesPage('gitbook', 'en'));

export const Page = GitbookAlternativesRoute;

function GitbookAlternativesRoute() {
  const { data, nibleafPricing, stars } = useMarketingData<typeof load>();
  return <AlternativesPage data={data} nibleafPricing={nibleafPricing} stars={stars} />;
}
