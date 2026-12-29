/** Language links map page to page where a translation exists (MKT-002). */
import { isNotFound, isRedirect } from '@tanstack/react-router';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { landingAr } from './copy/landing.ar';
import { shellAr } from './copy/shell.ar';
import { useCasesAr } from './copy/use-cases.ar';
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
    '/about',
    '/cloud',
    '/contact',
    '/compare/nibleaf-vs-mintlify',
    '/compare/nibleaf-vs-gitbook',
    '/compare/nibleaf-vs-docusaurus',
    '/alternatives/mintlify',
    '/alternatives/gitbook',
    '/alternatives/readme',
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

/** Every `{ label, href }` in a copy module, however deep. */
function linksIn(value: unknown): { label: string; href: string }[] {
  if (typeof value !== 'object' || value === null) return [];
  const own = 'href' in value && 'label' in value ? [value as { label: string; href: string }] : [];
  return [...own, ...Object.values(value).flatMap(linksIn)];
}

describe('links in the Arabic copy', () => {
  it.each([
    ['the home page', landingAr],
    ['the header and footer', shellAr],
    ['the use cases', useCasesAr],
  ])('open the Arabic page when the site has it (%s)', (_name, copy) => {
    const links = linksIn(copy).filter((link) => link.href.startsWith('/') && !/^\/ar(?:[/#?]|$)/.test(link.href));
    const stale = links.filter((link) => marketingCounterpart(link.href.split(/[?#]/)[0] ?? ''));
    expect(stale).toEqual([]);
  });
});

describe('Arabic addresses', () => {
  // The redirect asks the sitemap, whose article registry is slow to import on a busy machine.
  beforeAll(() => import('@/lib/marketing-sitemap'), 60_000);

  it.each(['/ar/terms', '/ar/privacy', '/ar/tools/rtl-documentation-readiness'])(
    '%s, a page only in English, opens the English page',
    async (path) => {
      const outcome = await loadMarketingPage(path).catch((error: unknown) => error);
      expect(isRedirect(outcome)).toBe(true);
      expect((outcome as { options: { href?: string; statusCode?: number } }).options).toMatchObject({ href: path.slice(3), statusCode: 307 });
    },
  );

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
