import { ArabicShell } from '@/components/marketing/arabic-shell';
import { contactPageHead } from '@/components/marketing/contact-head';
import { ContactView } from '@/components/marketing/contact-view';
import { contactAr } from '@/components/marketing/copy/contact.ar';
import { useMarketingData } from '@/components/marketing/page-data';

export const load = async () => {
  const [seo, { NIBLEAF_ORGANIZATION }] = await Promise.all([import('@/lib/marketing-seo'), import('@/lib/marketing-organization')]);
  const head = contactPageHead(seo, NIBLEAF_ORGANIZATION, { lang: 'ar', copy: contactAr });
  return { stars: await seo.getGithubStarsFn(), head };
};

export const Page = ArabicContactPage;

/** `/ar/contact`: the contact view with the Arabic copy; the language switch opens `/contact`. */
function ArabicContactPage() {
  const { stars } = useMarketingData<typeof load>();
  return (
    <ArabicShell englishHref="/contact" stars={stars}>
      <ContactView copy={contactAr} lang="ar" />
    </ArabicShell>
  );
}
