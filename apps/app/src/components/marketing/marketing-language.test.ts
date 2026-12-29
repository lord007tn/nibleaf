/** Language links map page to page where a translation exists (MKT-002). */
import { isNotFound, isRedirect } from '@tanstack/react-router';
import { beforeAll, describe, expect, it, vi } from 'vitest';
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
    expect(marketingCounterpart('/about')).toBeNull();
    expect(marketingCounterpart('/terms')).toBeNull();
  });
});

describe('Arabic addresses', () => {
  // The redirect asks the sitemap, whose article registry is slow to import on a busy machine.
  beforeAll(() => import('@/lib/marketing-sitemap'), 60_000);

  it.each(['/ar/about', '/ar/terms'])('%s, a page only in English, opens the English page', async (path) => {
    const outcome = await loadMarketingPage(path).catch((error: unknown) => error);
    expect(isRedirect(outcome)).toBe(true);
    expect((outcome as { options: { href?: string; statusCode?: number } }).options).toMatchObject({ href: path.slice(3), statusCode: 307 });
  });

  it.each(['/ar//about', '/ar///about/', '/ar/About'])('%s redirects to the page at its own address', async (path) => {
    const outcome = await loadMarketingPage(path).catch((error: unknown) => error);
    expect(isRedirect(outcome)).toBe(true);
    expect((outcome as { options: { href?: string } }).options.href).toBe('/about');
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
  it.each(['/ar/pricing', '/ar/self-hosting', '/ar/cloud', '/ar/contact', '/ar/compare/nibleaf-vs-mintlify', '/ar/alternatives/readme', '/ar/blog'])(
    '%s renders its own Arabic page instead of redirecting',
    async (path) => {
      const data = await loadMarketingPage(path);
      expect(data.marketingPath).toBe(path);
    },
    60_000,
  );
});
