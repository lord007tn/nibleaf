// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { Markdown } from '@/components/markdown';
import { BLOG_ENTRIES } from '@/lib/blog';
import { comparisons, type FeatureCell, nibleafPricing, roundups } from '@/lib/comparison-data';
import { comparisonsAr, nibleafPricingAr, roundupsAr } from '@/lib/comparison-data.ar';
import { publishedDocs } from '@/lib/marketing-docs.test-utils';
import { marketingHtmlToMarkdown } from '@/lib/marketing-markdown';
import { marketingSitemapEntries } from '@/lib/marketing-sitemap';
import { ArabicAlternativesPage, ArabicComparePage } from './arabic-comparison-page';
import { ArabicDocumentationPlatformsPage } from './arabic-seo';
import { BlogIndexPage } from './blog';
import { AlternativesPage, ComparePage } from './comparison-page';
import { comparisonPageAr } from './copy/comparison-page.ar';
import { comparisonPageEn } from './copy/comparison-page.en';
import { DocumentationPlatformsPage } from './documentation-platforms';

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
  it.each(pages)('allows long prices to wrap on %s and %s', (_path, _englishPath, arabic, english) => {
    for (const root of [english(), arabic()]) {
      const prices = root.querySelectorAll('#pricing tbody td:nth-child(2)');
      expect(prices.length).toBeGreaterThan(0);
      for (const price of prices) expect(price.className).not.toContain('whitespace-nowrap');
    }
  });

  it('separates answers from notes in every English and Arabic feature row in Markdown', () => {
    for (const data of [...comparisons, ...comparisonsAr]) {
      const arabic = data.path.startsWith('/ar/');
      const page = arabic ? (
        <ArabicComparePage data={data} nibleafPricing={nibleafPricingAr} />
      ) : (
        <ComparePage data={data} nibleafPricing={nibleafPricing} />
      );
      const markdown = marketingHtmlToMarkdown(renderToStaticMarkup(page), new URL(data.path, 'https://nibleaf.com').href);
      const labels = (arabic ? comparisonPageAr : comparisonPageEn).features.values;
      const answer = ({ value, note }: FeatureCell) => (note ? `${labels[value]}: ${note}` : labels[value]);
      for (const { feature, nibleaf, competitor } of data.features) {
        expect(markdown).toContain(`| ${feature} | ${answer(nibleaf)} | ${answer(competitor)} |`);
      }
    }
  });

  it.each(pages)('renders %s right to left, with the disclosure and a switch to %s', (_path, englishPath, arabic) => {
    const root = arabic();
    expect(root.firstElementChild?.getAttribute('lang')).toBe('ar');
    expect(root.firstElementChild?.getAttribute('dir')).toBe('rtl');
    expect(root.querySelectorAll('h1')).toHaveLength(1);
    const main = root.querySelector('main');
    expect(main?.textContent).toContain(englishPath.startsWith('/alternatives/') ? 'منتجنا' : 'الإفصاح: نحن نبني Nibleaf');
    expect(main?.textContent).toContain('29 ديسمبر 2026');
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
    for (const [route, renderPage, prefix] of [
      [path, arabic, 'ar/'],
      [englishPath, english, ''],
    ] as const) {
      const root = renderPage();
      const markdown = marketingHtmlToMarkdown(root.outerHTML, `https://nibleaf.com${route}`);
      const links = [...root.querySelectorAll('main a[href^="https://docs.nibleaf.com/"]')].map((link) => link.getAttribute('href') ?? '');
      for (const slug of [
        'use-nibleaf/migration',
        'use-nibleaf/arabic-rtl',
        'use-nibleaf/git-authoring',
        'getting-started/cloud',
        'getting-started/self-hosted',
        'self-hosting/search-ai',
        'self-hosting/mcp',
      ]) {
        expect(links, route).toContain(`https://docs.nibleaf.com/${prefix}${slug}`);
      }
      const guides: string[] = [];
      if (route.includes('/alternatives/') || route.endsWith('-docusaurus')) guides.push('docusaurus');
      if (route.endsWith('gitbook')) guides.push('gitbook');
      if (route.endsWith('readme')) guides.push('readme');
      for (const product of guides) {
        const guide = `https://docs.nibleaf.com/${prefix}use-nibleaf/migrate-from-${product}`;
        expect(
          links.filter((url) => url === guide),
          route,
        ).toHaveLength(1);
      }
      for (const source of root.querySelectorAll('#alternatives td a')) {
        expect(markdown).toContain(`](${source.getAttribute('href')})`);
      }
      for (const url of links) {
        expect(publishedDocs.has(url), url).toBe(true);
        expect(markdown).toContain(`](${url})`);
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
      for (const isolated of bare.querySelectorAll('bdi, code[dir="ltr"]')) isolated.remove();
      expect(bare.textContent, text).not.toMatch(/[A-Za-z$]/);
    }
  });
});

const ARABIC = /[\u0600-\u06ff]/u;

describe('product pictures', () => {
  it.each(pages)('shows one capture on %s and on %s, described in the language of the page', (arabicPath, englishPath, arabic, english) => {
    for (const [lang, root] of [
      ['ar', arabic()],
      ['en', english()],
    ] as const) {
      const figures = root.querySelectorAll('main figure');
      expect(figures).toHaveLength(1);
      const images = [...root.querySelectorAll('main figure img')];
      expect(images.length).toBeGreaterThan(0);
      for (const image of images) {
        const alt = image.getAttribute('alt') ?? '';
        expect(alt.length).toBeGreaterThan(20);
        expect(ARABIC.test(alt), alt).toBe(lang === 'ar');
        // The file names carry the language of the capture.
        expect(image.getAttribute('src')).toContain(`-${lang}-`);
        expect(Number(image.getAttribute('width'))).toBeGreaterThan(0);
        expect(Number(image.getAttribute('height'))).toBeGreaterThan(0);
        expect(image.getAttribute('loading')).toBe('lazy');
      }
      const path = lang === 'ar' ? arabicPath : englishPath;
      const pictures = marketingHtmlToMarkdown(root.outerHTML, `https://nibleaf.com${path}`).match(/!\[[^\]]*\]\([^)]*\)/gu);
      expect(pictures).toHaveLength(1);
      expect(pictures?.[0]).not.toContain('-dark-');
      const caption = figures[0]?.querySelector('figcaption')?.textContent ?? '';
      expect(caption).not.toBe('');
      expect(ARABIC.test(caption), caption).toBe(lang === 'ar');
    }
  });
});

describe('Arabic text with code', () => {
  beforeAll(async () => {
    await import('@/components/markdown-rich');
  }, 30_000);

  const withExample = [
    ...pages.flatMap(([path, englishPath, arabic, english]) => [[path, arabic] as const, [englishPath, english] as const]),
    ['/ar/documentation-platforms', () => render(<ArabicDocumentationPlatformsPage />)] as const,
    ['/documentation-platforms', () => render(<DocumentationPlatformsPage />)] as const,
  ];

  /** The direction and text of every paragraph and code element, in order. */
  const directions = (root: Element | null) =>
    [...(root?.querySelectorAll('p, pre, code') ?? [])].map((node) => [
      node.tagName,
      node.getAttribute('dir'),
      (node.textContent ?? '').replaceAll(/\s+/gu, ' ').trim(),
    ]);

  // The passage is in the Arabic installation guide, so the example shows real documentation.
  const guide = readFileSync(join(import.meta.dirname, '../../../../../docs/ar/getting-started/self-hosted.mdx'), 'utf8').replaceAll('\r\n', '\n');
  const passage = /```bash\nuname -m\n[\s\S]*?```\n\n[^\n]+(?:\n[^\n]+)*/u.exec(guide)?.[0] ?? '';

  it.each(withExample)('is laid out on %s as the reader lays out the same Markdown', (_path, page) => {
    const example = page().querySelector('main [data-example="arabic-code"]');
    expect(example?.getAttribute('lang')).toBe('ar');
    expect(example?.getAttribute('dir')).toBe('rtl');
    expect(example?.querySelector('pre')?.getAttribute('dir')).toBe('ltr');
    expect(example?.querySelectorAll('p code[dir="ltr"]').length).toBeGreaterThan(0);
    const reader = render(<Markdown content={passage} site={{ projectId: 'docs', lang: 'ar' }} />);
    expect(directions(example ?? null)).toEqual(directions(reader));
  });
});

describe('alternatives and migration', () => {
  const migrating = pages.filter(([path]) => path.includes('/alternatives/'));
  const rows = (root: HTMLElement) =>
    [...root.querySelectorAll('main #migration [data-outcome]')].map((list) => ({
      outcome: list.getAttribute('data-outcome'),
      items: [...list.querySelectorAll('li')].map((row) => row.getAttribute('data-item')),
    }));

  it('marks an unknown fact without treating it as a missing feature', () => {
    const data = structuredClone(roundups[0]);
    const first = data?.alternatives[0];
    if (!data || !first) throw new Error('Missing test roundup');
    first.facts.editor = null;
    const root = render(<AlternativesPage data={data} nibleafPricing={nibleafPricing} />);
    expect(root.querySelector('#alternatives tbody td')?.textContent).toBe('Not verified');
  });

  it.each(migrating)('answers the query before the table on %s and %s', (path, _englishPath, arabic, english) => {
    const data = roundups.find((entry) => path.endsWith(`/${entry.slug}`));
    if (!data) throw new Error(path);
    for (const [root, lang] of [
      [arabic(), 'ar'],
      [english(), 'en'],
    ] as const) {
      const opening = root.querySelector('main h1 + p')?.textContent ?? '';
      expect(opening).toContain(lang === 'ar' ? `بدائل ${data.competitorName}` : data.heading);
      const wiki = data.slug === 'wikijs';
      expect(opening.split('. ')[0]).toContain(lang === 'ar' ? 'مفتوح المصدر' : 'open source');
      expect(opening).toContain(lang === 'ar' ? 'Nibleaf (منتجنا' : 'Nibleaf (our product');
      expect(opening.startsWith(lang === 'ar' ? 'نقارن هنا خمسة' : 'Five ')).toBe(true);
      expect(root.querySelector('#alternatives ol li')?.textContent).toContain(lang === 'ar' ? 'منتجنا' : 'Our product');
      expect(opening).toContain('AGPL-3.0');
      expect(opening).toContain('Docker Compose');
      const names = data.alternatives.map((alt) => alt.name);
      for (const name of names) expect(opening).toContain(name);
      const table = root.querySelector('main h1 + p + section table');
      expect(table?.parentElement?.classList.contains('overflow-x-auto')).toBe(true);
      expect(table?.parentElement?.tabIndex).toBe(0);
      expect([...root.querySelectorAll('#alternatives thead th')].slice(1).map((th) => th.textContent)).toEqual(names);
      expect([...root.querySelectorAll('#alternatives ol h3')].map((h) => h.textContent)).toEqual(names);
      expect(root.querySelector('#alternatives h2')?.textContent).toContain(data.competitorName);
      expect(table?.querySelectorAll('tbody tr')).toHaveLength(6);
      expect(table?.querySelectorAll('tbody td')).toHaveLength(30);
      expect(table?.textContent).not.toContain(lang === 'ar' ? 'لم نتحقق منه' : 'Not verified');
      if (wiki) {
        if (lang === 'ar') {
          const tokens = [...root.querySelectorAll('#alternatives p bdi')].map((node) => node.textContent);
          expect(tokens).toEqual(expect.arrayContaining(['Wiki.js 2.x', 'Wiki.js 3.x']));
        }
        expect(table?.querySelectorAll('td a')).toHaveLength(30);
        expect(table?.querySelector('a[href="https://github.com/lord007tn/nibleaf/blob/main/LICENSE"]')?.textContent).toBe('AGPL-3.0');
        const gitCells = [...(table?.querySelectorAll('tbody tr:nth-child(2) td a') ?? [])];
        expect(gitCells.slice(1, 3).map((cell) => cell.textContent)).toEqual(
          lang === 'ar' ? ['لا يذكر مزامنة Git', 'لا يتضمّن إضافة لمزامنة Git'] : ['No Git sync listed', 'No Git sync extension bundled'],
        );
        expect(gitCells[2]?.getAttribute('href')).toBe('https://www.mediawiki.org/wiki/Bundled_extensions_and_skins');
        for (const href of [
          'https://github.com/outline/outline/blob/main/LICENSE',
          'https://www.mediawiki.org/wiki/Extension:VisualEditor',
          'https://www.mediawiki.org/wiki/Copyright',
          'https://docs.astro.build/en/guides/deploy/',
          'https://js.wiki/blog/',
          'https://docs.js.wiki/setup/upgrade',
          'https://docs.js.wiki/setup/requirements',
          'https://docs.js.wiki/admin/extensions',
          'https://js.wiki/',
        ]) {
          expect(root.querySelector(`#alternatives a[href="${href}"]`)).not.toBeNull();
        }
      } else {
        expect(table?.querySelector('a[href="https://scalar.com/pricing"]')?.textContent).toMatch(/\$150.*\$125.*Pro/);
      }
      expect(table?.querySelector('a[href="https://github.com/withastro/starlight/blob/main/LICENSE"]')?.textContent).toBe('MIT');
      expect(root.querySelector('#alternatives')?.textContent).toContain(lang === 'ar' ? '1 يناير 2027' : 'January 1, 2027');
      expect(root.querySelector('#alternatives nav')?.getAttribute('aria-label')).toBe(lang === 'ar' ? 'بدائل أخرى' : 'Other alternatives');
      const prefix = lang === 'ar' ? '/ar' : '';
      expect(root.querySelectorAll('#alternatives nav a')).toHaveLength(3);
      expect(root.querySelector(`#alternatives nav a[href="${prefix}${data.path}"]`)).toBeNull();
      for (const other of roundups.filter((item) => item.slug !== data.slug)) {
        expect(root.querySelector(`#alternatives nav a[href="${prefix}${other.path}"]`)).not.toBeNull();
      }
    }
  });

  it.each(migrating)('lists what moves, changes and is lost on %s as on %s', (_path, _englishPath, arabic, english) => {
    const expected = rows(english());
    expect(expected.map(({ outcome }) => outcome)).toEqual(['moves', 'changes', 'lost']);
    for (const { items } of expected) {
      expect(items.length).toBeGreaterThan(0);
      expect(items).not.toContain(null);
    }
    expect(rows(arabic())).toEqual(expected);
  });

  it.each(migrating)('shows the table and list before migration on %s and %s', (_path, _englishPath, arabic, english) => {
    for (const root of [arabic(), english()]) {
      const sections = [...root.querySelectorAll('main #alternatives table, main #migration, main ol')].map((node) => node.id || node.tagName);
      expect(sections).toEqual(['TABLE', 'OL', 'migration']);
    }
  });

  it.each(migrating)('links the migration guide from the block on %s and %s', (path, _englishPath, arabic, english) => {
    const guide = path.endsWith('wikijs') ? 'git-authoring' : path.endsWith('mintlify') ? 'migration' : `migrate-from-${path.split('/').at(-1)}`;
    for (const [root, prefix] of [
      [arabic(), 'ar/'],
      [english(), ''],
    ] as const) {
      const links = [...root.querySelectorAll('main #migration a')].map((link) => link.getAttribute('href'));
      expect(links).toEqual([`https://docs.nibleaf.com/${prefix}use-nibleaf/${guide}`]);
    }
  });

  it('shows on the GitBook pages, left to right, a redirect the import is tested with', () => {
    const importerTest = readFileSync(
      join(import.meta.dirname, '../../../../server/src/actions/importers/migration-guides.test.ts'),
      'utf8',
    ).replaceAll('\\n', '\n');
    const gitbook = migrating.find(([path]) => path.endsWith('gitbook'));
    for (const root of [gitbook?.[2](), gitbook?.[3]()]) {
      const example = root?.querySelector('main #migration pre');
      expect(example?.getAttribute('dir')).toBe('ltr');
      // The scrolling box as well, or an Arabic page opens it at the end of the line.
      expect(example?.parentElement?.getAttribute('dir')).toBe('ltr');
      expect(importerTest).toContain(example?.textContent);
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
