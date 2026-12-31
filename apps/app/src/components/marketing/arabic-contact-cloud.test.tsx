// @vitest-environment jsdom
/** `/ar/about`, `/ar/contact` and `/ar/cloud`: Arabic pages on the English layouts and facts. */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { BLOG_ENTRIES, type BlogEntry } from '@/lib/blog';
import { articleHead } from '@/lib/blog-seo';
import { marketingHtmlToMarkdown } from '@/lib/marketing-markdown';
import { ArticlePage } from './blog';
import { MarketingDataContext } from './page-data';
import { loadMarketingPage, MARKETING_ROUTES, marketingCounterpart } from './routes';

vi.mock('@/functions/marketing', () => ({ getGithubStarsFn: vi.fn(async () => 7) }));

type Head = {
  meta: { title?: string; name?: string; property?: string; content?: string }[];
  links: { rel: string; hrefLang?: string; href: string }[];
  scripts: { children: string }[];
};
const pages = ['/about', '/contact', '/cloud'] as const;
const arabicLetters = /[؀-ۿ]/;
const pathOf = (href: string) => new URL(href, 'https://nibleaf.com').pathname;

async function open(path: string) {
  const data = await loadMarketingPage(path);
  // Not a redirect to the English page: the Arabic address has its own entry.
  expect(data.marketingPath).toBe(path);
  const module = await MARKETING_ROUTES.find((route) => route.path === path)?.module();
  if (!module) throw new Error(`${path} has no page module`);
  const root = document.createElement('div');
  root.innerHTML = renderToStaticMarkup(
    <MarketingDataContext value={{ data, params: {} }}>
      <module.Page />
    </MarketingDataContext>,
  );
  const main = root.querySelector('main');
  if (!main) throw new Error(`${path} has no main landmark`);
  return { root, main, head: data.head as unknown as Head };
}

// The first page loaded pays for importing the marketing pages and their SEO helpers.
beforeAll(async () => {
  await loadMarketingPage('/contact');
}, 60_000);

describe.each(pages)('/ar%s', (english) => {
  const arabic = `/ar${english}`;

  it('renders right to left, and its language switch opens the same page in English', async () => {
    const { root } = await open(arabic);
    expect(root.firstElementChild?.getAttribute('lang')).toBe('ar');
    expect(root.firstElementChild?.getAttribute('dir')).toBe('rtl');
    expect(root.querySelectorAll('h1')).toHaveLength(1);
    const switches = [...root.querySelectorAll('header a[hreflang="en"]')].map((link) => link.getAttribute('href'));
    expect(new Set(switches)).toEqual(new Set([english]));
    expect(marketingCounterpart(english)).toBe(arabic);
    expect(marketingCounterpart(arabic)).toBe(english);
  });

  it('pairs with the English page through hreflang, both ways', async () => {
    for (const path of [english, arabic]) {
      const { head } = await open(path);
      expect(head.links.map((link) => [link.hrefLang ?? link.rel, pathOf(link.href)])).toEqual([
        ['canonical', path],
        ['en', english],
        ['ar', arabic],
        ['x-default', english],
      ]);
    }
  });

  it('has the English page’s sections and links, on Arabic addresses where the site has them', async () => {
    const shape = (main: Element) => ({
      blocks: [...main.querySelectorAll('h1, h2, h3, p, a')].map((node) => node.tagName),
      links: [...main.querySelectorAll('a')].map((link) => {
        const href = (link.getAttribute('href') ?? '').split('?')[0] ?? '';
        if (href.startsWith('https://docs.nibleaf.com/')) return href.replace(/\.com\/(?!ar\/)/, '.com/ar/');
        return href.startsWith('/') ? (marketingCounterpart(href) ?? href) : href;
      }),
    });
    const [ar, en] = [await open(arabic), await open(english)];
    const enShape = shape(en.main);
    expect(shape(ar.main).blocks).toEqual(enShape.blocks);
    const hrefs = [...ar.main.querySelectorAll('a')].map((link) => (link.getAttribute('href') ?? '').split('?')[0]);
    expect(hrefs).toEqual(enShape.links);
  });

  it('leaves no English sentence in the text, title, description or structured data', async () => {
    const { main, head } = await open(arabic);
    const latinOnly = [...main.querySelectorAll('h1, h2, h3, p, a')]
      .map((node) => node.textContent?.trim() ?? '')
      .filter((text) => !arabicLetters.test(text));
    // The product name is the only text that stays Latin on its own.
    expect(latinOnly.filter((text) => text !== 'Nibleaf Cloud')).toEqual([]);

    // No paragraph or heading of the English page survives, whole, in the Arabic one.
    const englishTexts = [...(await open(english)).main.querySelectorAll('h1, h2, h3, p, a')].map((node) => node.textContent?.trim() ?? '');
    for (const text of englishTexts.filter((candidate) => candidate !== 'Nibleaf Cloud')) expect(main.textContent).not.toContain(text);

    const title = head.meta.find((entry) => entry.title)?.title;
    const description = head.meta.find((entry) => entry.name === 'description')?.content;
    for (const text of [title, description]) expect(text).toMatch(arabicLetters);
    expect(head.meta.find((entry) => entry.property === 'og:locale')?.content).toBe('ar_AR');
    expect(head.meta.find((entry) => entry.property === 'og:image')?.content).toContain('nibleaf-og-card-ar.png');
    const breadcrumb = head.scripts.map((script) => JSON.parse(script.children)).find((item) => item['@type'] === 'BreadcrumbList');
    expect(breadcrumb.itemListElement.map((item: { item: string }) => pathOf(item.item))).toEqual(['/ar', arabic]);
    expect(breadcrumb.itemListElement[0].name).toBe('الرئيسية');
  });

  it('keeps Latin names isolated and turns forward arrows around', async () => {
    const { main } = await open(arabic);
    for (const text of main.querySelectorAll('h1, h2, h3, p')) {
      if (!arabicLetters.test(text.textContent ?? '')) continue;
      const outside = text.cloneNode(true) as Element;
      for (const isolated of outside.querySelectorAll('bdi')) isolated.remove();
      expect(outside.textContent).not.toMatch(/[A-Za-z]{2}/);
    }
    const arrows = [...main.querySelectorAll('svg.lucide-arrow-right')];
    expect(arrows.length).toBeGreaterThan(0);
    for (const arrow of arrows) expect(arrow.getAttribute('class')).toContain('rtl:rotate-180');
  });

  it('serves its Arabic text as Markdown', async () => {
    const { root, main } = await open(arabic);
    const markdown = marketingHtmlToMarkdown(root.innerHTML, `https://nibleaf.com${arabic}`);
    expect(markdown).toContain(`# ${main.querySelector('h1')?.textContent}`);
    expect(markdown).toContain('https://nibleaf.com/ar/self-hosting');
  });

  it('is where the Arabic footer links', async () => {
    const { root } = await open(arabic);
    const footer = [...root.querySelectorAll('footer a')].map((link) => link.getAttribute('href'));
    expect(footer).toContain(arabic);
    expect(footer).not.toContain(english);
  });
});

describe('the author link of an article', () => {
  it.each([
    ['ar', '/ar/about'],
    ['en', '/about'],
  ] as const)('opens the About page in the article’s language (%s)', (language, about) => {
    const root = document.createElement('div');
    const entry = { dateModified: '2026-11-01', datePublished: '2026-11-01', description: '', language, slug: 'fixture-article', title: 'Fixture' };
    root.innerHTML = renderToStaticMarkup(<ArticlePage entry={entry}>{null}</ArticlePage>);
    expect(root.querySelector('a[rel="author"]')?.getAttribute('href')).toBe(about);
  });
});

describe('an Arabic article', () => {
  const arabic = BLOG_ENTRIES.find((entry) => entry.language === 'ar' && entry.translationOf);
  if (!arabic) throw new Error('No translated Arabic article');
  const root = document.createElement('div');
  root.innerHTML = renderToStaticMarkup(<ArticlePage entry={arabic}>{null}</ArticlePage>);
  const hrefs = (selector: string) => [...root.querySelectorAll(selector)].map((link) => link.getAttribute('href'));

  it('sits in the Arabic header, menu and footer', () => {
    expect(root.firstElementChild?.getAttribute('lang')).toBe('ar');
    expect(root.firstElementChild?.getAttribute('dir')).toBe('rtl');
    expect(hrefs('header nav a')).toContain('/ar/pricing');
    expect(hrefs('footer a')).toContain('/ar/about');
    expect(hrefs('footer a')).not.toContain('/about');
  });

  it('switches to the same article in English', () => {
    expect(new Set(hrefs('header a[hreflang="en"]'))).toEqual(new Set([`/blog/${arabic.translationOf}`]));
  });

  it('names the Arabic About page as its author’s address', () => {
    const author = (entry: BlogEntry) => pathOf(JSON.parse(articleHead(entry).scripts[0]?.children ?? '{}').author.url);
    expect(author(arabic)).toBe('/ar/about');
    expect(author({ ...arabic, language: 'en' })).toBe('/about');
  });
});

describe('the article-correction link', () => {
  it.each([
    ['/contact', 'Article%20correction', 'Article correction'],
    ['/ar/contact', encodeURIComponent('تصحيح مقالة'), 'تصحيح مقالة'],
  ])('opens an email to support from %s with an encoded subject in the page’s language', async (path, encoded, subject) => {
    const { main } = await open(path);
    const href = main.querySelector('a[href*="?subject="]')?.getAttribute('href') ?? '';
    expect(href).toBe(`mailto:support@nibleaf.com?subject=${encoded}`);
    expect(new URL(href).searchParams.get('subject')).toBe(subject);
  });
});

describe('contact structured data', () => {
  it('lists the same addresses in both languages, named in the page’s language', async () => {
    const contactPage = async (path: string) => {
      const { head } = await open(path);
      return head.scripts.map((script) => JSON.parse(script.children)).find((item) => item['@type'] === 'ContactPage');
    };
    const [en, ar] = [await contactPage('/contact'), await contactPage('/ar/contact')];
    const emails = (page: typeof en) => page.mainEntity.contactPoint.map((point: { email: string }) => point.email);
    expect(emails(en)).toEqual(['support@nibleaf.com', 'privacy@nibleaf.com', 'security@nibleaf.com', 'abuse@nibleaf.com']);
    expect(emails(ar)).toEqual(emails(en));
    expect(pathOf(ar.url)).toBe('/ar/contact');
    for (const point of ar.mainEntity.contactPoint) expect(point.contactType).toMatch(arabicLetters);
  });
});
