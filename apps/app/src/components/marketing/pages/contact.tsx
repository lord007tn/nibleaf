import { MarketingShell } from '@/components/cloud-marketing';
import { contactPageHead } from '@/components/marketing/contact-head';
import { ContactView } from '@/components/marketing/contact-view';
import { contactEn } from '@/components/marketing/copy/contact.en';
import { useMarketingData } from '@/components/marketing/page-data';

export const load = async () => {
  const [seo, { NIBLEAF_ORGANIZATION }] = await Promise.all([import('@/lib/marketing-seo'), import('@/lib/marketing-organization')]);
  const head = contactPageHead(seo, NIBLEAF_ORGANIZATION, { lang: 'en', copy: contactEn });
  return { stars: await seo.getGithubStarsFn(), head };
};

export const Page = ContactPage;

function ContactPage() {
  const { stars } = useMarketingData<typeof load>();
  return (
    <MarketingShell stars={stars}>
      <ContactView copy={contactEn} lang="en" />
    </MarketingShell>
  );
}
