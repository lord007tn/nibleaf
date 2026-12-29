import { landingEn } from './landing.en';
import type { CloudCopy } from './types';

export const cloudEn: CloudCopy = {
  meta: {
    title: 'Nibleaf Cloud — hosted documentation sites',
    description:
      'Managed Nibleaf hosting: dashboard, database, storage and upgrades handled for you. Free during the beta, with no credit card at sign-up.',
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
  selfHost: {
    title: landingEn.paths.title,
    body: 'Prefer your own servers? Install the AGPL-3.0 release with Docker Compose. New features reach it when a version that includes them ships.',
    cta: landingEn.paths.selfHost.cta,
  },
};
