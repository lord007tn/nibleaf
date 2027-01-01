import { draftSource, readerSetup } from '@/components/marketing/copy/ai.en';
import { marketingMarkdownSourceUrls } from '@/lib/marketing-sitemap';

/** Public product copy shared by the machine-readable marketing documents. */
const capabilities = `Nibleaf is an AGPL-3.0 documentation platform with a browser editor over Markdown/MDX, versioned publishing, built-in search, Arabic/RTL authoring, and custom domains.

- Authoring: visual and source editing, supported MDX components, review comments on supported block anchors, and a command palette. A guided dashboard home with a start-here checklist is available on Nibleaf Cloud and in self-hosted releases since v0.2.1. Exported components and assets need compatible rendering at the destination; arbitrary MDX fidelity is not guaranteed.
- Publishing: preflight and confirmation queue an immutable snapshot deployment with monitored status. The last ready publication stays live during a new deployment. Rollback restores an earlier published snapshot through a new deployment.
- Search: built-in Orama full-text/fuzzy search that needs no AI key or Qdrant. Section links, recent queries, cross-language results, keyboard/mobile controls, retry states, and optional hybrid retrieval (Qdrant, an embedding connection, an index, and an evaluated cutover from the default shadow mode) are available on Nibleaf Cloud and in self-hosted releases since v0.2.1.
- Ask AI reader chat with section citations, follow-ups, refusal and optional support links, site AI connections to OpenAI or OpenRouter, the support MCP, and docs-owner insights are available on Nibleaf Cloud and in self-hosted releases since v0.2.1.
- ${readerSetup} The published index must be ready. The server operator must enable answers from the server key. Request and token budgets apply. The site’s AI connection can fund embeddings and answers. ${draftSource}
- Support MCP: project-bound tools can draft, edit, move, translate and set page visibility in the working copy. Presets are Read only / Support writer / Full admin, with OAuth sign-in or expiring personal keys. MCP is off by default for self-hosters. Before publishing, call preview_publish and show the user the preview. Publishing includes everyone’s pending changes. The preview lists up to 50 changed pages. If the list is truncated, ask the user to review the full list in the dashboard’s publish dialog before approving. Only after explicit approval, call publish_changes with confirm: true and the preview token. The token expires after 10 minutes. If pending changes differ, request a new preview and approval. No arbitrary deletion or general settings-write tools are exposed.
- Analytics: first-party event analytics. Consent-aware event handling, hashed identities, search-text controls and docs-owner insights are available on Nibleaf Cloud and in self-hosted releases since v0.2.1. Insights cover pages, channels, failed searches, feedback, AI crawler activity, AI referrals, and web vitals; self-hosters need optional ClickHouse and its ingestion/migrations. Crawler requests are not proof of training or citation. Unavailable data stays unknown. Assistant conversation, rating, content-gap and usage reports additionally depend on capture, consent, encryption-key configuration and ingestion; provider-reported cost may be unknown.
- Themes: Harbor, Manuscript, and Signal reader layouts with light/dark and RTL support, available on Nibleaf Cloud and in self-hosted releases since v0.2.1.
- Languages: English and Arabic authoring, RTL editor/reader behavior, per-language page trees, and hreflang for linked, enabled, indexable translations. There are 12 interface locale options, with some strings still in English.
- Git: two-way GitHub authoring with draft pull requests and immutable previews; GitLab and generic public Git imports are one-way.
- Exports: Markdown, static HTML, and PDF; daily, weekly, or monthly snapshot archive schedules with retention and private downloads. Export limits apply; content exports are not database backups.
- Reader sites: custom domains, private reader access, Scalar-powered OpenAPI references, changelog RSS, server-rendered pages, canonical metadata, sitemaps, and Markdown/llms discovery.
- Current gaps: no live multi-user co-editing, SAML/SCIM, or adaptive content.`;

const operations = `Nibleaf Cloud is free during the beta, with no card at sign-up. No paid cloud plan is offered today. No future price, date, or beta discount is committed here. No page or seat plan cap is published for the beta; fair-use safeguards, feature limits, and operator quotas still apply.

The self-hosted release provides public source and Docker Compose deployment configuration for the app, API, worker, PostgreSQL, cache, and object storage. Check actual release assets and prerequisites before installing. Operators manage DNS, TLS, backups, monitoring, upgrades, optional services, and recovery. S3-compatible storage is an instance-operator integration. Operators pay infrastructure and external-service costs; AI provider calls and configured storage or email services can send data outside the host.`;

export function marketingLlms(origin: string): string {
  return `# Nibleaf

> Documentation with a visual Markdown editor, publishing, search, Arabic/RTL, a free cloud beta, and self-hosting.

Last reviewed: 2026-12-29

${capabilities}

${operations}

## Pages and agent access

- [Home](${origin}/_index.md)
- [Arabic home](${origin}/ar.md)
- [Pricing](${origin}/pricing.md)
- [Arabic pricing](${origin}/ar/pricing.md)
- [Self-hosting](${origin}/self-hosting.md)
- [Arabic self-hosting](${origin}/ar/self-hosting.md)
- [English guides](${origin}/guides.md)
- [Arabic guides](${origin}/ar/guides.md)
- [Documentation for support teams](${origin}/use-cases/support-teams.md)
- [Arabic documentation for support teams](${origin}/ar/use-cases/support-teams.md)
- [API documentation](${origin}/use-cases/api-docs.md)
- [Arabic API documentation](${origin}/ar/use-cases/api-docs.md)
- [Platform comparison](${origin}/documentation-platforms.md)
- [Arabic platform comparison](${origin}/ar/documentation-platforms.md)
- [Nibleaf vs Mintlify](${origin}/compare/nibleaf-vs-mintlify.md)
- [Nibleaf vs GitBook](${origin}/compare/nibleaf-vs-gitbook.md)
- [Nibleaf vs Docusaurus](${origin}/compare/nibleaf-vs-docusaurus.md)
- [Mintlify alternatives](${origin}/alternatives/mintlify.md)
- [GitBook alternatives](${origin}/alternatives/gitbook.md)
- [ReadMe alternatives](${origin}/alternatives/readme.md)
- [Wiki.js alternatives](${origin}/alternatives/wikijs.md)
- [Arabic Nibleaf vs Mintlify](${origin}/ar/compare/nibleaf-vs-mintlify.md)
- [Arabic Nibleaf vs GitBook](${origin}/ar/compare/nibleaf-vs-gitbook.md)
- [Arabic Nibleaf vs Docusaurus](${origin}/ar/compare/nibleaf-vs-docusaurus.md)
- [Arabic Mintlify alternatives](${origin}/ar/alternatives/mintlify.md)
- [Arabic GitBook alternatives](${origin}/ar/alternatives/gitbook.md)
- [Arabic ReadMe alternatives](${origin}/ar/alternatives/readme.md)
- [Arabic Wiki.js alternatives](${origin}/ar/alternatives/wikijs.md)
- [Nibleaf Cloud](${origin}/cloud.md)
- [Arabic Nibleaf Cloud](${origin}/ar/cloud.md)
- [About](${origin}/about.md)
- [Arabic about](${origin}/ar/about.md)
- [Contact](${origin}/contact.md)
- [Arabic contact](${origin}/ar/contact.md)
- [RTL documentation readiness grader](${origin}/tools/rtl-documentation-readiness.md)
- [Arabic RTL documentation readiness grader](${origin}/ar/tools/rtl-documentation-readiness.md)
- [Blog](${origin}/blog.md)
- [Arabic blog](${origin}/ar/blog.md)
- [Developer resources](${origin}/developers.md)
- [Public reader OpenAPI](${origin}/openapi.json)
- [Product documentation](https://docs.nibleaf.com)
- [Support MCP guide](https://docs.nibleaf.com/self-hosting/mcp)
- [Public source](https://github.com/lord007tn/nibleaf)
- [Security contact](${origin}/.well-known/security.txt)
- [Full product description and public Markdown inventory](${origin}/llms-full.txt)

Request public pages with Accept: text/markdown or use their Markdown aliases. Read the public reader OpenAPI contract before calling reader endpoints. Authenticated support writing and confirmed publishing use the separately scoped MCP; dashboard session endpoints are not a supported third-party write contract. Published sites have their own llms.txt, llms-full.txt and sitemap.xml. Follow the inventory instead of guessing a missing route.
`;
}

export function marketingLlmsFull(origin: string): string {
  return `# Nibleaf — full description

Last reviewed: 2026-12-29

${capabilities}

## Cloud and self-hosting

${operations}

## Product documentation

- [Authoring](https://docs.nibleaf.com/use-nibleaf/authoring)
- [Ask AI](https://docs.nibleaf.com/use-nibleaf/ai-assistant)
- [Support MCP](https://docs.nibleaf.com/use-nibleaf/ai-assistants)
- [AI provider setup](https://docs.nibleaf.com/use-nibleaf/smart-ai)
- [Search and AI configuration](https://docs.nibleaf.com/self-hosting/search-ai)
- [Analytics](https://docs.nibleaf.com/use-nibleaf/analytics)
- [ClickHouse setup](https://docs.nibleaf.com/self-hosting/clickhouse-analytics)
- [Themes](https://docs.nibleaf.com/use-nibleaf/themes)
- [Git authoring](https://docs.nibleaf.com/use-nibleaf/git-authoring)
- [Exports](https://docs.nibleaf.com/use-nibleaf/exports)
- [Backups and upgrades](https://docs.nibleaf.com/self-hosting/backups-upgrades)
- [Pricing](${origin}/pricing.md)
- [Public source](https://github.com/lord007tn/nibleaf)

## Public Markdown source inventory

Generated from the public marketing sitemap registry. The list describes source URLs; runtime access and publication still depend on the serving deployment.

${marketingMarkdownSourceUrls(origin)
  .map((url) => `- ${url}`)
  .join('\n')}
`;
}

export function marketingPricingMarkdown(origin: string): string {
  return `# Nibleaf pricing

Last reviewed: 2026-12-29

${operations}

## Capabilities and prerequisites

${capabilities}

## العربية

Nibleaf Cloud مجاني خلال المرحلة التجريبية، ولا يتطلب التسجيل بطاقة دفع. لا تتوفر خطة سحابية مدفوعة اليوم. تتوفر الاستضافة الذاتية بترخيص AGPL-3.0، ويتحمل المشغّل تكاليف البنية التحتية والخدمات الخارجية وصيانتها. مقارنة الخيارين بالعربية: ${origin}/ar/pricing

For the human-readable plan comparison, see ${origin}/pricing. Sign up at ${origin}/sign-up or review ${origin}/self-hosting before deploying your own instance.
`;
}
