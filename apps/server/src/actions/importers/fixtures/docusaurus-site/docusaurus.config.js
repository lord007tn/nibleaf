export default {
  title: 'Acme Relay',
  url: 'https://docs.example.com',
  baseUrl: '/',
  i18n: { defaultLocale: 'en', locales: ['en', 'fr'] },
  presets: [['classic', { docs: { routeBasePath: 'docs', sidebarPath: './sidebars.js' }, blog: {} }]],
  plugins: [
    [
      '@docusaurus/plugin-client-redirects',
      {
        redirects: [
          { from: '/docs/setup', to: '/docs/getting-started/installation' },
          { from: ['/docs/hooks', '/docs/callbacks'], to: '/docs/guides/webhooks' },
        ],
      },
    ],
  ],
};
