// @vitest-environment jsdom
import { setLanguage } from '@nibleaf/i18n/locale-state';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ status: vi.fn(), release: vi.fn() }));

vi.mock('@/services/api', () => ({ api: { admin: { 'server-status': { $get: api.status }, 'release-check': { $get: api.release } } } }));
vi.mock('@tanstack/react-router', () => ({
  Navigate: ({ to, search }: { to: string; search: object }) => <i data-to={to + JSON.stringify(search)} />,
}));

import type { ReleaseCheck, ServerStatus } from '@/hooks/api/server-status';
import { ServerStatusTab } from './server-status-tab';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
let root: ReturnType<typeof createRoot>;

const SERVICES: ServerStatus['services'] = [
  { id: 'database', provider: 'postgresql', status: 'working', issue: null },
  { id: 'queue', provider: 'redis', status: 'working', issue: null },
  { id: 'worker', provider: null, status: 'unknown', issue: 'worker_no_report' },
  { id: 'storage', provider: 'cloudflare-r2', status: 'not_responding', issue: null },
  { id: 'email', provider: null, status: 'not_set_up', issue: null },
  { id: 'ai', provider: 'openrouter', status: 'configured', issue: null },
];
const status = (services = SERVICES): ServerStatus => ({ version: 'v0.3.0', revision: 'abc1234', services });
const ok = (data: unknown) => Promise.resolve(Response.json({ data }));
const failed = (code: number) => Promise.resolve(Response.json({ error: { code: 'x', message: 'no' } }, { status: code }));

beforeEach(() => {
  api.status.mockImplementation(() => ok(status()));
  api.release.mockImplementation(() => ok({ state: 'current', latest: 'v0.3.0', upgradeFirst: null } satisfies ReleaseCheck));
});
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.replaceChildren();
  vi.clearAllMocks();
  await act(async () => setLanguage('en'));
});

async function render() {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <ServerStatusTab />
      </QueryClientProvider>,
    ),
  );
  await settle();
  return host;
}
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
const rows = (host: HTMLElement) => [...host.querySelectorAll('li')].map((row) => row.textContent ?? '');

describe('ServerStatusTab', () => {
  it('says nothing about the server while it loads', async () => {
    api.status.mockImplementation(() => new Promise(() => undefined));
    const host = await render();
    expect(host.textContent).toBe('Loading…');
    expect(rows(host)).toHaveLength(9);
  });

  it('shows the version, then the services with the problems first', async () => {
    const host = await render();
    expect(host.querySelector('h2')?.textContent).toBe('Nibleaf v0.3.0');
    expect(host.querySelector('code')?.textContent).toBe('abc1234');
    expect(host.textContent).toContain('No newer release is available.');
    expect(rows(host)).toHaveLength(SERVICES.length);
    expect(rows(host)[0]).toContain('Cloudflare R2');
    expect(rows(host)[1]).toContain('PostgreSQL');
    expect(rows(host)[1]).toContain('Up to date');
  });

  it('keeps the gap before a provider’s name on the page’s side, and calls the commit a commit', async () => {
    const host = await render();
    const provider = [...host.querySelectorAll('bdi')].find((name) => name.textContent === 'PostgreSQL');
    // A margin on the `bdi` itself follows the Latin name's direction: in Arabic it lands on the far side.
    expect(provider?.className).toBe('');
    expect(provider?.parentElement?.className).toContain('ms-2');
    expect(host.querySelector('code')?.parentElement?.textContent).toBe('Commit abc1234');
  });

  it('gives a badge to a problem and to nothing else', async () => {
    const host = await render();
    expect([...host.querySelectorAll('[data-slot="status-badge"]')].map((badge) => badge.textContent)).toEqual(['Not responding']);
  });

  it('explains only the services that do not work', async () => {
    const host = await render();
    const explained = [...host.querySelectorAll('li')].filter((row) => row.querySelector('[data-slot="data-list-item-description"]'));
    expect(explained.map((row) => row.querySelector('a')?.firstChild?.textContent)).toEqual(['File storage', 'Worker', 'Email']);
  });

  it.each([
    ['search_missing', 'Build it in a site’s search settings.'],
    ['search_model', 'Set a new QDRANT_COLLECTION_VERSION. Rebuild all site indexes, then switch the read alias.'],
    ['search_collection', 'Rebuild all site indexes, then switch the read alias.'],
  ] as const)('explains how to recover from %s', async (issue, action) => {
    api.status.mockImplementation(() => ok(status([{ id: 'search', provider: 'qdrant', status: 'needs_attention', issue }])));
    const host = await render();
    expect(rows(host)[0]).toContain(action);
    expect(rows(host)[0]).not.toContain('Working');
  });

  it('says what to do about an issue', async () => {
    api.status.mockImplementation(() =>
      ok(status([{ id: 'database', provider: 'postgresql', status: 'needs_attention', issue: 'migrations_pending' }])),
    );
    const host = await render();
    expect(rows(host)[0]).toContain("Some migrations haven't run. Run the migrate command.");
  });

  it('opens the guide of each service', async () => {
    const host = await render();
    const guides = [...host.querySelectorAll<HTMLAnchorElement>('li a')].map((link) => link.href);
    expect(guides).toHaveLength(SERVICES.length);
    for (const guide of guides) expect(guide).toMatch(/^https:\/\/docs\.nibleaf\.com\/(self-hosting|reference)\//);
  });

  it('names an image that is not a release, and never says it is outdated', async () => {
    api.status.mockImplementation(() => ok({ ...status(), version: null }));
    api.release.mockImplementation(() => ok({ state: 'unknown_build', latest: 'v0.3.0', upgradeFirst: null } satisfies ReleaseCheck));
    const host = await render();
    expect(host.querySelector('h2')?.textContent).toBe('Unreleased build');
    expect(host.textContent).toContain('The latest release is \u2066v0.3.0\u2069.');
  });

  it('names the release to install first', async () => {
    api.release.mockImplementation(() => ok({ state: 'update_available', latest: 'v0.5.0', upgradeFirst: 'v0.4.0' } satisfies ReleaseCheck));
    const host = await render();
    expect(host.textContent).toContain('\u2066v0.5.0\u2069 is available. Upgrade to \u2066v0.4.0\u2069 first.');
    expect(host.querySelector<HTMLAnchorElement>('a')?.href).toBe('https://github.com/lord007tn/nibleaf/releases/tag/v0.5.0');
  });

  it.each([
    ['disabled', 'Update checks are off.'],
    ['unavailable', "Couldn't check for updates."],
  ] as const)('keeps working when the update check is %s', async (state, line) => {
    api.release.mockImplementation(() => ok({ state } satisfies ReleaseCheck));
    const host = await render();
    expect(host.textContent).toContain(line);
    expect(rows(host)).toHaveLength(SERVICES.length);
  });

  it('keeps working when the update check itself fails', async () => {
    api.release.mockImplementation(() => failed(500));
    const host = await render();
    expect(host.textContent).toContain("Couldn't check for updates.");
    expect(rows(host)).toHaveLength(SERVICES.length);
  });

  it('checks again on request', async () => {
    const host = await render();
    api.status.mockImplementation(() => ok(status([{ id: 'storage', provider: 'cloudflare-r2', status: 'working', issue: null }])));
    await act(async () => [...host.querySelectorAll('button')].find((button) => button.textContent?.includes('Check again'))?.click());
    await settle();
    expect(host.querySelector('[data-slot="status-badge"]')).toBeNull();
    expect(api.release).toHaveBeenCalledTimes(1);
  });

  it('offers a retry when the check fails, instead of an old answer', async () => {
    api.status.mockImplementation(() => failed(500));
    const host = await render();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Couldn't check the server.");
    expect(rows(host)).toHaveLength(0);
  });

  it('leaves for Account when the role is gone', async () => {
    api.status.mockImplementation(() => failed(404));
    const host = await render();
    expect(host.querySelector('i')?.dataset.to).toBe('/app/settings{"tab":"account"}');
  });

  it('renders in Arabic with the version left to right', async () => {
    await act(async () => setLanguage('ar'));
    const host = await render();
    expect(host.querySelector('h2 bdi')?.getAttribute('dir')).toBe('ltr');
    expect(rows(host)[0]).toContain('لا تستجيب');
    expect(host.querySelector<HTMLAnchorElement>('li a')?.href).toContain('https://docs.nibleaf.com/ar/');
  });
});
