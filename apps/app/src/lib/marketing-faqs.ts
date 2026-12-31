import { draftSource, readerSetup } from '@/components/marketing/copy/ai.en';
import type { PricingCopy } from '@/components/marketing/copy/types';

/** Marketing FAQ shared by the visible page and matching FAQPage JSON-LD. */
export const marketingFaqs: PricingCopy['faq']['items'] = [
  {
    q: 'Can I use Nibleaf Cloud now?',
    a: 'Yes. Nibleaf Cloud is free during the beta, with no card at sign-up. It provides managed docs hosting, sign-in, publishing, built-in search, and custom domains. No paid cloud plan is offered today.',
  },
  {
    q: 'Is Nibleaf open source?',
    a: 'Yes. The source repository is public under AGPL-3.0, and the self-hosted release has Docker Compose deployment configuration. Check release assets and deployment prerequisites before installing.',
  },
  {
    q: 'What happens after the beta?',
    a: 'No paid cloud plan is currently offered. Future prices, dates, and beta discounts are not specified here. Self-hosting remains available under AGPL-3.0; you cover infrastructure, external services, maintenance, and operator time.',
  },
  {
    q: 'Are there limits during the beta?',
    a: 'No page or seat plan cap is published for the beta. Fair-use safeguards, feature limits, and operator quotas still apply, including AI request/token budgets and import/export limits.',
  },
  {
    q: 'Can I use Nibleaf for a public knowledge base or an internal wiki?',
    a: 'Yes, with either option. A new site is public, so anyone can read your knowledge base. For an internal wiki, let only your team read the site.',
  },
  {
    q: 'What does a self-hosted server need?',
    a: 'The main requirements are a Linux amd64 server with Docker Engine and Docker Compose 2.23.1 or newer, one hostname for the dashboard and another for storage, a reverse proxy that handles TLS, and a way to sign in: Postmark or SMTP for emailed codes, or Google.',
    link: { label: 'See the full list in the installation guide', href: 'https://docs.nibleaf.com/getting-started/self-hosted' },
  },
  {
    q: 'How do I take my content with me if I leave?',
    a: 'Download every page in your published version as Markdown. Static HTML includes only pages readers can open when you export. You can also download your draft pages as Markdown. Exports leave out comments, analytics and team members.',
  },
  {
    q: 'Can I use my own object storage?',
    a: 'When you self-host, the instance operator can configure S3-compatible object storage. This is an instance-level integration; workspace-level bring-your-own storage on Nibleaf Cloud is not promised here.',
  },
  {
    q: 'How does search work?',
    a: `Built-in Orama full-text and fuzzy search works without an AI key. Section links, recent queries, cross-language results, retry states, optional hybrid retrieval (Qdrant plus an embedding connection), Ask AI reader chat with citations and follow-ups, and site AI connections to OpenAI or OpenRouter are available on Nibleaf Cloud and in self-hosted releases since v0.2.1. ${readerSetup} ${draftSource}`,
  },
];
