// @vitest-environment jsdom
// What ImportTab says before anything is sent: which repositories work, how much one import takes, and whether the
// site already has pages the import can change. Real messages and queries; only the HTTP calls are replaced.
import { translateFn } from '@nibleaf/i18n';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ locale: 'en' as 'en' | 'ar', changes: vi.fn(), mintlify: vi.fn() }));
// Not the real number: the page has to take it from the constant the importers enforce.
vi.mock('@nibleaf/shared/import-rehearsal', async (original) => ({
  ...(await original<typeof import('@nibleaf/shared/import-rehearsal')>()),
  MAX_IMPORT_FILES: 37,
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children?: ReactNode }) => <a href="#settings">{children}</a>,
}));
vi.mock('@nibleaf/i18n/react', async () => {
  const { translateFn: translate } = await vi.importActual<typeof import('@nibleaf/i18n')>('@nibleaf/i18n');
  const t = (key: Parameters<typeof translate>[0], variables?: Parameters<typeof translate>[1]) => translate(key, variables, mocks.locale);
  return { useT: () => t, useLocale: () => ({ t, locale: mocks.locale }) };
});
vi.mock('@/services/api', () => ({
  api: {
    app: {
      projects: {
        ':projectId': {
          deployments: { changes: { $get: mocks.changes } },
          settings: { import: { mintlify: { $post: mocks.mintlify } } },
        },
      },
    },
  },
}));

import { createQueryClient } from '@/integrations/tanstack-query/query-client';
import { ImportTab } from './import-tab';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const site = (hasRealContent: boolean) => mocks.changes.mockImplementation(async () => json({ data: { hasRealContent } }));
const EXISTING = 'This site already has pages that the import can change, so we recommend importing into a new site.';

let container: HTMLDivElement;
let root: Root;
let client: ReturnType<typeof createQueryClient>;

const settle = async () => {
  for (let tick = 0; tick < 4; tick += 1) await act(async () => new Promise((done) => setTimeout(done, 0)));
};
const press = async (element: HTMLElement | undefined) => {
  await act(async () => element?.click());
  await settle();
};
const button = (label: string) => [...container.querySelectorAll('button')].find((item) => item.textContent?.includes(label));
const open = async (source: 'mintlify' | 'gitbook' | 'ghost' | 'git') => {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <ImportTab projectId="site-a" />
      </QueryClientProvider>,
    ),
  );
  await settle();
  const label = translateFn(`settings.import.${source}.title`, undefined, mocks.locale);
  await press(
    [...container.querySelectorAll<HTMLElement>('[role="radio"]')].find(
      (item) => document.getElementById(item.getAttribute('aria-labelledby') ?? '')?.textContent?.trim() === label,
    ),
  );
};

beforeEach(() => {
  mocks.locale = 'en';
  mocks.changes.mockReset();
  mocks.mintlify.mockReset().mockImplementation(async () => json({ data: { imported: 3, updated: 0, skipped: 0, warnings: [] } }));
  site(false);
  client = createQueryClient();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('what the import page says before anything is typed', () => {
  it.each([
    ['mintlify', 'Private repositories can’t be imported yet. The limit is 37 pages and groups, across all languages and versions.'],
    ['gitbook', 'Private repositories can’t be imported yet. The limit is 37 pages and groups.'],
  ] as const)('says at the %s repository field what is accepted and how much', async (source, line) => {
    await open(source);
    const input = container.querySelector<HTMLInputElement>('#import-repo');
    expect(input?.value).toBe('');
    expect(container.querySelector('label[for="import-repo"]')?.textContent).toBe('Public GitHub repository');
    const hint = document.getElementById(input?.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toBe(line);
  });

  it('says at the Ghost file how many posts and pages it can hold, and which ones count', async () => {
    await open('ghost');
    expect(container.querySelector('#import-ghost-file-button')?.textContent).toContain(
      'up to 37 published public posts and pages. Members-only and paid content isn’t imported.',
    );
  });

  it('says which repositories the Git repository choice works with', async () => {
    await open('git');
    expect(container.textContent).toContain('Works with public and private GitHub repositories. Set it up in the Git settings.');
  });

  it('says it in Arabic', async () => {
    mocks.locale = 'ar';
    await open('mintlify');
    const hint = container.querySelector('#import-repo-hint')?.textContent;
    expect(hint).toContain('المستودعات الخاصة');
    expect(hint).toContain('37');
  });
});

describe('a site that already has pages', () => {
  it.each(['mintlify', 'gitbook', 'ghost'] as const)('recommends a new site before a %s import, without a new control', async (source) => {
    await open(source);
    const controls = container.querySelectorAll('button, input, [role="switch"]').length;
    expect(container.textContent).not.toContain(EXISTING);
    await act(async () => root.unmount());
    root = createRoot(container);
    client = createQueryClient();

    site(true);
    await open(source);
    expect(container.textContent).toContain(EXISTING);
    expect(container.querySelectorAll('button, input, [role="switch"]')).toHaveLength(controls);
  });

  it('stops saying it when a later check fails, and still lets people import', async () => {
    site(true);
    await open('mintlify');
    expect(container.textContent).toContain(EXISTING);

    mocks.changes.mockImplementation(async () => new Response('{}', { status: 403, headers: { 'content-type': 'application/json' } }));
    await act(async () => client.refetchQueries());
    await settle();
    expect(
      client
        .getQueryCache()
        .getAll()
        .map((query) => query.state.status),
    ).toContain('error');
    expect(container.textContent).not.toContain(EXISTING);
    expect([...container.querySelectorAll('button')].at(-1)?.disabled).toBe(false);
  });

  it('says nothing for the Git repository choice, which imports nothing here', async () => {
    site(true);
    await open('git');
    expect(container.textContent).not.toContain(EXISTING);
  });

  it('says it for the next import once the first one has filled a new site', async () => {
    await open('mintlify');
    await act(async () => {
      const input = container.querySelector<HTMLInputElement>('#import-repo');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'acme/docs');
      input?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    site(true);
    await press([...container.querySelectorAll('button')].at(-1));
    expect(mocks.mintlify).toHaveBeenCalledTimes(1);
    await press(button('Import another'));
    expect(container.textContent).toContain(EXISTING);
  });
});
