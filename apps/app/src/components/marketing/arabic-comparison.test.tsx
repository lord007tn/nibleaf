// @vitest-environment jsdom
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BLOG_ENTRIES } from '@/lib/blog';
import { comparisons, nibleafPricing, roundups } from '@/lib/comparison-data';
import { comparisonsAr, nibleafPricingAr, roundupsAr } from '@/lib/comparison-data.ar';
import { marketingHtmlToMarkdown } from '@/lib/marketing-markdown';
import { marketingSitemapEntries } from '@/lib/marketing-sitemap';
import { ArabicAlternativesPage, ArabicComparePage } from './arabic-comparison-page';
import { BlogIndexPage } from './blog';
import { AlternativesPage, ComparePage } from './comparison-page';

const render = (page: React.ReactElement) => {
  const root = document.createElement('div');
  root.innerHTML = renderToStaticMarkup(page);
  return root;
};

const pages = [
  ...comparisonsAr.map((data, index) => {
    const english = comparisons[index];
    if (!english) throw new Error('missing English comparison');
    return [
      data.path,
      english.path,
      () => render(<ArabicComparePage data={data} nibleafPricing={nibleafPricingAr} />),
      () => render(<ComparePage data={english} nibleafPricing={nibleafPricing} />),
    ] as const;
  }),
  ...roundupsAr.map((data, index) => {
    const english = roundups[index];
    if (!english) throw new Error('missing English roundup');
    return [
      data.path,
      english.path,
      () => render(<ArabicAlternativesPage data={data} nibleafPricing={nibleafPricingAr} />),
      () => render(<AlternativesPage data={english} nibleafPricing={nibleafPricing} />),
    ] as const;
  }),
];

const sitePaths = new Set([...marketingSitemapEntries().map((entry) => entry.path), '/sign-up']);

describe('Arabic comparison pages', () => {
  it.each(pages)('renders %s right to left, with the disclosure and a switch to %s', (_path, englishPath, arabic) => {
    const root = arabic();
    expect(root.firstElementChild?.getAttribute('lang')).toBe('ar');
    expect(root.firstElementChild?.getAttribute('dir')).toBe('rtl');
    expect(root.querySelectorAll('h1')).toHaveLength(1);
    const main = root.querySelector('main');
    expect(main?.textContent).toContain('الإفصاح: نحن نبني Nibleaf');
    expect(main?.textContent).toContain('27 ديسمبر 2026');
    const switches = [...root.querySelectorAll('header a[hreflang="en"]')].map((link) => link.getAttribute('href'));
    expect(new Set(switches)).toEqual(new Set([englishPath]));
  });

  it.each(pages)('gives %s every section, row and vendor link of %s', (_path, _englishPath, arabic, english) => {
    const shape = (root: HTMLElement) => ({
      headings: [...root.querySelectorAll('main h1, main h2, main h3')].map((heading) => heading.tagName),
      rows: [...root.querySelectorAll('main table')].map((table) => table.querySelectorAll('tr').length),
      faqs: root.querySelectorAll('main #faq details').length,
      vendorLinks: [...root.querySelectorAll('main a[href^="https://"]')]
        .map((link) => link.getAttribute('href')?.replace('https://docs.nibleaf.com/ar/', 'https://docs.nibleaf.com/'))
        .sort(),
    });
    expect(shape(arabic())).toEqual(shape(english()));
  });

  it.each(pages)('keeps proof links in HTML and Markdown for %s and %s', (path, englishPath, arabic, english) => {
    for (const [route, renderPage, prefix] of [[path, arabic, 'ar/'], [englishPath, english, '']] as const) {
      const root = renderPage();
      const markdown = marketingHtmlToMarkdown(root.outerHTML, 'https://nibleaf.com' + route);
      for (const [slug, source] of [
        ['use-nibleaf/migration', 'product/migration.mdx'],
        ['use-nibleaf/arabic-rtl', 'product/arabic-rtl.mdx'],
        ['use-nibleaf/git-authoring', 'git-authoring.md'],
        ['getting-started/cloud', 'getting-started/cloud.mdx'],
        ['getting-started/self-hosted', 'getting-started/self-hosted.mdx'],
        ['self-hosting/search-ai', 'self-hosting/search-ai.mdx'],
        ['self-hosting/mcp', 'self-hosting/mcp.mdx'],
      ] as const) {
        const url = 'https://docs.nibleaf.com/' + prefix + slug;
        expect(existsSync(join(process.cwd(), '../../docs', prefix, source)), url).toBe(true);
        expect(root.querySelector('main a[href="' + url + '"]'), route).not.toBeNull();
        expect(markdown).toContain('](' + url + ')');
      }
    }
  });

  it.each(pages)('links from %s only to existing pages, in Arabic where the site has one', (_path, _englishPath, arabic) => {
    for (const link of arabic().querySelectorAll('main a[href^="/"]')) {
      const path = link.getAttribute('href') ?? '';
      expect(sitePaths.has(path), path).toBe(true);
      if (!path.startsWith('/ar/')) expect(sitePaths.has(`/ar${path}`), path).toBe(false);
      const article = BLOG_ENTRIES.find((entry) => path === `/blog/${entry.slug}`);
      if (article && article.language !== 'ar') expect([link.getAttribute('hreflang'), article.translationOf]).toEqual(['en', undefined]);
    }
  });

  it.each(pages)('isolates the prices, product and plan names in the sentences of %s', (_path, _englishPath, arabic) => {
    for (const paragraph of arabic().querySelectorAll('main p, main li > span, main td')) {
      const text = paragraph.textContent ?? '';
      if (!/[\u0600-\u06ff]/u.test(text)) continue;
      const bare = paragraph.cloneNode(true) as Element;
      for (const isolated of bare.querySelectorAll('bdi')) isolated.remove();
      expect(bare.textContent, text).not.toMatch(/[A-Za-z$]/);
    }
  });
});

describe('blog index languages', () => {
  const arabicEntries = BLOG_ENTRIES.filter((entry) => entry.language === 'ar');

  it('lists the Arabic articles at their own addresses in the Arabic shell', () => {
    const root = render(<BlogIndexPage entries={arabicEntries} language="ar" />);
    expect(root.firstElementChild?.getAttribute('dir')).toBe('rtl');
    expect(root.querySelector('h1')?.textContent).toBe('توثيق المنتجات والبحث وملكية المحتوى');
    expect([...root.querySelectorAll('main article a')].map((link) => link.getAttribute('href'))).toEqual(
      arabicEntries.map((entry) => `/blog/${entry.slug}`),
    );
    expect(root.querySelector('header a[hreflang="en"]')?.getAttribute('href')).toBe('/blog');
    expect(root.querySelector('main')?.textContent).toContain('مدة القراءة: 12 دقيقة');
    expect(root.querySelector('main a[href="/ar/self-hosting"]')).not.toBeNull();
  });
});
