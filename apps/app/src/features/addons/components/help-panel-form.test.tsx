// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ConfigDirtyProvider } from '@/components/project-settings/shared';
import type { ProjectAddon } from '@/hooks/api/types';
import { AddonsSettings } from './addons-settings';

const mocks = vi.hoisted(() => ({
  addon: {} as ProjectAddon,
  visibility: 'public',
  domains: [] as unknown[],
  update: vi.fn(),
}));
vi.mock('@nibleaf/i18n/react', () => ({
  useT: () => (key: string, params?: Record<string, unknown>) => (params ? `${key} ${Object.values(params).join(' ')}` : key),
  translateFn: (key: string) => key,
}));
vi.mock('@/env', () => ({ env: { VITE_SITE_BASE_DOMAIN: undefined } }));
vi.mock('@/hooks/api', () => ({
  useProject: () => ({ data: { slug: 'acme', config: { visibility: mocks.visibility } } }),
  useDomains: () => ({ data: mocks.domains }),
  useProjectAddons: () => ({ data: [mocks.addon], isPending: false, isError: false, isFetching: false, refetch: vi.fn() }),
  useUpdateProjectAddon: () => ({ mutateAsync: mocks.update, isPending: false }),
  useActivateProjectAddon: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeactivateProjectAddon: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock('@/hooks/api/domain-state', () => ({ pickLiveDomain: (domains: Array<{ domain: string }>) => domains[0] }));
vi.mock('@/hooks/use-project-admin-status', () => ({ useProjectAdminStatus: () => ({ status: 'admin', edit: 'edit' }) }));
vi.mock('@/hooks/api/errors', () => ({ friendlyErrorMessage: () => 'Could not save' }));
vi.mock('@tanstack/react-router', () => ({ useBlocker: () => undefined }));
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const helpPanel = (allowedOrigins: string[], revision = 0) =>
  ({
    id: 'help-panel',
    group: 'engagement',
    enabled: false,
    config: { allowedOrigins },
    revision,
    updatedAt: null,
    status: 'inactive',
    availability: { state: 'available', available: true },
  }) as unknown as ProjectAddon;

let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;
const show = async (addon: ProjectAddon) => {
  mocks.addon = addon;
  await act(async () =>
    root.render(
      <ConfigDirtyProvider report={() => undefined}>
        <AddonsSettings projectId="site-1" />
      </ConfigDirtyProvider>,
    ),
  );
};
const field = () => container.querySelector('textarea') as HTMLTextAreaElement;
const type = (text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(field(), text);
    field().dispatchEvent(new Event('input', { bubbles: true }));
    field().dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  });
const code = () => container.querySelector('pre')?.textContent;

beforeEach(() => {
  mocks.visibility = 'public';
  mocks.domains = [];
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

it('asks for a website first: the switch is off and there is no code yet', async () => {
  await show(helpPanel([]));
  expect(container.querySelector('[role="switch"]')?.hasAttribute('data-disabled')).toBe(true);
  expect(container.textContent).toContain('settings.addons.helpPanel.needsWebsite');
  expect(code()).toBeUndefined();
});

it('names the website that is wrong and saves nothing', async () => {
  await show(helpPanel([]));
  await type('https://app.example.com\napp.example.com/help');
  expect(container.textContent).toMatch(/settings\.addons\.helpPanel\.invalid .*app\.example\.com\/help/);
  await act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('common.save'))?.click());
  expect(mocks.update).not.toHaveBeenCalled();
});

it('saves the list, then offers the code for the site’s own address', async () => {
  mocks.update.mockImplementation(async () => helpPanel(['https://app.example.com', 'http://localhost:3000'], 1));
  await show(helpPanel([]));
  await type('https://app.example.com/\nhttp://localhost:3000');
  await act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('common.save'))?.click());
  expect(mocks.update).toHaveBeenCalledWith({
    addonId: 'help-panel',
    body: { config: { allowedOrigins: ['https://app.example.com/', 'http://localhost:3000'] }, expectedRevision: 0 },
  });
  await show(helpPanel(['https://app.example.com', 'http://localhost:3000'], 1));
  expect(container.querySelector('[role="switch"]')?.hasAttribute('data-disabled')).toBe(false);
  expect(code()).toBe(`<script src="${window.location.origin}/sites/site-1/embed.js" defer referrerpolicy="strict-origin"></script>`);
  expect(container.textContent).not.toContain('settings.addons.helpPanel.private');
});

it('uses the live custom domain, and says what a private site’s panel shows', async () => {
  mocks.domains = [{ domain: 'docs.acme.test' }];
  mocks.visibility = 'private';
  await show(helpPanel(['https://app.example.com']));
  expect(code()).toBe('<script src="https://docs.acme.test/embed.js" defer referrerpolicy="strict-origin"></script>');
  expect(container.textContent).toContain('settings.addons.helpPanel.private');
});
