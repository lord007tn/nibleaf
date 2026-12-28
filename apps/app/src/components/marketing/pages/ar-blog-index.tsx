import { bilingualPageHead } from '@/components/marketing/bilingual-head';
import { BlogIndexPage } from '@/components/marketing/blog';
import { useMarketingData } from '@/components/marketing/page-data';

export const load = async () => {
  const [{ BLOG_ENTRIES }, seo] = await Promise.all([import('@/lib/blog'), import('@/lib/marketing-seo')]);
  const head = bilingualPageHead(seo, {
    lang: 'ar',
    enPath: '/blog',
    meta: {
      title: 'مدونة Nibleaf: التوثيق والمصدر المفتوح وملكية المحتوى',
      description: 'مقالات بالعربية من فريق Nibleaf: الاستضافة الذاتية للوثائق، وقابلية نقل Markdown، والتوثيق بالعربية وRTL، ومقارنة أدوات التوثيق.',
      breadcrumb: ['الرئيسية', 'المدونة'],
    },
  });
  return { entries: BLOG_ENTRIES.filter((entry) => entry.language === 'ar'), stars: await seo.getGithubStarsFn(), head };
};

export const Page = ArabicBlogRoute;

function ArabicBlogRoute() {
  const { entries, stars } = useMarketingData<typeof load>();
  return <BlogIndexPage entries={entries} language="ar" stars={stars} />;
}
