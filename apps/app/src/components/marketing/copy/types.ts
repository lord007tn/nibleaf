/**
 * Typed copy contract for the public marketing site.
 *
 * Marketing copy lives in these TypeScript modules (one file per language)
 * rather than the 12-locale Paraglide catalog because:
 * - the marketing site ships English and Arabic only, so the other ten
 *   interface catalogs never carry placeholder marketing keys;
 * - each page imports only its own language module inside its code-split
 *   component, so no marketing string reaches the public docs reader or the
 *   dashboard, and marketing pages never load the full interface catalog;
 * - Arabic is written as Arabic, section by section, not key by key.
 *
 * Rules for every string in these files: it must be true of the current main
 * branch, never name a version as current, never invent customers, numbers,
 * reviews or logos, and never promise roadmap work as shipped. Capability
 * availability on Nibleaf Cloud is worded only through `availability.ts`.
 */

import type { AlternativeField, ComparisonImage, MigrationOutcome } from '@/lib/comparison-data';
import type { RolloutCapability } from './availability';
import type { ContactKey } from './contact-addresses';

export type MarketingLang = 'en' | 'ar';

export interface Cta {
  label: string;
  href: string;
}

interface NavLink extends Cta {
  external?: boolean;
}

/** Keys into the media manifest (`media/manifest.ts`). Copy supplies the alt text. */
export type MarketingMediaKey = 'hero-chat' | 'chat' | 'search' | 'insights' | 'mcp' | 'editor' | 'arabic' | 'themes' | 'reader';

export interface MediaRef {
  key: MarketingMediaKey;
  /** Describes what the screenshot shows, in the page language. */
  alt: string;
  /** Optional one-line caption shown under the media (for example what the demo content is). */
  caption?: string;
}

/** Icon names for compact feature grids; components map them to lucide icons. */
export type MarketingIcon =
  | 'ai'
  | 'search'
  | 'insights'
  | 'mcp'
  | 'editor'
  | 'languages'
  | 'themes'
  | 'domains'
  | 'versions'
  | 'git'
  | 'exports'
  | 'api'
  | 'private'
  | 'llms'
  | 'seo'
  | 'key'
  | 'storage'
  | 'feedback'
  | 'openSource'
  | 'server'
  | 'cloud'
  | 'shield'
  | 'support'
  | 'team';

export interface ShellCopy {
  skipToContent: string;
  homeLabel: string;
  primaryNavLabel: string;
  nav: NavLink[];
  login: Cta;
  start: Cta;
  /** Link to the same page in the other language. `href` is filled per page by the shell. */
  languageSwitch: { label: string; ariaLabel: string; hrefLang: MarketingLang };
  /** `darkMode` names the toggle (pressed while dark), as the docs reader does; the others are its tooltip. */
  theme: { darkMode: string; toDark: string; toLight: string };
  menu: { open: string; close: string; title: string };
  github: { label: string; starsLabel: (count: number) => string };
  footer: {
    tagline: string;
    openSource: { badge: string; heading: string; body: string };
    columns: { title: string; links: NavLink[] }[];
    legalLine: (year: number) => string;
    licenseLabel: string;
    sourceLabel: string;
  };
}

interface FeatureSection {
  /** Stable anchor id, e.g. `ask-ai`. */
  id: string;
  eyebrow: string;
  title: string;
  body: string;
  bullets: string[];
  /** Honest prerequisite or scope note, e.g. that answers need an AI provider key. */
  note?: string;
  /** Label shown before `note`: what kind of note it is (requirements, availability…). */
  noteLabel?: string;
  cta?: Cta;
  media: MediaRef;
}

export interface PathCard {
  name: string;
  price: string;
  priceNote: string;
  points: string[];
  cta: Cta;
  footnote: string;
}

export interface LandingCopy {
  meta: { title: string; description: string; ogImageAlt: string };
  hero: {
    eyebrow: string;
    title: string;
    subtitle: string;
    primaryCta: Cta;
    secondaryCta: Cta;
    /** Low-key text link, e.g. to Nibleaf's own docs, which run on Nibleaf. */
    tertiaryLink: Cta;
    assurances: string[];
    /** Availability caption under the hero while new capabilities roll out (from `availability.ts`). */
    availabilityNote?: string;
    media: MediaRef;
  };
  /** Verifiable trust signals only. Every item links to its proof where one exists. */
  proof: { label: string; items: { icon: MarketingIcon; title: string; body: string; href?: string }[] };
  features: FeatureSection[];
  more: {
    eyebrow: string;
    title: string;
    body: string;
    /** `availability` marks a capability that is still rolling out; its note renders with the item and Cloud-only lists leave it out. */
    items: { icon: MarketingIcon; title: string; body: string; availability?: RolloutCapability; deploymentDependent?: true }[];
  };
  howItWorks: {
    eyebrow: string;
    title: string;
    body: string;
    steps: { title: string; body: string }[];
    /** Rollout caption for steps that rely on capabilities still rolling out. */
    note?: string;
  };
  paths: { eyebrow: string; title: string; body: string; cloud: PathCard; selfHost: PathCard; detailsLink: Cta };
  compare: { eyebrow: string; title: string; body: string; links: (Cta & { description: string })[] };
  /**
   * The landing page shows only the `featured` questions (P2-MKT-005); `moreLinks` point to where the
   * rest are answered.
   */
  faq: { eyebrow: string; title: string; items: { q: string; a: string; featured?: true; guides?: (Cta & { intro: string })[] }[]; moreLinks: Cta[] };
  blog: { eyebrow: string; title: string; allLink: Cta; readingTime: (minutes: number) => string };
  finalCta: { title: string; body: string; primary: Cta; secondary: Cta };
}

/** Use-case pages (PR2): `/use-cases/<slug>` and `/ar/use-cases/<slug>`. */
export type UseCaseSlug = 'support-teams' | 'product-docs' | 'api-docs';

/** An answer beside a refusal: what Ask AI shows when the docs cover a question, and when they don't. */
export interface AnswerExamples {
  answered: { title: string; question: string; answer: string; sourceLabel: string; source: string };
  refused: { title: string; question: string; answer: string; support: string; after: string };
  caption: string;
}

/** A person working with an AI assistant connected to their docs. */
export interface ConversationExample {
  person: string;
  assistant: string;
  turns: { from: 'person' | 'assistant'; text: string }[];
  caption: string;
}

/** One API endpoint, described in the page language with its code left to right. */
export interface EndpointExample {
  title: string;
  /** Method and path, for example `POST /v1/invoices`. */
  operation: string;
  description: string;
  fieldsLabel: string;
  fields: { name: string; description: string }[];
  requestLabel: string;
  request: string;
  caption: string;
}

export interface UseCaseCopy {
  slug: UseCaseSlug;
  meta: { title: string; description: string };
  /** Short label for nav menus and cards, e.g. "Support teams". */
  navLabel: string;
  /** One-sentence card summary used on the landing page and in menus. */
  cardSummary: string;
  hero: {
    eyebrow: string;
    title: string;
    subtitle: string;
    primaryCta: Cta;
    secondaryCta: Cta;
    media: MediaRef;
    /** Rollout caption under the calls to action, from heroAvailabilityNote(). */
    availabilityNote?: string;
  };
  /** The reader's situation today, in their words. */
  problems: { title: string; items: { title: string; body: string }[] };
  /**
   * How Nibleaf helps, each backed by a real capability. A section without a
   * real capture of that capability has no media rather than a borrowed image.
   */
  solutions: (Omit<FeatureSection, 'media' | 'cta'> & {
    media?: MediaRef;
    bodyLink?: Cta;
    /** Written-out examples, for what no capture shows. */
    answers?: AnswerExamples;
    conversation?: ConversationExample;
    endpoint?: EndpointExample;
    /** Setup guides in the product docs. */
    links?: Cta[];
  })[];
  /** Markdown the reader can copy into their own help center. */
  template?: { title: string; body: string; markdown: string };
  /** A plain workflow for this team, 3–5 steps. */
  workflow: {
    title: string;
    steps: { title: string; body: string }[];
    /** Availability caption for steps that rely on capabilities still rolling out. */
    note?: string;
  };
  faq: {
    title: string;
    items: { q: string; a: string }[];
    /** Availability caption for answers that rely on capabilities still rolling out. */
    note?: string;
  };
  related: { title: string; links: (Cta & { description: string })[] };
  finalCta: { title: string; body: string; primary: Cta; secondary: Cta };
}

/** Landing-page teaser for the use-case pages (rendered once the pages exist). */
export interface UseCasesTeaserCopy {
  eyebrow: string;
  title: string;
  body: string;
}

/** A pricing-table cell: `true` renders a check, a string renders as explanatory text. */
export type PricingCell = true | string;

/** `/pricing` and `/ar/pricing`. Prices and other facts come from `pricing-facts.ts`. */
export interface PricingCopy {
  meta: MarketingPageMeta;
  header: { eyebrow: string; title: string; body: string };
  cloud: { name: string; badge: string; priceNote: string; points: (string | Cta)[]; cta: Cta; footnote: string };
  selfHosted: { name: string; priceNote: string; points: (string | Cta)[]; cta: Cta };
  included: {
    eyebrow: string;
    title: string;
    lead: string;
    notes: string[];
    /** The accessible name of a check mark in the table. */
    includedLabel: string;
    groups: { title: string; rows: { label: string; cloud: PricingCell; self: PricingCell }[] }[];
  };
  /** Three items, shown with the free, fair-use and no-paid-plan icons in that order. */
  finePrint: { eyebrow: string; title: string; items: { title: string; body: string }[] };
  faq: { eyebrow: string; title: string; items: { q: string; a: string; link?: Cta }[] };
  finalCta: { title: string; body: string; primary: Cta; secondary: Cta };
}

/** What to know before choosing: uses, the first publish, limits and leaving. */
export interface BuyerDetails {
  title: string;
  items: { title: string; body: string; link?: Cta }[];
}

/** `/self-hosting` and `/ar/self-hosting`. */
export interface SelfHostingCopy {
  meta: MarketingPageMeta;
  header: { eyebrow: string; title: string; body: string; checksTitle: string; checks: string[]; guide: Cta };
  /** Four items, shown with the application, data, storage and ingress icons in that order. */
  requirements: { title: string; items: { title: string; body: string }[]; link: Cta };
  architecture: { title: string; body: string; items: { title: string; body: string }[] };
  buyer: BuyerDetails;
  verify: { title: string; paragraphs: string[] };
}

/** `/cloud` and `/ar/cloud`. The feature list is the landing page's own, in the same language. */
export interface CloudCopy {
  meta: MarketingPageMeta;
  header: { eyebrow: string; title: string; body: string; primaryCta: Cta; secondaryCta: Cta };
  included: { eyebrow: string; title: string; items: LandingCopy['more']['items'] };
  buyer: BuyerDetails;
  selfHost: { title: string; body: string; cta: Cta };
}

/** The About page's values, in the order `about-view.tsx` shows them. */
export type AboutValueKey = 'source' | 'content' | 'languages' | 'cloud';

/** `/about` and `/ar/about`. */
export interface AboutCopy {
  meta: MarketingPageMeta;
  header: { eyebrow: string; title: string; body: string };
  mission: { title: string; paragraphs: string[] };
  values: { title: string; items: Record<AboutValueKey, { title: string; body: string }> };
  stack: { title: string; paragraphs: string[] };
  finalCta: { title: string; body: string; primary: Cta; secondary: Cta };
}

/** `/contact` and `/ar/contact`. The addresses are in `contact-addresses.ts`. */
export interface ContactCopy {
  meta: MarketingPageMeta;
  /** The page's name in its ContactPage structured data. */
  structuredDataName: string;
  header: { eyebrow: string; title: string; body: string };
  options: { title: string; items: Record<ContactKey, { title: string; body: string; linkLabel: string }> };
  context: { title: string; paragraphs: string[] };
  /** `emailSubject` fills in the subject of the message the link opens. */
  corrections: { title: string; paragraphs: string[]; linkLabel: string; emailSubject: string };
  selfHosting: { title: string; body: string; cta: Cta };
}

/** Title, description and breadcrumb names of a page that exists in both marketing languages. */
export interface MarketingPageMeta {
  title: string;
  description: string;
  /** Breadcrumb names: the home page, then this page. */
  breadcrumb: [home: string, page: string];
}

/** Running text with links in it. `hrefLang` marks a link to a page in the other language. */
export type RichText = (string | (Cta & { hrefLang?: MarketingLang }))[];

/** The vendor documents behind a feature matrix; the links are in `comparison-view.tsx`. */
export type ComparisonSourceKey =
  | 'editor'
  | 'languages'
  | 'headless'
  | 'staticExport'
  | 'analytics'
  | 'gitlab'
  | 'bitbucket'
  | 'multiRepo'
  | 'selfHosting'
  | 'plans'
  | 'rtl'
  | 'renderer'
  | 'documentation'
  | 'internationalization';

/**
 * The words around the data on `/compare/*` and `/alternatives/*` and their
 * `/ar` pages. The comparisons themselves are in `lib/comparison-data.ts` and,
 * for Arabic, `comparisons.ar.ts`.
 */
export interface ComparisonPageCopy {
  hero: { compareEyebrow: string; disclosure: (asOf: string) => string; availability: RichText };
  /** The capture each page shows; the page's data picks one. */
  images: Record<ComparisonImage, Omit<MediaRef, 'key'>>;
  /** How to move content from each product. */
  migration: { title: (competitor: string) => string; outcomes: Record<MigrationOutcome, string>; guide: string };
  /** Shown on the GitBook and Mintlify pages. */
  guide: { label: string; text: RichText };
  alternatives: {
    navLabel: string;
    ourProduct: string;
    checked: string;
    title: (competitor: string) => string;
    link: (competitor: string) => string;
    bestFor: string;
    fields: Record<AlternativeField, string>;
    unverified: string;
  };
  pricing: {
    eyebrow: string;
    compareTitle: (competitor: string) => string;
    alternativesTitle: (competitor: string) => string;
    lead: (asOf: string) => string;
    caption: (product: string, asOf: string) => string;
    columns: { plan: string; price: string; includes: string };
    /** The text around the source link. */
    source: { before: string; after: (asOf: string) => string };
  };
  features: {
    eyebrow: string;
    title: (competitor: string) => string;
    caption: (competitor: string) => string;
    column: string;
    values: { yes: string; no: string; partial: string; planned: string; unknown: string };
    legend: RichText;
    referencesTitle: string;
    exportsLink: Cta;
    sources: Record<ComparisonSourceKey, string>;
  };
  choosing: { eyebrow: string; title: string; lead: string };
  verdict: { eyebrow: string; title: string };
  faq: { eyebrow: string; title: string };
  finalCta: { title: string; body: string; primary: Cta; secondary: Cta };
}
