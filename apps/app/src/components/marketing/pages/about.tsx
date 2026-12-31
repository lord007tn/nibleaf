// The page lives outside the route file: anything a route file exports stays in
// the router's eager chunk, which every published docs page also loads.
import { AboutPage } from '@/components/marketing/about-page';
import { bilingualPageHead } from '@/components/marketing/bilingual-head';
import { aboutEn } from '@/components/marketing/copy/about.en';
import { useMarketingData } from '@/components/marketing/page-data';

export const load = async () => {
  const seo = await import('@/lib/marketing-seo');
  const head = bilingualPageHead(seo, { lang: 'en', enPath: '/about', meta: aboutEn.meta });
  return { stars: await seo.getGithubStarsFn(), head };
};

export const Page = AboutRoute;

function AboutRoute() {
  const { stars } = useMarketingData<typeof load>();
  return <AboutPage stars={stars} />;
}
