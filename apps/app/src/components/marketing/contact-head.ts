import type { NIBLEAF_ORGANIZATION } from '@/lib/marketing-organization';
import type { MarketingSeo } from '@/lib/marketing-seo';
import { bilingualPageHead } from './bilingual-head';
import { CONTACT_ADDRESSES, CONTACT_KEYS } from './copy/contact-addresses';
import type { ContactCopy, MarketingLang } from './copy/types';

/** `head()` for `/contact` and `/ar/contact`: the bilingual head plus ContactPage data that lists every inbox. */
export function contactPageHead(
  seo: MarketingSeo,
  organization: typeof NIBLEAF_ORGANIZATION,
  { lang, copy }: { lang: MarketingLang; copy: ContactCopy },
) {
  const head = bilingualPageHead(seo, { lang, enPath: '/contact', meta: copy.meta });
  return {
    ...head,
    scripts: [
      ...head.scripts,
      {
        type: 'application/ld+json',
        children: JSON.stringify({
          '@context': 'https://schema.org',
          '@type': 'ContactPage',
          name: copy.structuredDataName,
          url: seo.canonicalHref(lang === 'ar' ? '/ar/contact' : '/contact'),
          mainEntity: {
            '@type': 'Organization',
            name: organization.name,
            url: seo.canonicalHref('/'),
            address: organization.address,
            contactPoint: CONTACT_KEYS.map((key) => ({
              '@type': 'ContactPoint',
              contactType: copy.options.items[key].title,
              email: CONTACT_ADDRESSES[key],
              availableLanguage: ['English', 'Arabic'],
            })),
          },
        }),
      },
    ],
  };
}
