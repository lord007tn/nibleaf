import { landingEn } from './landing.en';
import type { CloudCopy } from './types';

export const cloudEn: CloudCopy = {
  meta: {
    title: 'Nibleaf Cloud: hosted docs and knowledge bases',
    description:
      'Publish a public knowledge base, help center or team wiki without running a server. Free during the beta, with no credit card at sign-up.',
    breadcrumb: ['Home', 'Cloud'],
  },
  header: {
    eyebrow: 'Nibleaf Cloud',
    title: 'Hosted documentation sites, free during beta',
    body: 'Nibleaf managed for you: hosted dashboard, database and storage, upgrades handled for you, and multilingual authoring with first-class RTL.',
    primaryCta: { label: 'Create free account', href: '/sign-up' },
    secondaryCta: { label: 'View pricing', href: '/pricing' },
  },
  included: { eyebrow: 'Included', title: 'What you get on Nibleaf Cloud', items: landingEn.more.items },
  buyer: {
    title: 'Before you start on Cloud',
    items: [
      {
        title: 'What you can publish',
        body: 'Publish a public knowledge base, help center or product guide. For an internal wiki, let only your team read the site.',
        link: { label: 'Choose who can read your site', href: 'https://docs.nibleaf.com/secure-access/private-reader-access' },
      },
      {
        title: 'Your first publish',
        body: 'Sign up with an email address or Google account, name your site and write two pages. Select Publish, review the changes and select Publish now. The guide takes about 10 minutes.',
        link: { label: 'Follow the first-site guide', href: 'https://docs.nibleaf.com/getting-started/cloud' },
      },
      {
        title: 'Limits',
        body: 'There’s no live co-editing on the same page, and no SAML or SCIM. AI answers, imports and exports have usage limits. The beta has no uptime or support guarantee.',
        link: { label: 'Read the known limitations', href: 'https://docs.nibleaf.com/reference/known-limitations' },
      },
      {
        title: 'If you leave',
        body: 'Download every page in your published version as Markdown. PDF and HTML include only pages readers can open when you export. Exports leave out comments, analytics and team members.',
        link: { label: 'Export your docs', href: 'https://docs.nibleaf.com/use-nibleaf/exports' },
      },
    ],
  },
  selfHost: {
    title: landingEn.paths.title,
    body: 'Prefer your own servers? Install the AGPL-3.0 release with Docker Compose. New features reach it when a version that includes them ships.',
    cta: landingEn.paths.selfHost.cta,
  },
};
