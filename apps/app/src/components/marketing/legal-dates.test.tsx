import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, expect, it, vi } from 'vitest';
import { MARKETING_SITEMAP } from '@/lib/marketing-sitemap';
import { loadMarketingPage, MarketingPage } from './routes';

vi.mock('@/functions/marketing', () => ({ getGithubStarsFn: vi.fn(async () => 7) }));

beforeAll(async () => {
  await Promise.all([loadMarketingPage('/privacy'), loadMarketingPage('/terms')]);
}, 60_000);

it.each(['/privacy', '/terms'])('dates %s the same on the page and in the sitemap', async (path) => {
  const html = renderToStaticMarkup(<MarketingPage data={await loadMarketingPage(path)} />);
  const shown = /Last updated: ([A-Z][a-z]+ \d+, \d{4})/.exec(html)?.[1];
  expect(shown).toBeDefined();
  expect(new Date(`${shown} UTC`).toISOString().slice(0, 10)).toBe(MARKETING_SITEMAP.find((entry) => entry.path === path)?.lastmod);
});
