// @vitest-environment jsdom
import { createRootRoute } from '@tanstack/react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { helpPanelDocumentSite } from './help-panel-guard';

vi.mock('@/routeTree.gen', () => ({ routeTree: createRootRoute() }));

afterEach(() => {
  document.head.replaceChildren();
  window.history.replaceState(null, '', '/');
});

const at = (url: string) => window.history.replaceState(null, '', url);

describe('the site whose panel a document is', () => {
  it.each([
    ['/sites/docs?embed=panel', undefined, 'docs'],
    ['/sites/docs/guide?lang=ar&embed=panel#top', undefined, 'docs'],
    ['/guide?embed=panel', 'docs', 'docs'],
    // Nothing says which site: an id no page has, so every page is loaded.
    ['/guide?embed=panel', undefined, ''],
    ['/sites/docs/guide', undefined, undefined],
    ['/sites/docs/guide?embed=1', undefined, undefined],
    ['/guide', 'docs', undefined],
  ])('%s (custom domain of %s): %s', (url, customDomain, site) => {
    at(url);
    expect(helpPanelDocumentSite(customDomain)).toBe(site);
  });

  it('is fixed when the app starts, whatever the address says later', async () => {
    const { getRouter } = await import('@/router');
    const panelSite = () => (getRouter().options.context as { panelSite?: string }).panelSite;
    at('/sites/docs/guide?embed=panel');
    const router = getRouter();
    at('/sign-in');
    expect((router.options.context as { panelSite?: string }).panelSite).toBe('docs');
    expect(panelSite()).toBeUndefined();
    // On a custom domain the document names its site.
    document.head.innerHTML = '<meta name="nibleaf-site-project" content="docs">';
    at('/guide?embed=panel');
    expect(panelSite()).toBe('docs');
  }, 60_000);
});
