/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useDeleteLanguage, useUpdateLanguage, useUpdatePage } from './mutations';
import { queryKeys } from './query-keys';
import { usePageTranslation, useTranslationOverview } from './translations';

const mocks = vi.hoisted(() => ({ overview: vi.fn(), page: vi.fn(), updateLanguage: vi.fn(), deleteLanguage: vi.fn(), updatePage: vi.fn() }));
vi.mock('@/services/api', () => ({
  api: {
    app: {
      projects: {
        ':projectId': {
          languages: { 'translation-status': { $get: mocks.overview }, ':id': { $patch: mocks.updateLanguage, $delete: mocks.deleteLanguage } },
          pages: { ':id': { $patch: mocks.updatePage, translation: { $get: mocks.page } } },
        },
      },
    },
  },
}));
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const ok = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200, headers: { 'content-type': 'application/json' } });
const page = { id: 'page', title: 'دليل', slug: 'guide', translationKey: 'guide', content: 'نص', updatedAt: '2026-12-01T00:00:00.000Z' };
let root: Root;
let container: HTMLElement;
let client: QueryClient;
let hooks: {
  updateLanguage: ReturnType<typeof useUpdateLanguage>;
  deleteLanguage: ReturnType<typeof useDeleteLanguage>;
  updatePage: ReturnType<typeof useUpdatePage>;
};
function Probe() {
  useTranslationOverview('project');
  usePageTranslation('project', 'page');
  hooks = { updateLanguage: useUpdateLanguage('project'), deleteLanguage: useDeleteLanguage('project'), updatePage: useUpdatePage('project') };
  return null;
}
/** How often the list on Languages and the open page's status were read again. */
const refetched = () => [mocks.overview.mock.calls.length - 1, mocks.page.mock.calls.length - 1];
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.overview.mockImplementation(async () => ok({ languages: [], items: [], total: 0 }));
  mocks.page.mockImplementation(async () => ok({ state: 'unlinked', source: null, review: null }));
  mocks.updateLanguage.mockImplementation(async () => ok({ id: 'ar' }));
  mocks.deleteLanguage.mockImplementation(async () => ok({ id: 'ar' }));
  mocks.updatePage.mockImplementation(async ({ json }: { json: object }) =>
    ok({ ...page, ...json, updatedAt: '2026-12-02T00:00:00.000Z', addressChanged: 'slug' in json }),
  );
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  client.setQueryData(queryKeys.pages.detail('project', 'page'), page);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    ),
  );
  await settle();
  expect(refetched()).toEqual([0, 0]);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  container.remove();
});

it('reads the translation statuses again after a new default language', async () => {
  await act(async () => hooks.updateLanguage.mutateAsync({ id: 'ar', body: { isDefault: true } }));
  await settle();
  expect(refetched()).toEqual([1, 1]);
});

it('reads the translation statuses again after a language is deleted', async () => {
  await act(async () => hooks.deleteLanguage.mutateAsync('ar'));
  await settle();
  expect(refetched()).toEqual([1, 1]);
});

it.each([
  ['a new translation key', { translationKey: 'setup' }],
  ['a removed translation key', { translationKey: null }],
  ['a new address', { slug: 'setup' }],
])('reads the translation statuses again after %s', async (_name, body) => {
  await act(async () => hooks.updatePage.mutateAsync({ pageId: 'page', body }));
  await settle();
  expect(refetched()).toEqual([1, 1]);
});

it.each([
  ['an autosave', { title: 'دليل', content: 'نص جديد' }],
  ['settings saved with the same translation key', { hidden: true, translationKey: 'guide' }],
])('does not read them again after %s', async (_name, body) => {
  await act(async () => hooks.updatePage.mutateAsync({ pageId: 'page', body }));
  await settle();
  expect(refetched()).toEqual([0, 0]);
});
