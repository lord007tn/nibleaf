// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

vi.mock('@/env', () => ({ env: {} }));
vi.mock('@/services/api', () => ({
  api: { app: { projects: { ':id': { $patch: async () => Response.json({ data: { id: 'site-1' } }) } } } },
}));

import { useUpdateProjectConfig } from './mutations';
import { queryKeys } from './query-keys';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

it('has the overview read its problems again after a setting that decides them changed, on that site only', async () => {
  const client = new QueryClient();
  for (const site of ['site-1', 'site-2']) client.setQueryData(queryKeys.readerProblems.all(site), { problems: [] });
  const Save = () => {
    const update = useUpdateProjectConfig('site-1');
    return (
      <button onClick={() => update.mutate({ config: { analytics: { storePublicSearchTerms: true } } })} type="button">
        Save
      </button>
    );
  };
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Save />
      </QueryClientProvider>,
    ),
  );
  await act(async () => container.querySelector('button')?.click());
  await vi.waitFor(() => expect(client.getQueryState(queryKeys.readerProblems.all('site-1'))?.isInvalidated).toBe(true));
  expect(client.getQueryState(queryKeys.readerProblems.all('site-2'))?.isInvalidated).toBe(false);
  await act(async () => root.unmount());
});
