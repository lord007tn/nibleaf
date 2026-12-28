import { bilingualPageHead } from '@/components/marketing/bilingual-head';
import { BlogIndexPage } from '@/components/marketing/blog';
import { useMarketingData } from '@/components/marketing/page-data';

export const load = async () => {
  const [{ BLOG_ENTRIES: entries }, seo] = await Promise.all([import('@/lib/blog'), import('@/lib/marketing-seo')]);
  const head = bilingualPageHead(seo, {
    lang: 'en',
    enPath: '/blog',
    meta: {
      title: 'Nibleaf blog — docs, open source, and ownership',
      description:
        'Guides from building Nibleaf: self-hosting docs, Markdown portability, bilingual Arabic/RTL, and honest looks at the docs tooling landscape.',
      breadcrumb: ['Home', 'Blog'],
    },
  });
  return { entries, stars: await seo.getGithubStarsFn(), head };
};

export const Page = BlogRoute;

function BlogRoute() {
  const { entries, stars } = useMarketingData<typeof load>();
  return <BlogIndexPage entries={entries} stars={stars} />;
}
