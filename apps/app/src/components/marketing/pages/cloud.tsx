import { bilingualPageHead } from '@/components/marketing/bilingual-head';
import { CloudPage } from '@/components/marketing/cloud-page';
import { cloudEn } from '@/components/marketing/copy/cloud.en';
import { useMarketingData } from '@/components/marketing/page-data';

export const load = async () => {
  const seo = await import('@/lib/marketing-seo');
  const head = bilingualPageHead(seo, { lang: 'en', enPath: '/cloud', meta: cloudEn.meta });
  return { stars: await seo.getGithubStarsFn(), head };
};

export const Page = CloudRoute;

function CloudRoute() {
  const { stars } = useMarketingData<typeof load>();
  return <CloudPage stars={stars} />;
}
