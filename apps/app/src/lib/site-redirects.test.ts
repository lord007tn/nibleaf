// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getSite = vi.hoisted(() => vi.fn());
vi.mock('@/functions/site', () => ({ getSiteFn: getSite }));
vi.mock('@/lib/site-origin', () => ({ customDomainOrigin: () => null }));

import { redirectIfConfigured } from './site-redirects';

const HERE = window.location.origin;

/** Where a missing page of site `docs` leads, with one rule for it. */
async function targetOf(to: string) {
  getSite.mockResolvedValue({ project: { config: { redirects: [{ from: '/old', to }] } }, languages: [] });
  const thrown = await redirectIfConfigured('docs', 'old').then(
    () => undefined,
    (error: { options: { href: string; reloadDocument?: boolean } }) => error.options,
  );
  expect(thrown?.reloadDocument).toBe(true);
  return thrown?.href;
}

// On a custom domain every path belongs to the site, so its base is the domain's root.
describe('a rule to a full address, on a custom domain', () => {
  beforeEach(() => window.history.replaceState(null, '', '/install?embed=panel'));

  it.each([
    [`${HERE}/new`, `${HERE}/new?embed=panel`],
    [`${HERE}/new?v=2#part`, `${HERE}/new?v=2&embed=panel#part`],
    // Never carried to another site, whatever its address looks like.
    ['https://elsewhere.example/new', 'https://elsewhere.example/new'],
    ['http://localhost.elsewhere.example/new', 'http://localhost.elsewhere.example/new'],
  ])('leads from the help panel to %s', async (to, href) => {
    expect(await targetOf(to)).toBe(href);
  });

  it('leads the ordinary reader to exactly that address', async () => {
    window.history.replaceState(null, '', '/install');
    expect(await targetOf(`${HERE}/new`)).toBe(`${HERE}/new`);
  });
});
