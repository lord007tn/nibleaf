import { draftSource } from '@/components/marketing/copy/ai.en';
import type { RichText } from '@/components/marketing/copy/types';
import {
  checkedOn,
  count,
  GITBOOK_FACTS,
  MINTLIFY_FACTS,
  NIBLEAF_FACTS,
  OUTLINE_LICENSE,
  README_FACTS,
  SCALAR_FACTS,
  usd,
  WIKIJS_FACTS,
} from '@/lib/comparison-facts';
import { ENTITY_SENTENCE } from '@/lib/marketing-seo';

/**
 * Data for the /compare and /alternatives SEO pages.
 *
 * Rules of evidence for this file: every competitor price or plan detail was
 * read from the vendor's official pricing page and carries `asOf` + a
 * `sourceUrl`. Where an official page renders a price dynamically (so we could
 * not verify the number), we link to the page instead of quoting a figure.
 * Nibleaf's own gaps are stated plainly and point at the public roadmap.
 *
 * Competitor prices, limits and the check date come from comparison-facts.ts,
 * which the Arabic wording (components/marketing/copy/comparisons.ar.ts) reads
 * too. The Arabic pages take plan names, sources and yes/no values from the
 * objects here (comparison-data.ar.ts), so a row added or renamed here needs its
 * Arabic wording there; comparison-data.test.ts fails until it has one.
 */

/** Date the competitor pricing pages were last checked. */
const AS_OF = checkedOn('en');

/** Counts the sentences below spell out. A new value needs its word here. */
const WORDS = { 1: 'one', 2: 'two', 5: 'five', 10: 'ten' } as const;
const capitalized = (word: string) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

const { starter: mintlifyStarter, pro: mintlifyPro } = MINTLIFY_FACTS;
const { premium: gitbookPremium, ultimate: gitbookUltimate, perUser: gitbookPerUser } = GITBOOK_FACTS;
const { pro: scalarPro } = SCALAR_FACTS;
const { starter: readmeStarter, pro: readmePro } = README_FACTS;
const mintlifyFreeEditors = `${capitalized(WORDS[MINTLIFY_FACTS.freeEditors])} editors`;
const gitbookFreeUsers = `${WORDS[GITBOOK_FACTS.free.users]} user`;

type FeatureValue = 'yes' | 'no' | 'partial' | 'planned' | 'unknown';

export interface FeatureCell {
  value: FeatureValue;
  note?: string;
}

export interface FeatureRow {
  feature: string;
  nibleaf: FeatureCell;
  competitor: FeatureCell;
}

interface PricingRow {
  plan: string;
  price: string;
  includes: string;
}

export interface PricingTable {
  productName: string;
  sourceUrl: string;
  sourceLabel: string;
  asOf: string;
  sourceKind?: 'pricing' | 'license';
  rows: PricingRow[];
  note?: string;
}

export interface FaqEntry {
  q: string;
  a: string;
}

export interface PickReasons {
  title: string;
  reasons: string[];
}

/** The product capture a page shows, in the page's language. */
export type ComparisonImage = 'editor' | 'search' | 'reader';

export type MigrationOutcome = 'moves' | 'changes' | 'lost';

/**
 * What an import from the competitor does, from the importers in
 * apps/server/src/actions/importers, their tests and the migration guides in
 * docs/product. File names and syntax are in backticks.
 */
export interface Migration {
  source: string;
  /** `item` keys the Arabic wording. */
  rows: { item: string; outcome: MigrationOutcome; text: string }[];
  redirect?: { text: string; file: string; code: string };
}

export interface Comparison {
  slug: string;
  image: ComparisonImage;
  path: string;
  competitorName: string;
  competitorUrl: string;
  metaTitle: string;
  metaDescription: string;
  heading: string;
  breadcrumbName: string;
  /** 2–3 plain sentences answering the query directly, then the entity sentence. */
  directAnswer: string[];
  competitorPricing: PricingTable;
  features: FeatureRow[];
  pickCompetitor: PickReasons;
  pickNibleaf: PickReasons;
  verdict: string[];
  faqs: FaqEntry[];
}

export type AlternativeField = 'editor' | 'git' | 'hosting' | 'license' | 'domains' | 'price';
export type AlternativeFacts = Record<AlternativeField, string | null>;

interface AlternativeEntry {
  sources?: Partial<Record<AlternativeField, string>>;
  facts: AlternativeFacts;
  name: string;
  url: string;
  description: string;
  bestFor: string;
  isNibleaf?: boolean;
}

export interface AlternativesRoundup {
  slug: string;
  image: ComparisonImage;
  migration: Migration;
  path: string;
  competitorName: string;
  competitorUrl: string;
  metaTitle: string;
  metaDescription: string;
  heading: string;
  breadcrumbName: string;
  directAnswer: [string];
  sources?: RichText;
  exclusion?: RichText;
  competitorPricing: PricingTable;
  alternatives: AlternativeEntry[];
  faqs: FaqEntry[];
}

const yes = (note?: string): FeatureCell => ({ value: 'yes', note });
const no = (note?: string): FeatureCell => ({ value: 'no', note });
const partial = (note: string): FeatureCell => ({ value: 'partial', note });
const planned = (note?: string): FeatureCell => ({ value: 'planned', note });

/** Nibleaf's own two "plans", shown next to every competitor table. */
export const nibleafPricing: PricingTable = {
  productName: 'Nibleaf',
  sourceUrl: '/pricing',
  sourceLabel: 'nibleaf.com/pricing',
  asOf: AS_OF,
  rows: [
    {
      plan: 'Cloud',
      price: 'Free while in beta',
      includes:
        'Hosted dashboard and docs sites, managed database and storage, custom domains, basic analytics, and built-in search. Free during beta; no card at sign-up. Feature safeguards and operator quotas apply.',
    },
    {
      plan: 'Self-hosted',
      price: 'Free under AGPL-3.0',
      includes:
        'Public source and self-hosted deployment configuration for the app, API, worker, PostgreSQL, cache, and operator-configured S3-compatible storage. Check release assets and installation requirements before deploying.',
    },
  ],
  note: 'No paid cloud plan is currently offered. Self-hosting requires your own DNS, TLS, backups, monitoring, and upgrades.',
};

const mintlifyPricing: PricingTable = {
  productName: 'Mintlify',
  sourceUrl: 'https://www.mintlify.com/pricing',
  sourceLabel: 'mintlify.com/pricing',
  asOf: AS_OF,
  rows: [
    {
      plan: 'Free',
      price: 'Free',
      includes: `${mintlifyFreeEditors}, custom domain, web editor, private team authentication, MCP server and API playground.`,
    },
    {
      plan: 'Starter',
      price: `${usd(mintlifyStarter.annual)}/month billed annually (${usd(mintlifyStarter.monthly)}/month billed monthly)`,
      includes: `${capitalized(WORDS[mintlifyStarter.editors])} editors, writing agent, Autopilot, preview deployments and ${count(mintlifyStarter.credits)} credits per month.`,
    },
    {
      plan: 'Pro',
      price: `${usd(mintlifyPro.annual)}/month billed annually (${usd(mintlifyPro.monthly)}/month billed monthly)`,
      includes: `Starter features, unlimited editors, Assistant, passwords, analytics, admin APIs and ${count(mintlifyPro.credits)} credits per month.`,
    },
    {
      plan: 'Enterprise',
      price: 'Custom',
      includes: 'Automations, SSO, SCIM, role-based permissions, advanced insights, performance SLA, multi-repo support, migration and self-hosting.',
    },
  ],
  note: `Starter and Pro overages cost ${usd(MINTLIFY_FACTS.overagePerCredit)} per credit. Enterprise credits are custom. Mintlify also offers static HTML, CSS and JavaScript export by request on Enterprise and headless frontends that use managed services.`,
};

const gitbookPricing: PricingTable = {
  productName: 'GitBook',
  sourceUrl: 'https://www.gitbook.com/pricing',
  sourceLabel: 'gitbook.com/pricing',
  asOf: AS_OF,
  rows: [
    {
      plan: 'Free',
      price: `${usd(GITBOOK_FACTS.free.price)} per site/month`,
      includes: `${capitalized(gitbookFreeUsers)}, custom domain, block editor, GitHub and GitLab sync, API playgrounds, preview deployments and page views.`,
    },
    {
      plan: 'Premium',
      price: `${usd(gitbookPremium.annual)} per site/month + ${usd(gitbookPerUser.annual)} per team member/month (billed annually)`,
      includes: `AI Assistant with ${count(gitbookPremium.credits)} credits, advanced insights, search insights, user feedback and redirects.`,
    },
    {
      plan: 'Ultimate',
      price: `${usd(gitbookUltimate.annual)} per site/month + ${usd(gitbookPerUser.annual)} per team member/month (billed annually)`,
      includes: `Premium features, authenticated access, adaptive content, Assistant customization and ${count(gitbookUltimate.credits)} credits.`,
    },
    {
      plan: 'Enterprise',
      price: 'Custom',
      includes: 'SAML SSO, white-glove migration, custom integrations, dedicated support.',
    },
  ],
  note: `GitBook advertises ${WORDS[GITBOOK_FACTS.annualFreeMonths]} months free with annual billing. With monthly billing, Premium costs ${usd(gitbookPremium.monthly)} and Ultimate costs ${usd(gitbookUltimate.monthly)} per site per month, plus ${usd(gitbookPerUser.monthly)} per team member per month.`,
};

const readmePricing: PricingTable = {
  productName: 'ReadMe',
  sourceUrl: 'https://readme.com/pricing',
  sourceLabel: 'readme.com/pricing',
  asOf: AS_OF,
  rows: [
    {
      plan: 'Starter',
      price: 'Free',
      includes: `${readmeStarter.projects} project, Markdown guides, API reference, ${readmeStarter.publishedVersions} published version, custom domain, two-way sync, ${readmeStarter.analyticsDays}-day usage analytics, llms.txt and MCP server.`,
    },
    {
      plan: 'Pro',
      price: `${usd(readmePro.annual)}/month (billed annually)`,
      includes: `${readmePro.projects} project, unlimited versions, branching and reviews, private docs, changelog, recipes, custom MDX components.`,
    },
    {
      plan: 'Enterprise',
      price: 'Contact sales (annual billing)',
      includes: 'SSO/OAuth, audit logs, user roles and access control, no ReadMe branding, and dedicated support.',
    },
  ],
  note: 'Starter includes Ask AI. Pro adds custom Ask AI and a year of history. Enterprise adds the Ask AI API.',
};

const docusaurusPricing: PricingTable = {
  productName: 'Docusaurus',
  sourceUrl: 'https://github.com/facebook/docusaurus/blob/main/LICENSE',
  sourceLabel: 'Docusaurus MIT license',
  asOf: AS_OF,
  rows: [
    {
      plan: 'Docusaurus',
      price: 'Free',
      includes:
        'Open source under the MIT license. You pay only for wherever you host the static output — GitHub Pages, Netlify, or your own servers.',
    },
  ],
};

const ASK_AI = `Ask AI with citations and follow-ups, site AI connections to OpenAI or OpenRouter, MCP and insights are available on Nibleaf Cloud and in self-hosted releases since v0.2.1. ${draftSource} Enable Ask AI separately for readers with either source. Self-hosting needs Qdrant for answers and selecting a connection, encryption for saved keys and ClickHouse for insights.`;

export const nibleafVsMintlify: Comparison = {
  slug: 'nibleaf-vs-mintlify',
  image: 'editor',
  path: '/compare/nibleaf-vs-mintlify',
  competitorName: 'Mintlify',
  competitorUrl: 'https://www.mintlify.com',
  metaTitle: 'Nibleaf vs Mintlify: editor, pricing, RTL, and API docs',
  metaDescription:
    'Compare Nibleaf and Mintlify on pricing, editors, Markdown portability, Arabic/RTL, API tooling, and current self-hosting availability.',
  heading: 'Nibleaf vs Mintlify',
  breadcrumbName: 'Nibleaf vs Mintlify',
  directAnswer: [
    'Mintlify is a polished managed platform with API tooling and a headless frontend option. Enterprise includes self-hosting and static export by request. Nibleaf offers a visual editor over Markdown, a free cloud beta, Arabic/RTL support, and a public AGPL-3.0 full-stack self-hosted release.',
    ENTITY_SENTENCE,
  ],
  competitorPricing: mintlifyPricing,
  features: [
    {
      feature: 'Public self-hosting',
      nibleaf: yes('AGPL-3.0 source and Docker Compose deployment configuration'),
      competitor: partial(
        'Enterprise offers self-hosting. Mintlify also supports static export by request on Enterprise and headless frontends with managed services.',
      ),
    },
    {
      feature: 'WYSIWYG editor over plain Markdown',
      nibleaf: yes('Notion-style blocks; content stays Markdown'),
      competitor: yes('Web editor over MDX files'),
    },
    {
      feature: 'Free plan',
      nibleaf: yes('Cloud free during beta'),
      competitor: yes(mintlifyFreeEditors),
    },
    { feature: 'Custom domains', nibleaf: yes(), competitor: yes('Included on Free') },
    {
      feature: 'Arabic & RTL with per-language page trees',
      nibleaf: yes('Built in from day one'),
      competitor: partial('Arabic is a documented locale; verify RTL editing and reader layout with representative content'),
    },
    {
      feature: 'Built-in privacy-friendly analytics',
      nibleaf: yes(
        'First-party analytics. Docs-owner insights (search gaps, feedback, AI crawler activity and web vitals; optional ClickHouse when self-hosting) are available on Nibleaf Cloud and in self-hosted releases since v0.2.1.',
      ),
      competitor: partial('Platform and agent analytics start on Pro. Advanced insights require Enterprise.'),
    },
    {
      feature: 'Markdown export & portability',
      nibleaf: yes('Markdown/MDX export; check component and asset compatibility at the destination'),
      competitor: yes('Content lives as MDX files'),
    },
    { feature: 'llms.txt for AI assistants', nibleaf: yes('Generated per published site'), competitor: yes() },
    {
      feature: 'OpenAPI playground / API try-it',
      nibleaf: yes('OpenAPI 3.x references powered by Scalar'),
      competitor: yes('Included on Free'),
    },
    { feature: 'Preview deployments', nibleaf: yes('Immutable previews for GitHub draft pull requests'), competitor: yes('From Starter') },
    { feature: 'Changelog RSS', nibleaf: yes('RSS 2.0 feed for every published changelog'), competitor: yes('Subscribable changelog feed') },
    {
      feature: 'Real-time multi-user editing',
      nibleaf: no('Comments and Git review are available; live co-editing and presence are not'),
      competitor: yes('Real-time collaboration in the web editor'),
    },
    {
      feature: 'Git providers',
      nibleaf: partial('Two-way GitHub workflow; public GitLab and generic Git imports are one-way'),
      competitor: yes('GitHub and GitLab. Bitbucket Cloud and multi-repo projects require Enterprise.'),
    },
    {
      feature: 'Custom components, CSS, and JavaScript',
      nibleaf: partial('Curated portable MDX components and branding controls; arbitrary runtime code is not accepted'),
      competitor: yes('Custom components plus CSS and JavaScript customization'),
    },
    {
      feature: 'Reader personalization and adaptive content',
      nibleaf: partial('Private readers, audiences, page grants, and JWT group mapping without adaptive content'),
      competitor: yes('Private team access on Free, passwords on Pro, OAuth, JWT and personalization on Enterprise'),
    },
    {
      feature: 'Third-party integrations and platform webhooks',
      nibleaf: partial('GA4, Plausible, Git webhooks, and API access'),
      competitor: yes('Webhooks and websockets start on Pro. Integrations are listed on Enterprise.'),
    },
    {
      feature: 'AI assistant & agent',
      nibleaf: partial(
        `${ASK_AI} The support MCP can draft, edit, move, translate, set visibility, and publish only after a confirmed preview. It offers Read only / Support writer / Full admin presets, OAuth sign-in or expiring personal keys, and is off by default for self-hosters.`,
      ),
      competitor: yes('Writing agent from Starter, Assistant from Pro'),
    },
    { feature: 'SSO / SCIM', nibleaf: planned(), competitor: yes('Enterprise plan') },
  ],
  pickCompetitor: {
    title: 'When to pick Mintlify instead',
    reasons: [
      'You want a writing agent on Starter or a managed Assistant on Pro. Nibleaf Ask AI requires a configured provider and site opt-in.',
      'You need real-time co-editing, GitLab workflows, or Enterprise features such as Bitbucket Cloud, multi-repo projects and self-hosting.',
      'You need arbitrary custom components and runtime CSS or JavaScript, adaptive content, or a broad catalog of managed integrations.',
      'You need SSO, SCIM, and enterprise compliance guarantees today.',
    ],
  },
  pickNibleaf: {
    title: 'When to pick Nibleaf',
    reasons: [
      'You want a browser editor over exportable Markdown and prefer either a managed beta or a public full-stack Compose deployment.',
      'Your writers prefer a Notion-style WYSIWYG editor over editing MDX files — while the content stays plain Markdown.',
      'You want an RTL-aware editor and dedicated Arabic search behavior in addition to localized navigation and reader layout.',
      'You want built-in reader analytics and accept Cloudflare processing on the managed service.',
      'You want plain-Markdown export and the option to run the full stack from public source and self-hosted deployment configuration.',
    ],
  },
  verdict: [
    'Mintlify is the more mature product today. Free includes a custom domain, web editor, MCP server and API playground. Starter adds previews and a writing agent. Pro adds Assistant. Mintlify documents Arabic localization, headless frontends and static export by request on Enterprise. Test RTL editing and reader layouts in a trial.',
    'Nibleaf is strongest on full-stack self-hosting, browser-based Markdown editing, multilingual and RTL authoring, a focused bidirectional GitHub workflow, and self-hostable OpenAPI references powered by Scalar. Mintlify remains ahead on real-time collaboration, provider breadth, custom runtime components, integrations, personalization, and enterprise identity governance.',
  ],
  faqs: [
    {
      q: 'Is Nibleaf a good alternative to Mintlify?',
      a: 'It can be, if you value browser-based Markdown editing and Arabic/RTL support. Nibleaf Cloud covers editing, versioned publishing, search, custom domains, and analytics during its free beta, and the AGPL-3.0 release can be self-hosted. Mintlify remains ahead on API tooling.',
    },
    {
      q: 'Is Mintlify open source?',
      a: 'The Mintlify platform is closed source, although some components are open source. Its pricing page lists self-hosting on Enterprise only. Nibleaf’s public source repository is licensed under AGPL-3.0 and can be installed with Docker Compose.',
    },
    {
      q: 'How much does Mintlify cost?',
      a: `As of ${AS_OF}, Mintlify offers Free and custom Enterprise plans. Starter and Pro cost ${usd(mintlifyStarter.annual)} and ${usd(mintlifyPro.annual)} per month with annual billing, or ${usd(mintlifyStarter.monthly)} and ${usd(mintlifyPro.monthly)} with monthly billing.`,
    },
    {
      q: 'Can I migrate docs from Mintlify to Nibleaf?',
      a: 'Yes. Nibleaf imports public GitHub repositories that contain docs.json or mint.json and maps navigation, pages, and site branding. The 500-node limit counts both groups and pages. A larger import stops. If any Mintlify import fails, your draft stays as it was. Unsupported components stay in the imported MDX for manual review because Nibleaf cannot guarantee that Mintlify-specific rendering will carry over.',
    },
    {
      q: 'What does Nibleaf not have yet compared to Mintlify?',
      a: 'Nibleaf does not currently provide live multi-user co-editing, two-way GitLab or Bitbucket authoring, multi-repository projects (a Nibleaf site syncs with one repository), arbitrary runtime components or JavaScript, adaptive content, Mintlify’s breadth of integrations, or Enterprise SAML SSO and SCIM. Nibleaf does provide audiences, JWT reader handoff, GitHub draft-PR previews, exports, and changelog RSS.',
    },
  ],
};

export const nibleafVsGitbook: Comparison = {
  slug: 'nibleaf-vs-gitbook',
  image: 'editor',
  path: '/compare/nibleaf-vs-gitbook',
  competitorName: 'GitBook',
  competitorUrl: 'https://www.gitbook.com',
  metaTitle: 'Nibleaf vs GitBook — pricing and features, honestly compared',
  metaDescription:
    'Nibleaf vs GitBook: current pricing, editors, git workflow, Arabic/RTL, Markdown portability, and verified self-hosting availability.',
  heading: 'Nibleaf vs GitBook',
  breadcrumbName: 'Nibleaf vs GitBook',
  directAnswer: [
    `GitBook offers a free site for ${gitbookFreeUsers}. Premium and Ultimate charge per site and per team member. Nibleaf is a documentation platform with a free cloud beta, Markdown export, and Arabic/RTL support. GitBook also publishes its reader renderer under GPLv3, but its workspace and editor remain part of the hosted service.`,
    ENTITY_SENTENCE,
  ],
  competitorPricing: gitbookPricing,
  features: [
    {
      feature: 'Public self-hosting',
      nibleaf: yes('AGPL-3.0 source and Docker Compose deployment configuration'),
      competitor: partial('GPLv3 published-site renderer; not the full workspace'),
    },
    {
      feature: 'WYSIWYG block editor',
      nibleaf: yes('Notion-style; persists plain Markdown'),
      competitor: yes('Block-based editor'),
    },
    {
      feature: 'Custom domain on the free plan',
      nibleaf: yes('Included in the free beta'),
      competitor: yes('Included on Free'),
    },
    {
      feature: 'No per-seat fees',
      nibleaf: yes('Cloud is free during beta'),
      competitor: no(
        `${usd(gitbookPerUser.annual)} per team member/month billed annually or ${usd(gitbookPerUser.monthly)} monthly on Premium and Ultimate`,
      ),
    },
    {
      feature: 'Arabic & RTL with per-language page trees',
      nibleaf: yes('Built in from day one'),
      competitor: partial(
        'GitBook does not support right-to-left contributions. Paragraphs and headings adapt automatically, but lists and other blocks may be misaligned.',
      ),
    },
    {
      feature: 'Built-in analytics',
      nibleaf: yes('Included, privacy-friendly'),
      competitor: partial('Page views on every plan. Search insights and feedback start on Premium.'),
    },
    {
      feature: 'Markdown export & portability',
      nibleaf: yes('Markdown/MDX export; check component and asset compatibility at the destination'),
      competitor: yes('Via GitHub/GitLab sync'),
    },
    {
      feature: 'llms.txt for AI assistants',
      nibleaf: yes('Generated per published site'),
      competitor: yes('Also provides llms-full.txt, per-page Markdown, and MCP'),
    },
    {
      feature: 'Two-way git sync',
      nibleaf: partial('GitHub authoring with draft pull requests; GitLab remains one-way'),
      competitor: yes('GitHub & GitLab, on the free plan'),
    },
    { feature: 'API playground', nibleaf: yes('OpenAPI 3.x references powered by Scalar'), competitor: yes('On the free plan') },
    { feature: 'Preview deployments', nibleaf: yes('Immutable previews for GitHub draft pull requests'), competitor: yes('On the free plan') },
    {
      feature: 'Reader authentication & adaptive content',
      nibleaf: partial('Invitations, JWT handoff, and page-scoped access; no adaptive personalization'),
      competitor: yes('Ultimate plan'),
    },
    {
      feature: 'AI search & assistant',
      nibleaf: partial(ASK_AI),
      competitor: yes('AI search and answers from Premium, with usage credits'),
    },
    { feature: 'SAML SSO', nibleaf: planned(), competitor: yes('Enterprise plan') },
  ],
  pickCompetitor: {
    title: 'When to pick GitBook instead',
    reasons: [
      'You need two-way GitLab sync today — Nibleaf’s two-way workflow currently targets GitHub.',
      'You need adaptive reader personalization rather than invitations, JWT handoff, and page-scoped access.',
      'You want a hosted AI assistant that is already operated for you, without configuring and evaluating optional retrieval and answer providers.',
      'You need SAML SSO or GitBook’s mature enterprise governance today.',
    ],
  },
  pickNibleaf: {
    title: 'When to pick Nibleaf',
    reasons: [
      'You need the full editor, publishing pipeline, and reader to be deployable together. GitBook self-hosts only its published-site renderer.',
      'You want RTL-aware authoring, language-specific page trees, and Arabic search; verify the equivalent GitBook workflow with representative content.',
      'You want your content to stay plain Markdown you can export and move any time.',
    ],
  },
  verdict: [
    'GitBook is a capable hosted product with git sync, API playgrounds, and preview deployments on the free plan, plus reader authentication and AI features on higher tiers. Its published-site renderer is open source and can be self-hosted, but GitBook discourages that path and cannot guarantee support, maintenance, or updates and it does not include the hosted workspace and editor.',
    `Nibleaf Cloud covers WYSIWYG editing over Markdown, versioned publishing, search, custom domains, analytics, Arabic/RTL, GitHub pull-request previews, private readers, and Scalar OpenAPI references. ${ASK_AI} The support MCP can draft, edit, move, translate, set visibility, and publish only after a confirmed preview. It offers Read only / Support writer / Full admin presets, OAuth sign-in or expiring personal keys, and is off by default for self-hosters. If you need two-way GitLab sync, adaptive content, a fully operated hosted assistant, or SAML today, GitBook is the safer fit.`,
  ],
  faqs: [
    {
      q: 'Is Nibleaf a good alternative to GitBook?',
      a: 'It can be for teams that want a block editor over Markdown, Arabic and RTL support, full-stack self-hosting, GitHub pull-request previews and private readers. GitBook offers two-way GitLab sync, adaptive content, managed AI answers and enterprise SSO. Nibleaf Ask AI requires a provider key and site opt-in.',
    },
    {
      q: 'How much does GitBook cost?',
      a: `As of ${AS_OF}, GitBook Free includes ${gitbookFreeUsers} and a custom domain. With annual billing, Premium costs ${usd(gitbookPremium.annual)} and Ultimate costs ${usd(gitbookUltimate.annual)} per site per month, plus ${usd(gitbookPerUser.annual)} per team member per month. Enterprise pricing is custom.`,
    },
    {
      q: 'Can I self-host GitBook?',
      a: 'GitBook’s GPLv3 published-site renderer can be self-hosted, but GitBook discourages this path and cannot guarantee support, maintenance, or updates. The hosted workspace and editor are not included. Nibleaf publishes its full AGPL-3.0 stack and Docker Compose deployment configuration for self-hosting.',
    },
    {
      q: 'Does Nibleaf have git sync like GitBook?',
      a: 'Yes for GitHub. Nibleaf can commit browser edits to a dedicated branch, create or update a draft pull request, reconcile upstream changes, and publish an immutable noindex preview. Existing GitLab connections remain one-way today.',
    },
    {
      q: 'Which is better for Arabic or RTL documentation?',
      a: 'Nibleaf provides per-language page trees, RTL-aware editor and reader UI, and bilingual search. GitBook detects right-to-left text in paragraphs and headings. It does not support right-to-left contributions, and lists and other blocks may be misaligned.',
    },
  ],
};

const nibleafVsDocusaurus: Comparison = {
  slug: 'nibleaf-vs-docusaurus',
  image: 'editor',
  path: '/compare/nibleaf-vs-docusaurus',
  competitorName: 'Docusaurus',
  competitorUrl: 'https://docusaurus.io',
  metaTitle: 'Nibleaf vs Docusaurus: docs platform vs static site',
  metaDescription:
    'Nibleaf vs Docusaurus: browser-based docs platform versus static docs-as-code, compared on editing, search, hosting, Arabic/RTL, and ownership.',
  heading: 'Nibleaf vs Docusaurus',
  breadcrumbName: 'Nibleaf vs Docusaurus',
  directAnswer: [
    'Docusaurus is a free, MIT-licensed static site generator whose MDX source lives in Git. Nibleaf is a documentation platform with a WYSIWYG editor, publishing, search, analytics, a free cloud beta, and a public AGPL-3.0 self-hosted release.',
    ENTITY_SENTENCE,
  ],
  competitorPricing: docusaurusPricing,
  features: [
    { feature: 'Open source', nibleaf: yes('AGPL-3.0'), competitor: yes('MIT') },
    {
      feature: 'WYSIWYG editor for non-developers',
      nibleaf: yes('Notion-style blocks over plain Markdown'),
      competitor: no('MDX edited in your code editor'),
    },
    {
      feature: 'Hosted option',
      nibleaf: yes('Free cloud beta at nibleaf.com'),
      competitor: no('You build and deploy the static output yourself'),
    },
    {
      feature: 'Publish without a build pipeline',
      nibleaf: yes('Publish straight from the editor'),
      competitor: no('Build static output, then deploy or redeploy that output'),
    },
    {
      feature: 'Built-in search',
      nibleaf: partial(
        'Built-in Orama full-text/fuzzy search. Section links, recent queries, cross-language results, retry states, and optional Qdrant retrieval are available on Nibleaf Cloud and in self-hosted releases since v0.2.1',
      ),
      competitor: partial('Typically the Algolia integration or community plugins'),
    },
    {
      feature: 'i18n incl. RTL',
      nibleaf: yes('Per-language page trees, Arabic-first'),
      competitor: yes('i18n out of the box; RTL locales supported'),
    },
    {
      feature: 'Versioning',
      nibleaf: yes('Every publish is a snapshot'),
      competitor: yes('Docs versioning built in'),
    },
    { feature: 'Custom domains', nibleaf: yes(), competitor: yes('Via whatever host you deploy to') },
    {
      feature: 'Built-in reader analytics',
      nibleaf: yes(
        'First-party event analytics. Consent-aware event handling, search-text controls and docs-owner insights (optional ClickHouse when self-hosting) are available on Nibleaf Cloud and in self-hosted releases since v0.2.1.',
      ),
      competitor: no('Bring your own'),
    },
    {
      feature: 'Full code-level theme control (React)',
      nibleaf: partial('Theming, branding, and MDX components — not arbitrary code'),
      competitor: yes('It is a React codebase you own'),
    },
    {
      feature: 'OpenAPI playground / API try-it',
      nibleaf: yes('OpenAPI 3.x references powered by Scalar'),
      competitor: partial('Via community plugins'),
    },
    {
      feature: 'Docs-as-code with git and PR reviews',
      nibleaf: partial('Two-way GitHub authoring with draft pull requests and immutable previews'),
      competitor: yes('Your repo is the source of truth'),
    },
  ],
  pickCompetitor: {
    title: 'When to pick Docusaurus instead',
    reasons: [
      'Your writers are developers and your docs already live in a git repo with PR reviews.',
      'You want full code-level control: it is a React/MDX codebase, so any customization is possible.',
      'You want free static hosting anywhere (GitHub Pages, Netlify, your own CDN) with no platform in the loop.',
      'You rely on its plugin ecosystem — Algolia search, OpenAPI plugins, blogs, and more.',
    ],
  },
  pickNibleaf: {
    title: 'When to pick Nibleaf',
    reasons: [
      'Non-developers write your docs: Nibleaf gives them a Notion-style WYSIWYG editor, no git or Node.js required.',
      'You want browser publishing with preflight, confirmation, immutable snapshots, and monitored deployment status.',
      'You want search and reader analytics built in, without wiring up Algolia or an analytics service.',
      'You want a managed option in free beta with custom domains and do not require immediate self-hosting.',
      'You need Arabic/RTL editing in the authoring UI itself, not just in the rendered output.',
    ],
  },
  verdict: [
    'Docusaurus is excellent at what it does. If engineers are happy in Git and want control of a React codebase, it costs nothing and has a mature public distribution.',
    'Nibleaf trades some of that code-level control for a platform normal humans can operate: a real editor, browser publishing with confirmation and queued deployment, built-in search and analytics, and a hosted option. Teams often outgrow docs-as-code in the other direction — when product managers, support, and technical writers need to contribute without a pull request. That is the case Nibleaf is built for.',
  ],
  faqs: [
    {
      q: 'Is Docusaurus free?',
      a: 'Yes. Docusaurus is open source under the MIT license. You pay only for hosting the static output, which can be free on services like GitHub Pages.',
    },
    {
      q: 'What is the difference between Nibleaf and Docusaurus?',
      a: 'Docusaurus is a static site generator: content is MDX in Git, and developers build and deploy the site. Nibleaf is a documentation platform with a WYSIWYG editor over Markdown, versioned publishing, built-in search and analytics, a free cloud beta, and a public AGPL-3.0 self-hosted release.',
    },
    {
      q: 'Does Docusaurus support Arabic and RTL?',
      a: 'Yes — the Docusaurus i18n docs state that right-to-left locales such as Arabic and Hebrew are supported. Nibleaf additionally makes the authoring experience RTL-aware: per-language page trees and an editor that handles RTL text natively.',
    },
    {
      q: 'Can I self-host Nibleaf and Docusaurus?',
      a: 'A Docusaurus site is static files you can serve from any web server or CDN. Nibleaf is a full-stack application with public source and Docker Compose deployment configuration.',
    },
    {
      q: 'Which is better for non-developers?',
      a: 'Nibleaf. Contributors write in a Notion-style WYSIWYG editor and publish from the browser. With Docusaurus, contributors edit MDX files and changes go through git and a build pipeline.',
    },
  ],
};

/** One-line, fair descriptions reused across the /alternatives roundups. */
const nibleafAlternativeEntry: AlternativeEntry = {
  name: 'Nibleaf',
  facts: {
    editor: 'Visual editor for Markdown',
    git: 'Two-way GitHub sync',
    hosting: 'Hosted or self-hosted',
    license: NIBLEAF_FACTS.license,
    domains: 'Included',
    price: 'Free while in beta',
  },
  url: '/',
  isNibleaf: true,
  description:
    'Nibleaf supports Arabic editing and search, Markdown export, pull request previews and private reader access. It lacks SAML, SCIM and adaptive content.',
  bestFor: 'Teams that write in both Arabic and English and want to choose where their docs run.',
};

const docusaurusEntry: AlternativeEntry = {
  name: 'Docusaurus',
  sources: {
    editor: 'https://docusaurus.io/docs/markdown-features/react',
    git: 'https://docusaurus.io/docs/deployment',
    hosting: 'https://docusaurus.io/docs/deployment',
    license: 'https://github.com/facebook/docusaurus/blob/main/LICENSE',
    domains: 'https://docusaurus.io/docs/deployment',
    price: 'https://github.com/facebook/docusaurus/blob/main/LICENSE',
  },
  facts: {
    editor: 'Code editor for MDX',
    git: 'Git repository and pull requests',
    hosting: 'Self-hosted',
    license: 'MIT',
    domains: 'Through your host',
    price: 'Free',
  },
  url: 'https://docusaurus.io',
  description: 'You can embed React components in MDX. Docusaurus includes versioning and internationalization with right-to-left locales.',
  bestFor: 'Developer teams that want docs-as-code with full control of a React codebase.',
};

const starlightEntry: AlternativeEntry = {
  name: 'Starlight',
  sources: {
    editor: 'https://docs.astro.build/en/editor-setup/',
    git: 'https://docs.astro.build/en/guides/deploy/',
    license: 'https://github.com/withastro/starlight/blob/main/LICENSE',
    hosting: 'https://docs.astro.build/en/guides/deploy/',
    domains: 'https://docs.astro.build/en/guides/deploy/github/',
    price: 'https://github.com/withastro/starlight/blob/main/LICENSE',
  },
  facts: {
    editor: 'Any code editor',
    git: 'Files in your Git repository',
    hosting: 'Self-hosted',
    license: 'MIT',
    domains: 'Through your host',
    price: 'Free',
  },
  url: 'https://starlight.astro.build',
  description: 'This Astro theme builds a static site from Markdown, Markdoc or MDX with search, internationalization and dark mode.',
  bestFor: 'Fast static docs sites with minimal setup, especially if you already like Astro.',
};

const scalarEntry: AlternativeEntry = {
  name: 'Scalar',
  sources: {
    editor: 'https://scalar.com/products/docs/getting-started',
    hosting: 'https://github.com/scalar/scalar#readme',
    domains: 'https://scalar.com/products/docs',
    // The client license is confirmed separately at https://scalar.com/products/api-client.
    license: 'https://scalar.com/products/docs',
    price: SCALAR_FACTS.sourceUrl,
  },
  facts: {
    editor: 'Web editor, or Markdown and MDX files',
    git: 'Two-way Git sync',
    hosting: 'Hosted, with self-hosting for the API reference',
    license: 'MIT for the API reference and client',
    domains: 'Included from Pro',
    price: `${usd(scalarPro.monthly)}/month, or ${usd(scalarPro.annual)}/month billed yearly (Pro)`,
  },
  url: 'https://scalar.com/products/docs',
  description:
    'Scalar generates interactive references from OpenAPI or AsyncAPI and supports Markdown and MDX guides. Publishing a docs site requires a paid plan after the seven-day trial.',
  bestFor: 'Teams whose documentation is primarily an API reference.',
};

const gitbookEntry: AlternativeEntry = {
  name: 'GitBook',
  facts: {
    editor: 'Block editor',
    git: 'GitHub and GitLab sync',
    hosting: 'Hosted workspace',
    license: 'GPLv3 for the reader',
    domains: 'Included on Free',
    price: 'Free',
  },
  url: 'https://www.gitbook.com',
  description: `GitBook Free includes ${gitbookFreeUsers}. Premium adds AI search and Ultimate adds authenticated access.`,
  bestFor: 'Teams that want a managed, all-in-one docs tool and are happy with SaaS pricing.',
};

const mintlifyEntry: AlternativeEntry = {
  name: 'Mintlify',
  facts: {
    editor: 'Web editor for MDX',
    git: 'GitHub and GitLab',
    hosting: 'Hosted, with self-hosting on Enterprise',
    license: 'Platform is not open source',
    domains: 'Included on Free',
    price: 'Free',
  },
  url: 'https://www.mintlify.com',
  description: 'Mintlify Free includes an API playground. Starter adds a writing agent and previews, and Pro adds Assistant.',
  bestFor: 'API-heavy startup docs where AI tooling and an API playground matter most.',
};

const mintlifyMigration: Migration = {
  source: `Nibleaf reads \`docs.json\` or \`mint.json\` from a public GitHub repository, up to ${NIBLEAF_FACTS.importNodeLimit} groups and pages in an import. It stops if the navigation lists a page that has no file in the repository. Nibleaf skips files excluded by \`.mintignore\` beside the configuration file. If navigation lists an excluded page, the import stops. Nibleaf saves languages, versions and pages together. A source version named \`main\` goes to the matching version only when the import succeeds. There is no preview, so import into a new site first.`,
  rows: [
    { item: 'pages', outcome: 'moves', text: 'Pages and navigation groups' },
    { item: 'languages', outcome: 'moves', text: 'Languages and versions' },
    { item: 'images', outcome: 'moves', text: 'Images in the repository' },
    { item: 'branding', outcome: 'moves', text: 'Primary color, logo, favicon and navigation links, where your Nibleaf site has none yet' },
    { item: 'addresses', outcome: 'changes', text: 'Page addresses are built from the names of the navigation groups and the file' },
    { item: 'components', outcome: 'changes', text: 'Tabs, steps and accordions become plain text, under a heading if they have a title' },
    { item: 'restricted', outcome: 'changes', text: 'Pages that the repository marks as restricted are hidden from all readers' },
    {
      item: 'dashboardAccess',
      outcome: 'lost',
      text: 'Restrictions set only in Mintlify’s dashboard. Check who can read those pages before you publish',
    },
    {
      item: 'redirects',
      outcome: 'lost',
      text: 'The import result lists how many redirects were left out. After importing, add each redirect under Settings → Redirects, for example `/old-guide` to `/guides/setup`.',
    },
    {
      item: 'api',
      outcome: 'lost',
      text: 'API pages generated from an OpenAPI file',
    },
    {
      item: 'snippets',
      outcome: 'lost',
      text: 'Reusable snippets are not expanded, and custom React components are not rendered. Text inside a component still shows',
    },
  ],
};

const gitbookMigration: Migration = {
  source: `Nibleaf reads a GitBook space from its public Git Sync repository on GitHub, up to ${NIBLEAF_FACTS.importNodeLimit} pages and groups in one import. Before you import, a preview lists broken links, redirects and content that changes. It flags missing covers, tags, search keywords, variable values, image sizes and separate dark mode images. It does not flag changes to attached files or the loss of page group names from addresses.`,
  rows: [
    { item: 'pages', outcome: 'moves', text: 'Pages, subpages and their order' },
    { item: 'blocks', outcome: 'moves', text: 'Hints, tabs, steps, code blocks and formulas' },
    { item: 'images', outcome: 'moves', text: 'Images and their captions' },
    { item: 'links', outcome: 'moves', text: 'Links between pages' },
    { item: 'redirects', outcome: 'moves', text: 'Up to 100 redirects in `.gitbook.yaml`, if your Nibleaf site has none yet' },
    { item: 'addresses', outcome: 'changes', text: 'Page addresses lose the name of the page group' },
    {
      item: 'conditions',
      outcome: 'changes',
      text: 'Conditional text is left out. Pages with an `if` setting or a condition the import cannot read are imported hidden',
    },
    {
      item: 'reusable',
      outcome: 'changes',
      text: 'Reusable content is copied into each page that uses it. Files restricted by a condition or with unreadable settings are left out',
    },
    { item: 'variables', outcome: 'changes', text: 'Variables show their name instead of their value' },
    { item: 'api', outcome: 'changes', text: 'API operations become cards' },
    { item: 'schemas', outcome: 'lost', text: 'API schemas' },
    { item: 'covers', outcome: 'lost', text: 'Covers, tags and search keywords are left out. The preview names the affected pages' },
    { item: 'imageSizes', outcome: 'lost', text: 'Image sizes and separate images for dark mode' },
    { item: 'site', outcome: 'lost', text: 'Comments, change requests, site design and your domain' },
  ],
  redirect: {
    text: 'To keep an old address working, add it to `.gitbook.yaml` before you import:',
    file: '.gitbook.yaml',
    // migration-guides.test.ts imports this file.
    code: 'redirects:\n  getting-started/install: getting-started/install.md\n',
  },
};

const mintlifyAlternatives: AlternativesRoundup = {
  slug: 'mintlify',
  image: 'search',
  migration: mintlifyMigration,
  path: '/alternatives/mintlify',
  competitorName: 'Mintlify',
  competitorUrl: 'https://www.mintlify.com',
  metaTitle: 'Mintlify alternatives: 5 hosted and open-source tools (2027)',
  metaDescription:
    'Compare five Mintlify alternatives by editor, Git workflow, hosting, license, custom domains and starting price. See how to move your docs to Nibleaf.',
  heading: 'Mintlify alternatives',
  breadcrumbName: 'Mintlify alternatives',
  directAnswer: [
    `Five Mintlify alternatives are Nibleaf (our product, open source under ${NIBLEAF_FACTS.license}), Docusaurus, Starlight, Scalar, and GitBook. You can self-host Nibleaf with Docker Compose.`,
  ],
  competitorPricing: mintlifyPricing,
  alternatives: [nibleafAlternativeEntry, docusaurusEntry, starlightEntry, scalarEntry, gitbookEntry],
  faqs: [
    {
      q: 'What is the best open-source alternative to Mintlify?',
      a: 'Docusaurus or Starlight are strong open-source choices if you prefer a static generator and docs-as-code. Nibleaf is the full-stack option: its public AGPL-3.0 repository includes Docker Compose deployment configuration.',
    },
    {
      q: 'What is the best free alternative to Mintlify?',
      a: 'Docusaurus and Starlight are free software, with hosting costs determined by where you deploy the static output. Nibleaf Cloud is free while in beta. Mintlify also offers a Free plan.',
    },
    {
      q: 'Why would I switch away from Mintlify?',
      a: 'Common reasons are wanting a different ownership model, a static docs-as-code workflow, exportable Markdown in a browser editor, or an RTL-aware authoring workflow with Arabic search. Validate those needs in both products; Mintlify remains a strong option.',
    },
    {
      q: 'Is Nibleaf really free?',
      a: 'Nibleaf Cloud is free while in beta, with fair-use limits and no credit card. No paid cloud plan is currently offered. The self-hosted release is free under AGPL-3.0; operators pay only for their own infrastructure and services.',
    },
  ],
};

const gitbookAlternatives: AlternativesRoundup = {
  slug: 'gitbook',
  image: 'editor',
  migration: gitbookMigration,
  path: '/alternatives/gitbook',
  competitorName: 'GitBook',
  competitorUrl: 'https://www.gitbook.com',
  metaTitle: 'GitBook alternatives: 5 open-source and hosted tools (2027)',
  metaDescription:
    'Compare five GitBook alternatives by editor, Git workflow, hosting, license, custom domains and starting price. See how to move your docs to Nibleaf.',
  heading: 'GitBook alternatives',
  breadcrumbName: 'GitBook alternatives',
  directAnswer: [
    `Five GitBook alternatives are Nibleaf (our product, open source under ${NIBLEAF_FACTS.license}), Docusaurus, Starlight, Scalar, and Mintlify. You can self-host Nibleaf with Docker Compose.`,
  ],
  competitorPricing: gitbookPricing,
  alternatives: [nibleafAlternativeEntry, docusaurusEntry, starlightEntry, scalarEntry, mintlifyEntry],
  faqs: [
    {
      q: 'What is the best open-source alternative to GitBook?',
      a: 'Docusaurus and Starlight are strong open-source choices if you prefer a static generator. Nibleaf is closer to GitBook’s browser-editor workflow and provides both a free cloud beta and a public AGPL-3.0 self-hosted release.',
    },
    {
      q: 'What is the cheapest GitBook alternative with a custom domain?',
      a: 'GitBook Free and Mintlify Free both include a custom domain. Nibleaf includes custom domains in its free cloud beta. Static generators support custom domains through your host.',
    },
    {
      q: 'Can I self-host a GitBook alternative?',
      a: 'Yes. Docusaurus and Starlight produce static files you can host anywhere. GitBook’s GPLv3 renderer can publish a self-hosted reader, but not the complete hosted workspace. Nibleaf publishes its full AGPL-3.0 stack and Docker Compose deployment configuration.',
    },
    {
      q: 'What does Nibleaf lack compared to GitBook?',
      a: `Nibleaf’s gaps include two-way GitLab authoring, adaptive content, and SAML SSO. ${ASK_AI} The support MCP can draft, edit, move, translate, set visibility, and publish only after a confirmed preview. It offers Read only / Support writer / Full admin presets, OAuth sign-in or expiring personal keys, and is off by default for self-hosters.`,
    },
  ],
};

const readmeAlternatives: AlternativesRoundup = {
  slug: 'readme',
  image: 'reader',
  migration: {
    source:
      'Nibleaf has no ReadMe importer. Export your guides as Markdown, prepare the files by hand and use the GitBook importer. This importer needs a public GitHub repository. Remove private content before you push any files. For a private repository, use the Git connection instead.',
    rows: [
      { item: 'pages', outcome: 'moves', text: 'Pages, subpages and their order if you list them in `SUMMARY.md`' },
      { item: 'categories', outcome: 'changes', text: 'Category headings in `SUMMARY.md` become sidebar headings' },
      {
        item: 'blocks',
        outcome: 'lost',
        text: 'Rewrite reusable content, embeds and ReadMe tables in Markdown to keep them. Links such as `doc:limits` break.',
      },
      { item: 'api', outcome: 'lost', text: 'Rebuild the API reference from your OpenAPI file and recreate versions and translations by hand' },
    ],
  },
  path: '/alternatives/readme',
  competitorName: 'ReadMe',
  competitorUrl: 'https://readme.com',
  metaTitle: 'ReadMe alternatives: 5 API and product-docs options (2027)',
  metaDescription:
    'Compare five ReadMe alternatives by editor, Git workflow, hosting, license, custom domains and starting price. See how to move your docs to Nibleaf.',
  heading: 'ReadMe alternatives',
  breadcrumbName: 'ReadMe alternatives',
  directAnswer: [
    `Five ReadMe alternatives are Nibleaf (our product, open source under ${NIBLEAF_FACTS.license}), Scalar, Mintlify, Docusaurus, and Starlight. You can self-host Nibleaf with Docker Compose.`,
  ],
  competitorPricing: readmePricing,
  alternatives: [nibleafAlternativeEntry, scalarEntry, mintlifyEntry, docusaurusEntry, starlightEntry],
  faqs: [
    {
      q: 'What is the best open-source alternative to ReadMe?',
      a: 'For API references, Scalar has an open-source client and generates references from OpenAPI documents; Docusaurus covers this through community plugins. Nibleaf’s public AGPL-3.0 release includes Scalar-powered OpenAPI references alongside its guide editor.',
    },
    {
      q: 'How much does ReadMe cost?',
      a: `As of ${AS_OF}, ReadMe Starter is free for ${WORDS[readmeStarter.projects]} project with an API reference, custom domain and Ask AI. Pro costs ${usd(readmePro.annual)} per month billed annually for ${WORDS[readmePro.projects]} project. Enterprise has custom annual pricing.`,
    },
    {
      q: 'Does Nibleaf have an interactive API reference like ReadMe?',
      a: 'Yes. Nibleaf validates OpenAPI 3.x documents, publishes generated endpoint and schema pages with Scalar, and includes browser-based API try-it alongside guides and bilingual Arabic/English documentation.',
    },
    {
      q: 'Is Nibleaf really free?',
      a: 'Nibleaf Cloud is free while in beta, with fair-use limits and no credit card. No paid cloud plan is currently offered. The self-hosted release is free under AGPL-3.0; operators pay for their own infrastructure and services.',
    },
  ],
};

const bookstack: AlternativeEntry = {
  name: 'BookStack',
  url: 'https://www.bookstackapp.com/',
  sources: {
    editor: 'https://www.bookstackapp.com/',
    git: 'https://www.bookstackapp.com/',
    hosting: 'https://www.bookstackapp.com/',
    license: 'https://www.bookstackapp.com/',
    domains: 'https://www.bookstackapp.com/docs/admin/commands/',
    price: 'https://www.bookstackapp.com/',
  },
  facts: {
    editor: 'Visual or Markdown',
    git: 'No Git sync listed',
    hosting: 'Self-hosted',
    license: 'MIT',
    domains: 'Set the site URL',
    price: 'Free',
  },
  description: 'BookStack groups pages into books and chapters. You can search across books or within a single book.',
  bestFor: 'Teams that organize internal manuals by chapter.',
};

const mediawikiManual = 'https://www.mediawiki.org/wiki/Manual:What_is_MediaWiki%3F';
const mediawiki: AlternativeEntry = {
  name: 'MediaWiki',
  url: mediawikiManual,
  sources: {
    editor: 'https://www.mediawiki.org/wiki/Extension:VisualEditor',
    git: 'https://www.mediawiki.org/wiki/Bundled_extensions_and_skins',
    hosting: 'https://www.mediawiki.org/wiki/Manual:Installation_guide',
    license: 'https://www.mediawiki.org/wiki/Copyright',
    domains: 'https://www.mediawiki.org/wiki/Manual:$wgServer',
    price: mediawikiManual,
  },
  facts: {
    editor: 'Wikitext, or the bundled VisualEditor extension',
    git: 'No Git sync extension bundled',
    hosting: 'Self-hosted',
    license: 'GPL-2.0-or-later',
    domains: 'Set the server URL',
    price: 'Free',
  },
  description: 'MediaWiki stores edits in a database and keeps previous versions so contributors can undo changes.',
  bestFor: 'Teams that maintain a shared reference in wikitext.',
};

const introduction = 'https://docs.nibleaf.com/getting-started/introduction';
const wikiJsAlternatives: AlternativesRoundup = {
  slug: 'wikijs',
  image: 'editor',
  path: '/alternatives/wikijs',
  competitorName: 'Wiki.js',
  competitorUrl: WIKIJS_FACTS.features,
  metaTitle: '5 Wiki.js alternatives for wikis and product docs (2027)',
  metaDescription:
    'Compare five Wiki.js alternatives you can self-host by editor, Git workflow and license. See when to keep Wiki.js and how to move Markdown pages to Nibleaf.',
  heading: 'Wiki.js alternatives',
  breadcrumbName: 'Wiki.js alternatives',
  directAnswer: [
    `Five Wiki.js alternatives are Nibleaf (our product, open source under ${NIBLEAF_FACTS.license}), BookStack, MediaWiki, Docusaurus and Starlight. All are free to self-host. You can run Nibleaf with Docker Compose.`,
  ],
  sources: [
    'Wiki.js ',
    { label: '3.0 became stable on November 1, 2026', href: WIKIJS_FACTS.release },
    '. If you run 2.x, you ',
    { label: 'cannot upgrade in place', href: WIKIJS_FACTS.upgrade },
    '. Update to the latest 2.x release first. Then export a migration package and import it into a new 3.x installation. Wiki.js 3 stores pages in a database and requires ',
    { label: 'PostgreSQL 17, 18 or 19', href: WIKIJS_FACTS.database },
    '. It offers ',
    { label: 'Markdown and visual editors and two-way Git sync', href: WIKIJS_FACTS.features },
    ' through its ',
    { label: 'Git storage module', href: WIKIJS_FACTS.storage },
    '.',
  ],
  exclusion: ['We left out Outline because its ', { label: 'Business Source License', href: OUTLINE_LICENSE }, ' is not an open source license.'],
  migration: {
    source:
      'Nibleaf has no Wiki.js importer. Wiki.js Git sync can save your Markdown files in a GitHub repository. Use a copy of the repository, so Nibleaf’s pull requests cannot change your wiki. Keep private pages in a private repository. On a new Nibleaf site, choose Git repository under Settings → Import, then Configure in Git settings. The Git connection works with public and private repositories. To sync after every push, add a webhook in GitHub.',
    rows: [
      {
        item: 'pages',
        outcome: 'moves',
        text: 'As an owner or admin, connect the repository with a fine-grained GitHub token. Set Content path to the folder that holds your pages, such as `en`. Select Import existing docs to create drafts from the `.md` and `.mdx` files in the folder you chose.',
      },
      {
        item: 'layout',
        outcome: 'changes',
        text: 'Folders become navigation groups. Rewrite Wiki.js-specific formatting in Markdown and check links before publishing.',
      },
      {
        item: 'access',
        outcome: 'lost',
        text: 'Images and attachments stay in the repository. Upload images to Nibleaf, host attachments where your readers can access them and update the links. Wiki.js page history, tags, permissions and comments do not come across. New sites are public by default, so set up reader access before publishing.',
      },
    ],
  },
  competitorPricing: {
    productName: 'Wiki.js',
    sourceUrl: WIKIJS_FACTS.license,
    sourceKind: 'license',
    sourceLabel: 'Wiki.js LICENSE',
    asOf: checkedOn('en', WIKIJS_FACTS.asOf),
    rows: [{ plan: 'Wiki.js', price: 'Free', includes: 'Self-hosted under AGPL-3.0. You provide the server and PostgreSQL database.' }],
  },
  alternatives: [
    {
      ...nibleafAlternativeEntry,
      description:
        'You write in the browser, and Nibleaf stores each page as Markdown. You can publish on Nibleaf Cloud or run Nibleaf on your own servers.',
      sources: {
        editor: introduction,
        git: 'https://docs.nibleaf.com/use-nibleaf/git-authoring',
        hosting: introduction,
        license: 'https://github.com/lord007tn/nibleaf/blob/main/LICENSE',
        domains: 'https://docs.nibleaf.com/use-nibleaf/custom-domains',
        price: introduction,
      },
    },
    bookstack,
    mediawiki,
    docusaurusEntry,
    starlightEntry,
  ],
  faqs: [
    {
      q: 'When should we keep Wiki.js?',
      a: 'Keep Wiki.js if you need both SAML sign-in and two-way Git sync in a self-hosted wiki. Nibleaf has no SAML. BookStack supports SAML but does not list Git sync as a feature.',
    },
    {
      q: 'Can we move a private wiki without making the repository public?',
      a: 'Yes. Connect a private GitHub repository and make your Nibleaf site private before you publish.',
    },
  ],
};

export const comparisons = [nibleafVsMintlify, nibleafVsGitbook, nibleafVsDocusaurus];
export const roundups = [mintlifyAlternatives, gitbookAlternatives, readmeAlternatives, wikiJsAlternatives];
