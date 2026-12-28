// The page lives outside the route file: anything a route file exports stays in
// the router's eager chunk, which every published docs page also loads.
import { DeveloperResourcesPage } from '@/components/marketing/developer-resources-page';
import { useMarketingData } from '@/components/marketing/page-data';
import type { MarketingSeo } from '@/lib/marketing-seo';

const pageHead = ({ breadcrumbLd, canonicalHref, pageMeta }: MarketingSeo) => ({
  meta: pageMeta({
    title: 'Nibleaf MCP server for documentation, OpenAPI and Markdown',
    description: 'Draft and edit docs with Nibleaf’s MCP server. Preview changes before publishing, or read published pages as Markdown.',
    path: '/developers',
  }),
  links: [{ rel: 'canonical', href: canonicalHref('/developers') }],
  scripts: [
    breadcrumbLd([
      { name: 'Home', path: '/' },
      { name: 'Developer resources', path: '/developers' },
    ]),
  ],
});

export const load = async () => {
  const seo = await import('@/lib/marketing-seo');
  return { stars: await seo.getGithubStarsFn(), head: pageHead(seo) };
};

export const Page = DeveloperRoute;

function DeveloperRoute() {
  const { stars } = useMarketingData<typeof load>();
  return <DeveloperResourcesPage stars={stars} />;
}
