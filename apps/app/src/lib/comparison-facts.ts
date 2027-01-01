import { PRICING_FACTS } from '@/components/marketing/copy/pricing-facts';

/**
 * The numbers the English and Arabic comparison pages both state. The English
 * text (comparison-data.ts) and the Arabic text (copy/comparisons.ar.ts)
 * interpolate these and never retype them, so a price correction here reaches
 * both languages. The evidence rules in comparison-data.ts apply to every value.
 */

/** Detailed plan tables have a separate review date from the five-tool roundups. */
const PRICES_CHECKED_ON = '2026-12-29';

export const MINTLIFY_FACTS = {
  freeEditors: 5,
  starter: { annual: 150, monthly: 180, editors: 10, credits: 5000 },
  pro: { annual: 450, monthly: 540, credits: 10_000 },
  overagePerCredit: 0.01,
} as const;

export const GITBOOK_FACTS = {
  free: { price: 0, users: 1 },
  premium: { annual: 125, monthly: 150, credits: 5000 },
  ultimate: { annual: 250, monthly: 300, credits: 10_000 },
  perUser: { annual: 12, monthly: 15 },
  annualFreeMonths: 2,
} as const;

export const ALTERNATIVES_CHECKED_ON = '2027-01-01';

export const OUTLINE_LICENSE = 'https://github.com/outline/outline/blob/main/LICENSE';

export const WIKIJS_FACTS = {
  asOf: ALTERNATIVES_CHECKED_ON,
  features: 'https://js.wiki/',
  storage: 'https://docs.js.wiki/admin/extensions',
  release: 'https://js.wiki/blog/',
  upgrade: 'https://docs.js.wiki/setup/upgrade',
  database: 'https://docs.js.wiki/setup/requirements',
  license: 'https://github.com/requarks/wiki/blob/scarlett/LICENSE',
} as const;

export const SCALAR_FACTS = {
  asOf: ALTERNATIVES_CHECKED_ON,
  sourceUrl: 'https://scalar.com/pricing',
  pro: { monthly: 150, annual: 125 },
} as const;

export const README_FACTS = {
  starter: { projects: 1, publishedVersions: 1, analyticsDays: 7 },
  pro: { annual: 250, projects: 1 },
} as const;

export const NIBLEAF_FACTS = {
  license: PRICING_FACTS.license,
  /** The self-hosted release the AI, support and insight features ship in. */
  release: PRICING_FACTS.selfHostedRelease,
  /** Groups and pages one Mintlify import maps. */
  importNodeLimit: 500,
} as const;

/** `$150`, `$0.01`: Western digits in both languages. */
export const usd = (amount: number): string => `$${amount}`;

/** `5,000`: Western digits in both languages. */
export const count = (value: number): string => value.toLocaleString('en-US');

/** `December 29, 2026`, or `29 ديسمبر 2026`. */
export const checkedOn = (lang: 'en' | 'ar', date = PRICES_CHECKED_ON): string =>
  new Intl.DateTimeFormat(lang === 'ar' ? 'ar-u-nu-latn' : 'en-US', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(date),
  );
