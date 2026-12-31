import { ArabicShell } from '@/components/marketing/arabic-shell';
import { bilingualPageHead } from '@/components/marketing/bilingual-head';
import { CloudView } from '@/components/marketing/cloud-view';
import { cloudAr } from '@/components/marketing/copy/cloud.ar';
import { useMarketingData } from '@/components/marketing/page-data';

export const load = async () => {
  const seo = await import('@/lib/marketing-seo');
  const head = bilingualPageHead(seo, { lang: 'ar', enPath: '/cloud', meta: cloudAr.meta });
  return { stars: await seo.getGithubStarsFn(), head };
};

export const Page = ArabicCloudPage;

/** `/ar/cloud`: the Cloud view with the Arabic copy; the language switch opens `/cloud`. */
function ArabicCloudPage() {
  const { stars } = useMarketingData<typeof load>();
  return (
    <ArabicShell englishHref="/cloud" stars={stars}>
      <CloudView copy={cloudAr} lang="ar" />
    </ArabicShell>
  );
}
