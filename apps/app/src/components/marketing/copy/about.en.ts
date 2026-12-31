import { 'marketing.release.stack' as releaseStack } from '@nibleaf/i18n/messages';
import { ENTITY_SENTENCE } from '@/lib/marketing-seo';
import type { AboutCopy } from './types';

export const aboutEn: AboutCopy = {
  meta: {
    title: 'About Nibleaf: documentation ownership and Arabic support',
    description:
      'Why Nibleaf exists: a Markdown-based, Arabic-ready documentation platform for teams that want portable content and a clear publishing workflow.',
    breadcrumb: ['Home', 'About'],
  },
  header: { eyebrow: 'About', title: 'Documentation you own, in every language', body: ENTITY_SENTENCE },
  mission: {
    title: 'Why Nibleaf exists',
    paragraphs: [
      "Great docs tooling had become something you rent. Your content, search index, analytics, and readers all lived on someone else's servers, behind a per-seat bill. Nibleaf focuses on portable Markdown content, a browser editor, and a publishing workflow that teams can inspect.",
      'It was built Arabic-first — full right-to-left support and bilingual authoring are core, not an afterthought — so teams working across English and Arabic get a first-class experience in both.',
    ],
  },
  values: {
    title: 'What we stand for',
    items: {
      source: { title: 'Licensed source', body: 'The public codebase and container release use AGPL-3.0.' },
      content: { title: 'Portable content', body: 'Pages are stored as Markdown in the database and can be exported as Markdown.' },
      languages: { title: 'Bilingual by design', body: 'English and Arabic with full RTL — first-class, not bolted on.' },
      cloud: {
        title: 'Cloud available',
        body: 'Use the free cloud beta now, or run the public AGPL-3.0 release on your own infrastructure.',
      },
    },
  },
  stack: {
    title: 'Built on a stack you can trust',
    paragraphs: [
      releaseStack({}, { locale: 'en' }),
      'We document those boundaries plainly. Product pages should distinguish shipped behavior from planned work, comparisons should point to current primary sources, and technical articles should describe what the code and tests support today. When a claim changes, we correct the page and update its review date.',
    ],
  },
  finalCta: {
    title: 'Start writing today',
    body: 'Start free on Nibleaf Cloud, or use the public self-hosted release on your own infrastructure.',
    primary: { label: 'Create free account', href: '/sign-up' },
    secondary: { label: 'Self-hosting guide', href: '/self-hosting' },
  },
};
