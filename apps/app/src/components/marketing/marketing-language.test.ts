/** Language links map page to page where a translation exists (MKT-002). */
import { isNotFound, isRedirect } from '@tanstack/react-router';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { BLOG_ENTRIES } from '@/lib/blog';
import { publishedDocs } from '@/lib/marketing-docs.test-utils';
import { loadMarketingPage, marketingCounterpart } from './routes';

vi.mock('@/functions/marketing', () => ({ getGithubStarsFn: vi.fn(async () => 7) }));

describe('marketingCounterpart', () => {
  it('maps a page to its translation when the site has one', () => {
    expect(marketingCounterpart('/')).toBe('/ar');
    expect(marketingCounterpart('/ar')).toBe('/');
    expect(marketingCounterpart('/guides')).toBe('/ar/guides');
    expect(marketingCounterpart('/ar/guides/')).toBe('/guides');
    expect(marketingCounterpart('/use-cases/api-docs')).toBe('/ar/use-cases/api-docs');
  });

  it('maps pricing and self-hosting both ways', () => {
    expect(marketingCounterpart('/pricing')).toBe('/ar/pricing');
    expect(marketingCounterpart('/ar/pricing')).toBe('/pricing');
    expect(marketingCounterpart('/self-hosting/')).toBe('/ar/self-hosting');
    expect(marketingCounterpart('/ar/self-hosting')).toBe('/self-hosting');
  });

  it.each([
    '/tools/rtl-documentation-readiness',
    '/about',
    '/cloud',
    '/contact',
    '/compare/nibleaf-vs-mintlify',
    '/compare/nibleaf-vs-gitbook',
    '/compare/nibleaf-vs-docusaurus',
    '/alternatives/mintlify',
    '/alternatives/gitbook',
    '/alternatives/readme',
    '/alternatives/wikijs',
    '/blog',
  ])('maps %s both ways', (path) => {
    expect(marketingCounterpart(path)).toBe(`/ar${path}`);
    expect(marketingCounterpart(`/ar${path}`)).toBe(path);
  });

  it('starts with one slash however many the address repeats', () => {
    expect(marketingCounterpart('/ar//pricing')).toBe('/pricing');
    expect(marketingCounterpart('//pricing')).toBe('/ar/pricing');
  });

  it('has none for a page that exists in one language only', () => {
    expect(marketingCounterpart('/terms')).toBeNull();
    expect(marketingCounterpart('/privacy')).toBeNull();
  });
});

const arabicCopy = import.meta.glob<string>('./copy/*.ar.ts', { eager: true, query: '?raw', import: 'default' });
const posts = import.meta.glob<string>('../../content/blog/*.mdx', { eager: true, query: '?raw', import: 'default' });
const arabicPosts = Object.entries(posts).filter(([, source]) => /^language: ['"]?ar\b/m.test(source));
/** Where a literal link's address stands: a Markdown target, a reference definition, an `href` or a quoted string. */
const LINK_ADDRESSES = [
  /\]\(\s*<?([^\s)>]+)/g,
  /^\s*\[[^\]]+\]:\s*<?([^\s>]+)/gm,
  /\bhref=\{?["'`]([^"'`]+)/g,
  /(?<=(["'`]))((?:https?:\/)?\/[^"'`\s]*)(?=\1)/g,
];
/** The links in `source` that open an English page although the site has it in Arabic.
 *  No Arabic copy or article holds a language-switch link (the shell adds it), so none is exempt. */
const englishLinks = (source: string) => {
  const addresses = new Set(LINK_ADDRESSES.flatMap((pattern) => [...source.matchAll(pattern)].map((match) => match.at(-1) ?? '')));
  return [...addresses].filter((address) => {
    if (!URL.canParse(address, 'https://nibleaf.com')) return false;
    const { hostname, pathname } = new URL(address, 'https://nibleaf.com');
    if (hostname !== 'nibleaf.com' && hostname !== 'www.nibleaf.com') return false;
    // The router ignores case and a trailing slash.
    const path = pathname.toLowerCase().replace(/\/+$/, '') || '/';
    return path !== '/ar' && !path.startsWith('/ar/') && marketingCounterpart(path) !== null;
  });
};
const DOCS_LINK = /https:\/\/docs\.nibleaf\.com[^\s'"`)#]*/g;

describe('links in Arabic', () => {
  it('reads the Arabic copy and posts', () => {
    expect(Object.keys(arabicCopy)).toContain('./copy/shell.ar.ts');
    expect(arabicPosts).toHaveLength(BLOG_ENTRIES.filter((entry) => entry.language === 'ar').length);
  });

  it.each([
    '[الرئيسية](/)',
    '[الرئيسية](https://nibleaf.com/)',
    '[الرئيسية](https://nibleaf.com)',
    '[من نحن](/About)',
    '[الأسعار](/pricing/)',
    '[الأسعار](https://NIBLEAF.com/Pricing/?plan=cloud#faq "الأسعار")',
    "{ label: 'الرئيسية', href: '/' }",
    '<a href="/contact">تواصل معنا</a>',
  ])('are caught when they open the English page (%s)', (source) => {
    expect(englishLinks(source)).toHaveLength(1);
  });

  it.each([
    '[الرئيسية](/ar)',
    '[الأسعار](/AR/Pricing/#faq)',
    '[الشروط](/terms)',
    '[مقالة](/blog/gitbook-vs-mintlify)',
    '[الوثائق](https://docs.nibleaf.com/)',
    '[موقع آخر](https://example.com/pricing)',
  ])('are left alone when no Arabic page is missed (%s)', (source) => {
    expect(englishLinks(source)).toEqual([]);
  });

  it.each([...Object.entries(arabicCopy), ...arabicPosts])('open the Arabic page when the site has one (%s)', (_file, source) => {
    expect(englishLinks(source)).toEqual([]);
  });

  it.each(Object.entries(arabicCopy))('open a published documentation page without a redirect (%s)', (_file, source) => {
    expect((source.match(DOCS_LINK) ?? []).filter((link) => !publishedDocs.has(link))).toEqual([]);
  });
});

describe('Arabic addresses', () => {
  // The redirect asks the sitemap, whose article registry is slow to import on a busy machine.
  beforeAll(() => import('@/lib/marketing-sitemap'), 60_000);

  it.each(['/ar/terms', '/ar/privacy'])('%s, a page only in English, opens the English page', async (path) => {
    const outcome = await loadMarketingPage(path).catch((error: unknown) => error);
    expect(isRedirect(outcome)).toBe(true);
    expect((outcome as { options: { href?: string; statusCode?: number } }).options).toMatchObject({ href: path.slice(3), statusCode: 307 });
  });

  it.each(['/ar//terms', '/ar///terms/', '/ar/Terms'])('%s redirects to the page at its own address', async (path) => {
    const outcome = await loadMarketingPage(path).catch((error: unknown) => error);
    expect(isRedirect(outcome)).toBe(true);
    expect((outcome as { options: { href?: string } }).options.href).toBe('/terms');
  });

  it.each([
    '/ar/blog/nonexistent',
    '/ar//blog/nonexistent',
    '/ar/tools/nonexistent',
    '/ar/compare/nonexistent',
    '/ar/ar',
    '/ar/ar/pricing',
    '/ar/ar/cloud',
  ])('%s has no English page to open, so it is not found', async (path) => {
    const outcome = await loadMarketingPage(path).catch((error: unknown) => error);
    expect(isRedirect(outcome)).toBe(false);
    expect(isNotFound(outcome)).toBe(true);
  });

  it('opens an English article, which has no page under /ar', async () => {
    const outcome = await loadMarketingPage('/ar/blog/gitbook-vs-mintlify').catch((error: unknown) => error);
    expect((outcome as { options: { href?: string } }).options.href).toBe('/blog/gitbook-vs-mintlify');
  });

  // The first page loaded pays for importing the marketing pages and their SEO
  // helpers, which can pass the default 5 s on a busy machine (as routes.test.ts).
  it.each([
    '/ar/pricing',
    '/ar/self-hosting',
    '/ar/about',
    '/ar/cloud',
    '/ar/contact',
    '/ar/compare/nibleaf-vs-mintlify',
    '/ar/alternatives/readme',
    '/ar/alternatives/wikijs',
    '/ar/blog',
  ])(
    '%s renders its own Arabic page instead of redirecting',
    async (path) => {
      const data = await loadMarketingPage(path);
      expect(data.marketingPath).toBe(path);
    },
    60_000,
  );
});
