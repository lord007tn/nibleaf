import { bilingualPageHead } from '@/components/marketing/bilingual-head';
import type { MarketingLang } from '@/components/marketing/copy/types';
import { type AlternativesRoundup, type Comparison, comparisons, nibleafPricing, roundups } from './comparison-data';
import * as seo from './marketing-seo';

/** The registry for one language. English pages never load the Arabic wording. */
const registry = async (lang: MarketingLang) => {
  if (lang === 'en') return { comparisons, roundups, nibleafPricing };
  const arabic = await import('./comparison-data.ar');
  return { comparisons: arabic.comparisonsAr, roundups: arabic.roundupsAr, nibleafPricing: arabic.nibleafPricingAr };
};

const pageData = async <Data extends Comparison | AlternativesRoundup>(
  lang: MarketingLang,
  enPath: string,
  data: Data | undefined,
  pricing: typeof nibleafPricing,
) => {
  if (!data) throw new Error(`No comparison data for ${enPath}`);
  return {
    data,
    nibleafPricing: pricing,
    stars: await seo.getGithubStarsFn(),
    head: bilingualPageHead(seo, {
      lang,
      enPath,
      meta: {
        title: data.metaTitle,
        description: data.metaDescription,
        breadcrumb: [lang === 'ar' ? 'الرئيسية' : 'Home', data.breadcrumbName],
      },
      faqs: data.faqs,
    }),
  };
};

/** Loader data for `/compare/<slug>` or `/ar/compare/<slug>`: its comparison,
 * Nibleaf's own pricing, the star count and the finished head. Route loaders
 * import this module lazily, so the comparison registry and the SEO helpers load
 * with these pages, not with every page's route tree (BUNDLE_BUDGET.md). */
export async function loadComparisonPage(slug: string, lang: MarketingLang) {
  const { comparisons: entries, nibleafPricing: pricing } = await registry(lang);
  return pageData(
    lang,
    `/compare/${slug}`,
    entries.find((entry) => entry.slug === slug),
    pricing,
  );
}

/** Loader data for `/alternatives/<slug>` or `/ar/alternatives/<slug>`. */
export async function loadAlternativesPage(slug: string, lang: MarketingLang) {
  const { roundups: entries, nibleafPricing: pricing } = await registry(lang);
  return pageData(
    lang,
    `/alternatives/${slug}`,
    entries.find((entry) => entry.slug === slug),
    pricing,
  );
}
