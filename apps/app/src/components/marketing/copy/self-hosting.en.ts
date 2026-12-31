import type { SelfHostingCopy } from './types';

export const selfHostingEn: SelfHostingCopy = {
  meta: {
    title: 'Self-hosted knowledge base and documentation | Nibleaf',
    description:
      'Run a public knowledge base, help center or team wiki on your own server with Docker Compose. See the requirements, limits and export options.',
    breadcrumb: ['Home', 'Self-hosting'],
  },
  header: {
    eyebrow: 'Self-hosting status',
    title: 'Run Nibleaf on your own infrastructure',
    body: 'The AGPL-3.0 source repository and pinned GHCR release are publicly accessible. The guided installer is fetched from a versioned release, verified before execution, then verifies the production Compose file before it writes configuration or starts any service.',
    checksTitle: 'Distribution checks completed',
    checks: [
      'The repository can be cloned without GitHub credentials.',
      'The pinned container release can be fetched anonymously from GHCR.',
      'The installer and production Compose file are pinned to one release and protected by committed SHA-256 digests.',
      'The production Compose file keeps PostgreSQL, cache, workers, and storage on the internal network.',
    ],
    guide: { label: 'Follow the deployment guide', href: '/blog/self-host-documentation-site-docker-compose' },
  },
  requirements: {
    title: 'Main server requirements',
    items: [
      {
        title: 'Server',
        body: 'Linux on amd64 (x86_64), with Docker Engine and Docker Compose 2.23.1 or newer. The published image does not support ARM.',
      },
      { title: 'Addresses', body: 'One hostname for the dashboard, another for file storage, and a reverse proxy that handles TLS.' },
      { title: 'Sign-in', body: 'Postmark or an SMTP server to email sign-in codes. Google sign-in works instead if you set it up.' },
      { title: 'Backups', body: 'Space for database and file backups, and somewhere outside the server to keep them.' },
      {
        title: 'Optional services',
        body: 'Qdrant for Ask AI, and ClickHouse for search and reader insights. Publishing and built-in search work without them.',
      },
    ],
    link: { label: 'See the full list in the installation guide', href: 'https://docs.nibleaf.com/getting-started/self-hosted' },
  },
  architecture: {
    title: 'What the deployment contains',
    body: 'The Compose design runs several cooperating services. Understanding those boundaries matters before choosing a host, estimating memory, or writing a recovery plan.',
    items: [
      {
        title: 'Application and workers',
        body: 'The web application serves the editor, marketing pages, API, and published sites. Background workers handle asynchronous jobs.',
      },
      {
        title: 'PostgreSQL and Redis',
        body: 'PostgreSQL stores application data. Redis supports queues and coordination. Both need durable storage and an explicit recovery procedure.',
      },
      {
        title: 'Object storage',
        body: 'An S3-compatible service stores uploaded assets. Backups must cover the database and object storage from the same recovery point.',
      },
      {
        title: 'Ingress and DNS',
        body: 'TLS, the main application hostname, project subdomains, and custom domains depend on correctly configured ingress and DNS records.',
      },
    ],
  },
  buyer: {
    title: 'Before you choose self-hosting',
    items: [
      {
        title: 'What you can run',
        body: 'A public knowledge base, a help center, or a wiki only your team can read.',
        link: { label: 'Choose who can read your site', href: 'https://docs.nibleaf.com/secure-access/private-reader-access' },
      },
      {
        title: 'Your first publish',
        body: 'After the installer finishes, sign in, create a site and write two pages. Select Publish, review the changes and select Publish now. For a public site, open it signed out and search for a phrase from the second page.',
        link: { label: 'Publish your changes', href: 'https://docs.nibleaf.com/use-nibleaf/publishing' },
      },
      {
        title: 'Limits',
        body: 'There’s no live co-editing on the same page, and no SAML or SCIM. You run the server, so monitoring, upgrades and recovery are yours.',
        link: { label: 'Read the known limitations', href: 'https://docs.nibleaf.com/reference/known-limitations' },
      },
      {
        title: 'If you leave',
        body: 'Download every page in your published version as Markdown. Static HTML includes only pages readers can open when you export. Exports leave out comments, analytics and team members.',
        link: { label: 'Export your docs', href: 'https://docs.nibleaf.com/use-nibleaf/exports' },
      },
    ],
  },
  verify: {
    title: 'What to verify before serving readers',
    paragraphs: [
      'A successful container start is only the first check. Publish a disposable test project, confirm its canonical URL and sitemap, upload and retrieve an asset, exercise a background job, and restore both data stores into a clean environment. Test a missing page too: it must return an actual HTTP 404 rather than a 200 response with a not-found message.',
      'Keep the application image pinned to a release or digest, record every required environment variable, and monitor the health endpoint during upgrades. A successful installer run does not replace operational work: configure TLS, schedule database and object-storage backups, test restoration in an isolated environment, and document rollback before moving production content.',
    ],
  },
};
