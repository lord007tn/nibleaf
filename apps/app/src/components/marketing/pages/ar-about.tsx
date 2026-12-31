import { AboutView } from '@/components/marketing/about-view';
import { ArabicShell } from '@/components/marketing/arabic-shell';
import { bilingualPageHead } from '@/components/marketing/bilingual-head';
import { aboutAr } from '@/components/marketing/copy/about.ar';
import { useMarketingData } from '@/components/marketing/page-data';

export const load = async () => {
  const seo = await import('@/lib/marketing-seo');
  const head = bilingualPageHead(seo, { lang: 'ar', enPath: '/about', meta: aboutAr.meta });
  return { stars: await seo.getGithubStarsFn(), head };
};

export const Page = ArabicAboutPage;

/** `/ar/about`: the About view with the Arabic copy; the language switch opens `/about`. */
function ArabicAboutPage() {
  const { stars } = useMarketingData<typeof load>();
  return (
    <ArabicShell englishHref="/about" stars={stars}>
      <AboutView copy={aboutAr} lang="ar" />
    </ArabicShell>
  );
}
