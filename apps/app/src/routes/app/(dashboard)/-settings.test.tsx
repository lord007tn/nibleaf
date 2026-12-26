// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import { act, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  tab: 'account',
  switcher: {} as { data?: { platformAdmin: boolean }; isPending: boolean },
  switcherRequest: vi.fn(),
  status: vi.fn(),
  release: vi.fn(),
}));

vi.mock('@nibleaf/i18n/react', () => ({ useT: () => (key: string) => key }));
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({ options, fullPath: '/app/settings', useSearch: () => ({ tab: mocks.tab }) }),
  useNavigate: () => vi.fn(),
}));
vi.mock('@/hooks/api', () => ({ useSwitcher: () => mocks.switcher }));
vi.mock('@/services/api', () => ({
  api: {
    app: { me: { switcher: { $get: mocks.switcherRequest } } },
    admin: { 'server-status': { $get: mocks.status }, 'release-check': { $get: mocks.release } },
  },
}));
vi.mock('@/components/app/page-header', () => ({
  PageHeader: ({ description }: { description?: string }) => <p data-page-description>{description}</p>,
}));
vi.mock('@/components/project-settings/shared', () => ({
  ConfigDirtyProvider: ({ children }: { children: unknown }) => children,
  useSettingsDirtyGuard: () => vi.fn(),
}));
vi.mock('@/components/settings/account-security', () => ({
  DeleteAccountSection: () => null,
  PersonalNotificationsSection: () => null,
  SessionsSection: () => null,
  SignInMethodsSection: () => null,
}));
vi.mock('@/components/settings/account-tab', () => ({ AccountTab: () => <p data-testid="account" /> }));
vi.mock('@/components/settings/appearance-tab', () => ({ AppearanceTab: () => null }));
vi.mock('@/components/settings/server-status-tab', () => ({
  ServerStatusTab: () => <p data-testid="server" />,
  ServerStatusSkeleton: () => <p data-testid="checking" />,
}));

import { Route } from './settings';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
const SettingsPage = Route.options.component as unknown as ComponentType;
const loader = Route.options.loader as unknown as (args: { context: { queryClient: QueryClient }; location: { search: object } }) => void;
let root: ReturnType<typeof createRoot> | undefined;

beforeEach(() => {
  mocks.tab = 'account';
  mocks.switcher = { data: { platformAdmin: false }, isPending: false };
  mocks.status.mockImplementation(async () => Response.json({ data: {} }));
  mocks.release.mockImplementation(async () => Response.json({ data: {} }));
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  vi.clearAllMocks();
});

async function render() {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root?.render(<SettingsPage />));
  return host;
}
const shown = (host: HTMLElement) => host.querySelector<HTMLElement>('[data-testid]')?.dataset.testid;
const load = async (tab: string, platformAdmin: boolean) => {
  mocks.switcherRequest.mockImplementation(async () => Response.json({ data: { platformAdmin } }));
  loader({ context: { queryClient: new QueryClient() }, location: { search: { tab } } });
  await new Promise((resolve) => setTimeout(resolve, 20));
};

describe('/app/settings, Server status', () => {
  it('is in the menu for server admins only', async () => {
    expect((await render()).querySelector('nav')?.textContent).not.toContain('serverStatus.title');
    await act(async () => root?.unmount());
    mocks.switcher = { data: { platformAdmin: true }, isPending: false };
    expect((await render()).querySelector('nav')?.textContent).toContain('serverStatus.title');
  });

  it('opens Account for anyone else, like any unknown tab', async () => {
    mocks.tab = 'server';
    expect(shown(await render())).toBe('account');
  });

  it('opens for a server admin', async () => {
    mocks.tab = 'server';
    mocks.switcher = { data: { platformAdmin: true }, isPending: false };
    expect(shown(await render())).toBe('server');
  });

  it('shows neither page until the role is known', async () => {
    mocks.tab = 'server';
    mocks.switcher = { isPending: true };
    expect(shown(await render())).toBe('checking');
  });

  it('describes the account on the account’s own pages, and not above the server’s status', async () => {
    const described = (host: HTMLElement) => host.querySelector('[data-page-description]')?.textContent;
    mocks.tab = 'server';
    expect(described(await render())).toBe('account.subtitle');
    await act(async () => root?.unmount());
    mocks.switcher = { data: undefined, isPending: true };
    expect(described(await render())).toBe('');
    await act(async () => root?.unmount());
    mocks.switcher = { data: { platformAdmin: true }, isPending: false };
    expect(described(await render())).toBe('');
    await act(async () => root?.unmount());
    mocks.tab = 'notifications';
    expect(described(await render())).toBe('account.subtitle');
  });

  it('requests the status for a server admin only, and on this tab only', async () => {
    await load('server', false);
    await load('account', true);
    expect(mocks.status).not.toHaveBeenCalled();
    expect(mocks.release).not.toHaveBeenCalled();
    await load('server', true);
    expect(mocks.status).toHaveBeenCalledTimes(1);
    expect(mocks.release).toHaveBeenCalledTimes(1);
  });
});
