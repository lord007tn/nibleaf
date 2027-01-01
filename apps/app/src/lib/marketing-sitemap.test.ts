import { describe, expect, it } from 'vitest';
import { BLOG_ENTRIES } from './blog';
import { MARKETING_SITEMAP, marketingMarkdownSourceUrls, marketingSitemap, marketingSitemapEntries } from './marketing-sitemap';

describe('marketing sitemap', () => {
  it('uses each route material-change date', () => {
    const lastmodByPath = Object.fromEntries(MARKETING_SITEMAP.map((entry) => [entry.path, entry.lastmod]));

    expect(lastmodByPath).toEqual({
      '/': '2027-01-01',
      '/ar': '2027-01-01',
      '/documentation-platforms': '2027-01-01',
      '/ar/documentation-platforms': '2027-01-01',
      '/ar/guides': '2026-12-29',
      '/cloud': '2026-12-31',
      '/ar/cloud': '2026-12-31',
      '/pricing': '2027-01-01',
      '/ar/pricing': '2027-01-01',
      '/self-hosting': '2027-01-01',
      '/ar/self-hosting': '2027-01-01',
      '/about': '2026-11-07',
      '/ar/about': '2026-12-29',
      '/contact': '2026-08-15',
      '/ar/contact': '2026-12-29',
      '/developers': '2026-12-29',
      '/use-cases/support-teams': '2026-12-31',
      '/use-cases/product-docs': '2026-12-27',
      '/use-cases/api-docs': '2026-12-31',
      '/ar/use-cases/support-teams': '2026-12-31',
      '/ar/use-cases/product-docs': '2026-12-27',
      '/ar/use-cases/api-docs': '2026-12-31',
      '/guides': '2026-12-29',
      '/ar/tools/rtl-documentation-readiness': '2026-12-29',
      '/tools/rtl-documentation-readiness': '2026-12-27',
      '/compare/nibleaf-vs-mintlify': '2027-01-01',
      '/compare/nibleaf-vs-gitbook': '2027-01-01',
      '/compare/nibleaf-vs-docusaurus': '2027-01-01',
      '/alternatives/mintlify': '2027-01-01',
      '/alternatives/gitbook': '2027-01-01',
      '/alternatives/readme': '2027-01-01',
      '/alternatives/wikijs': '2027-01-01',
      '/ar/compare/nibleaf-vs-mintlify': '2027-01-01',
      '/ar/compare/nibleaf-vs-gitbook': '2027-01-01',
      '/ar/compare/nibleaf-vs-docusaurus': '2027-01-01',
      '/ar/alternatives/mintlify': '2027-01-01',
      '/ar/alternatives/gitbook': '2027-01-01',
      '/ar/alternatives/readme': '2027-01-01',
      '/ar/alternatives/wikijs': '2027-01-01',
      '/terms': '2026-08-15',
      '/privacy': '2026-09-09',
    });
  });

  it('dates the Arabic blog index by its Arabic articles, and never before the day it was added', () => {
    const lastmod = marketingSitemapEntries().find((entry) => entry.path === '/ar/blog')?.lastmod;
    const newestArabicArticle = BLOG_ENTRIES.filter((entry) => entry.language === 'ar')
      .map((entry) => entry.dateModified)
      .sort()
      .at(-1);
    expect(newestArabicArticle).toBeDefined();
    expect(lastmod).toBe([newestArabicArticle, '2026-12-28'].sort().at(-1));
  });

  it('renders one canonical XML entry per route with its recorded lastmod', () => {
    const entries = marketingSitemapEntries();
    const xml = marketingSitemap('https://nibleaf.com');

    expect(xml.match(/<url>/g)).toHaveLength(entries.length);
    expect(xml).toContain('<loc>https://nibleaf.com/pricing</loc>\n    <lastmod>2027-01-01</lastmod>');
    expect(xml).toContain('<loc>https://nibleaf.com/cloud</loc>\n    <lastmod>2026-12-31</lastmod>');
    expect(xml).not.toContain('<priority>');
    expect(xml).not.toContain('<changefreq>');
  });

  it('excludes route templates and intentionally blocked app and signup surfaces', () => {
    const paths = marketingSitemapEntries().map((entry) => entry.path);

    expect(paths).not.toContain('/sites/$projectId');
    expect(paths.some((path) => path === '/app' || path.startsWith('/app/'))).toBe(false);
    expect(paths).not.toContain('/sign-up');
  });

  it('maps every sitemap document to one stable Markdown source URL', () => {
    const entries = marketingSitemapEntries();
    const sources = marketingMarkdownSourceUrls('https://nibleaf.com');

    expect(sources).toHaveLength(entries.length);
    expect(new Set(sources).size).toBe(entries.length);
    expect(sources).toContain('https://nibleaf.com/_index.md');
    expect(sources).toContain('https://nibleaf.com/ar/guides.md');
    expect(sources).toContain('https://nibleaf.com/ar/compare/nibleaf-vs-gitbook.md');
    expect(sources).toContain('https://nibleaf.com/ar/blog.md');
    expect(sources).toContain('https://nibleaf.com/pricing.md');
    expect(sources.every((source) => source.endsWith('.md'))).toBe(true);
  });
});
