import { 'marketing.alternatives.other' as otherAlternatives } from '@nibleaf/i18n/messages';
import { ALTERNATIVES_CHECKED_ON, checkedOn } from '@/lib/comparison-facts';
import { PRICING_FACTS } from './pricing-facts';
import type { ComparisonPageCopy } from './types';

const { selfHostedRelease: release } = PRICING_FACTS;

export const comparisonPageEn: ComparisonPageCopy = {
  hero: {
    compareEyebrow: 'Comparison',
    disclosure: (asOf) =>
      `We build Nibleaf, so read this page as an informed but interested party: every price was checked against the vendor’s official pricing page as of ${asOf} and links to its source, and everything Nibleaf doesn’t do yet is disclosed plainly.`,
    availability: [
      { label: 'Nibleaf Cloud', href: 'https://docs.nibleaf.com/getting-started/cloud' },
      ' remains in active beta. ',
      { label: 'Ask AI', href: 'https://docs.nibleaf.com/self-hosting/search-ai' },
      ', site AI connections to OpenAI or OpenRouter, the ',
      { label: 'support MCP', href: 'https://docs.nibleaf.com/self-hosting/mcp' },
      ', and owner insights are available on Nibleaf Cloud and in ',
      { label: `self-hosted ${release}`, href: 'https://docs.nibleaf.com/getting-started/self-hosted' },
      '. Optional services still need operator configuration. Read the ',
      { label: 'release boundaries', href: '/blog/nibleaf-august-2026-source-release' },
      ' and ',
      { label: 'integration workflow guide', href: '/blog/nibleaf-integrations' },
      ' before choosing. See how to ',
      { label: 'import docs', href: 'https://docs.nibleaf.com/use-nibleaf/migration' },
      ', ',
      { label: 'sync with GitHub', href: 'https://docs.nibleaf.com/use-nibleaf/git-authoring' },
      ', and ',
      { label: 'write in Arabic from right to left', href: 'https://docs.nibleaf.com/use-nibleaf/arabic-rtl' },
      '.',
    ],
  },
  images: {
    editor: {
      alt: 'The Nibleaf editor with a page open and a menu of blocks such as text, headings and lists. The sidebar lists the English and Arabic pages.',
      caption: 'The Nibleaf editor, with sample pages in English and Arabic.',
    },
    search: {
      alt: 'The search window of a documentation site for the word “download”. It lists each matching page with its matching sections underneath.',
      caption: 'Search on a site published with Nibleaf, with sample pages.',
    },
    reader: {
      alt: 'A documentation page published with Nibleaf, with the page list on the left and the headings of the page on the right.',
      caption: 'A sample page published with Nibleaf.',
    },
  },
  migration: {
    title: (competitor) => `Move from ${competitor} to Nibleaf`,
    outcomes: { moves: 'What moves', changes: 'What changes', lost: 'What is lost' },
    guide: 'Before you import, read ',
  },
  guide: {
    label: 'Related comparison',
    text: [
      'Comparing the two hosted products directly? Read the source-backed ',
      { label: 'GitBook vs Mintlify guide', href: '/blog/gitbook-vs-mintlify' },
      '.',
    ],
  },
  alternatives: {
    navLabel: otherAlternatives({}, { locale: 'en' }),
    ourProduct: 'Our product',
    checked: `We checked the comparison table on ${checkedOn('en', ALTERNATIVES_CHECKED_ON)}.`,
    title: (name) => `Five ${name} alternatives compared`,
    link: (name) => `${name} alternatives`,
    bestFor: 'Best for:',
    unverified: 'Not verified',
    fields: {
      editor: 'Editor',
      git: 'Git workflow',
      hosting: 'Hosting',
      license: 'License or source',
      domains: 'Custom domains',
      price: 'Starting price',
    },
  },
  pricing: {
    eyebrow: 'Pricing',
    compareTitle: (competitor) => `${competitor} pricing vs Nibleaf`,
    alternativesTitle: (competitor) => `What ${competitor} costs vs Nibleaf`,
    lead: (asOf) => `Numbers below are from the official pricing pages as of ${asOf} — always check the linked source for current figures.`,
    caption: (product, asOf) => `${product} plans and pricing as of ${asOf}`,
    columns: { plan: 'Plan', price: 'Price', includes: 'What you get' },
    source: { before: 'Source: ', after: (asOf) => `, as of ${asOf}.` },
  },
  features: {
    eyebrow: 'Feature matrix',
    title: (competitor) => `Nibleaf vs ${competitor}, feature by feature`,
    caption: (competitor) => `Nibleaf and ${competitor} feature comparison`,
    column: 'Feature',
    values: { yes: 'Yes', no: 'No', partial: 'Partial', planned: 'Not yet', unknown: '—' },
    legend: [
      'Items marked “Not yet” are documented gaps without a committed delivery date. Review the current ',
      { label: 'self-hosting guide', href: '/self-hosting' },
      '. “—” means the vendor’s pricing page does not state it either way; check its documentation.',
    ],
    referencesTitle: 'Feature references',
    exportsLink: { label: 'Nibleaf exports', href: 'https://docs.nibleaf.com/use-nibleaf/exports' },
    sources: {
      editor: 'Editor',
      languages: 'Languages',
      headless: 'Headless frontend',
      staticExport: 'Enterprise static export',
      analytics: 'Analytics on Pro/Enterprise',
      gitlab: 'GitLab',
      bitbucket: 'Bitbucket Cloud',
      multiRepo: 'Multi-repo on Enterprise',
      selfHosting: 'Self-hosting on Enterprise (pricing)',
      plans: 'Plans and capabilities',
      rtl: 'GitBook right-to-left text (checked January 1, 2027)',
      renderer: 'Published-site renderer',
      documentation: 'Documentation',
      internationalization: 'Internationalization',
    },
  },
  choosing: {
    eyebrow: 'Choosing',
    title: 'Which one should you pick?',
    lead: 'Both are legitimate choices — it depends on what your team needs today.',
  },
  verdict: { eyebrow: 'Our verdict', title: 'The honest bottom line' },
  faq: { eyebrow: 'FAQ', title: 'Frequently asked' },
  finalCta: {
    title: 'Try Nibleaf for yourself',
    body: 'Start free on Nibleaf Cloud with no credit card, or review the deployment checklist before self-hosting.',
    primary: { label: 'Create free account', href: '/sign-up' },
    secondary: { label: 'Self-hosting guide', href: '/self-hosting' },
  },
};
