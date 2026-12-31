import type { ContactCopy } from './types';

export const contactEn: ContactCopy = {
  meta: {
    title: 'Contact Nibleaf: support, privacy, security, and corrections',
    description:
      'Contact Nibleaf for product support, privacy requests, security disclosures, abuse reports, or corrections to our documentation articles.',
    breadcrumb: ['Home', 'Contact'],
  },
  structuredDataName: 'Contact Nibleaf',
  header: {
    eyebrow: 'Contact',
    title: 'Reach the right Nibleaf inbox',
    body: 'Choose the address that matches your request. Clear routing helps us keep product questions separate from privacy, security, and abuse reports.',
  },
  options: {
    title: 'Contact options',
    items: {
      support: {
        title: 'Product support',
        body: 'Questions about Nibleaf Cloud, publishing, workspaces, imports, billing during beta, or self-hosted deployment.',
        linkLabel: 'Email product support',
      },
      privacy: {
        title: 'Privacy requests',
        body: 'Questions about personal data, retention, subprocessors, account access, or a deletion request.',
        linkLabel: 'Email the privacy team',
      },
      security: {
        title: 'Security reports',
        body: 'Potential vulnerabilities, exposed credentials, authentication problems, or other security-sensitive reports.',
        linkLabel: 'Email the security team',
      },
      abuse: {
        title: 'Abuse reports',
        body: 'Phishing, unlawful content, impersonation, malware, or another misuse of a site published through Nibleaf.',
        linkLabel: 'Email the abuse team',
      },
    },
  },
  context: {
    title: 'Include enough context',
    paragraphs: [
      'For a product problem, include the affected public URL or workspace name, the action you attempted, what you expected, what happened, and the browser or device you used. A short sequence of reproducible steps is more useful than a screenshot alone.',
      'Do not email passwords, session cookies, API keys, recovery codes, or full database exports. If a report involves sensitive account or security information, use the privacy or security address above and share only what is necessary to investigate it.',
    ],
  },
  corrections: {
    title: 'Corrections and editorial questions',
    paragraphs: [
      'We welcome corrections to product claims, comparisons, technical guidance, and translations. Send the article URL, quote the sentence that needs attention, and link to a primary source when one is available. We review factual corrections separately from sales or partnership requests.',
      'Messages can be written in English or Arabic. If a correction changes a published claim, we update the article and its modification date so readers can see that the page was reviewed again.',
    ],
    linkLabel: 'Send an article correction',
    emailSubject: 'Article correction',
  },
  selfHosting: {
    title: 'Checking self-hosting availability?',
    body: 'The codebase is AGPL-licensed with a public source repository and container release. Review the deployment guide before planning an installation, migration, backup policy, or DNS change.',
    cta: { label: 'View self-hosting guide', href: '/self-hosting' },
  },
};
