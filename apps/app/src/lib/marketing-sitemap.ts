import { markdownAlternateUrl } from '@nibleaf/shared/markdown-discovery';
import { BLOG_ENTRIES, type BlogEntry } from '@/lib/blog';

export interface MarketingSitemapEntry {
  path: string;
  lastmod: string;
}

/** Static marketing routes for the generated sitemap, each with its own lastmod
 * (rolled forward only when that page materially changes). Blog URLs are
 * appended from the article frontmatter registry. */
export const MARKETING_SITEMAP: MarketingSitemapEntry[] = [
  { path: '/', lastmod: '2027-01-01' },
  { path: '/ar', lastmod: '2027-01-01' },
  { path: '/documentation-platforms', lastmod: '2027-01-01' },
  { path: '/ar/documentation-platforms', lastmod: '2027-01-01' },
  { path: '/guides', lastmod: '2026-12-29' },
  { path: '/ar/guides', lastmod: '2026-12-29' },
  { path: '/cloud', lastmod: '2026-12-31' },
  { path: '/ar/cloud', lastmod: '2026-12-31' },
  { path: '/pricing', lastmod: '2027-01-01' },
  { path: '/ar/pricing', lastmod: '2027-01-01' },
  { path: '/self-hosting', lastmod: '2027-01-01' },
  { path: '/ar/self-hosting', lastmod: '2027-01-01' },
  { path: '/about', lastmod: '2026-11-07' },
  { path: '/ar/about', lastmod: '2026-12-29' },
  { path: '/contact', lastmod: '2026-08-15' },
  { path: '/ar/contact', lastmod: '2026-12-29' },
  { path: '/developers', lastmod: '2026-12-29' },
  { path: '/use-cases/support-teams', lastmod: '2026-12-31' },
  { path: '/use-cases/product-docs', lastmod: '2026-12-27' },
  { path: '/use-cases/api-docs', lastmod: '2026-12-31' },
  { path: '/ar/use-cases/support-teams', lastmod: '2026-12-31' },
  { path: '/ar/use-cases/product-docs', lastmod: '2026-12-27' },
  { path: '/ar/use-cases/api-docs', lastmod: '2026-12-31' },
  { path: '/tools/rtl-documentation-readiness', lastmod: '2026-12-27' },
  { path: '/ar/tools/rtl-documentation-readiness', lastmod: '2026-12-29' },
  { path: '/compare/nibleaf-vs-mintlify', lastmod: '2027-01-01' },
  { path: '/compare/nibleaf-vs-gitbook', lastmod: '2027-01-01' },
  { path: '/compare/nibleaf-vs-docusaurus', lastmod: '2027-01-01' },
  { path: '/alternatives/mintlify', lastmod: '2027-01-01' },
  { path: '/alternatives/gitbook', lastmod: '2027-01-01' },
  { path: '/alternatives/readme', lastmod: '2027-01-01' },
  { path: '/alternatives/wikijs', lastmod: '2027-01-01' },
  { path: '/ar/compare/nibleaf-vs-mintlify', lastmod: '2027-01-01' },
  { path: '/ar/compare/nibleaf-vs-gitbook', lastmod: '2027-01-01' },
  { path: '/ar/compare/nibleaf-vs-docusaurus', lastmod: '2027-01-01' },
  { path: '/ar/alternatives/mintlify', lastmod: '2027-01-01' },
  { path: '/ar/alternatives/gitbook', lastmod: '2027-01-01' },
  { path: '/ar/alternatives/readme', lastmod: '2027-01-01' },
  { path: '/ar/alternatives/wikijs', lastmod: '2027-01-01' },
  { path: '/terms', lastmod: '2026-08-15' },
  { path: '/privacy', lastmod: '2026-09-09' },
];

/** A blog index changes when one of the articles it lists does, or on `since`, when the index itself last did. */
const blogIndexLastmod = (entries: BlogEntry[], since: string) =>
  entries.reduce((max, entry) => (entry.dateModified > max ? entry.dateModified : max), since);

/** All marketing sitemap entries: static routes + both blog indexes + one URL per article. */
export function marketingSitemapEntries(): MarketingSitemapEntry[] {
  return [
    ...MARKETING_SITEMAP,
    { path: '/blog', lastmod: blogIndexLastmod(BLOG_ENTRIES, '2026-07-13') },
    {
      path: '/ar/blog',
      lastmod: blogIndexLastmod(
        BLOG_ENTRIES.filter((entry) => entry.language === 'ar'),
        '2026-12-28',
      ),
    },
    ...BLOG_ENTRIES.map((entry) => ({ path: `/blog/${entry.slug}`, lastmod: entry.dateModified })),
  ];
}

export function marketingSitemap(origin: string): string {
  const urls = marketingSitemapEntries()
    .map((entry) => `  <url>\n    <loc>${origin}${entry.path}</loc>\n    <lastmod>${entry.lastmod}</lastmod>\n  </url>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

/** Sitemap-wide Markdown aliases used by llms-full.txt and parity checks. */
export function marketingMarkdownSourceUrls(origin: string): string[] {
  return marketingSitemapEntries().map((entry) => markdownAlternateUrl(`${origin}${entry.path}`));
}
