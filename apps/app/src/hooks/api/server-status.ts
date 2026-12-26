import { type QueryClient, queryOptions } from '@tanstack/react-query';
import { prefetchRouteData } from '@/integrations/tanstack-query/query-client';
import { api } from '@/services/api';
import { getData } from './client-helpers';
import { switcherQueryOptions } from './organization-query-options';

/*
 * Server status, for server admins only (account settings). Loader-safe like
 * ./query-options: no i18n and no components.
 */

const fetchServerStatus = async () => getData(await api.admin['server-status'].$get(), 'server status');
const fetchReleaseCheck = async () => getData(await api.admin['release-check'].$get(), 'release check');
export type ServerStatus = Awaited<ReturnType<typeof fetchServerStatus>>;
export type ReleaseCheck = Awaited<ReturnType<typeof fetchReleaseCheck>>;

export const serverStatusQueryOptions = () =>
  queryOptions({
    queryKey: ['server-status'] as const,
    queryFn: fetchServerStatus,
    // Opening the page must show how the server is now. This only covers the
    // moment between the loader's prefetch and the page mounting.
    staleTime: 5000,
  });

/** Separate from the status, so a slow answer from GitHub never delays it. */
export const releaseCheckQueryOptions = () =>
  queryOptions({
    queryKey: ['server-status', 'release'] as const,
    queryFn: fetchReleaseCheck,
    // The server keeps the answer for hours, and a failure is not worth repeating.
    staleTime: 60 * 60_000,
    retry: false,
  });

/** Prefetch both once the person is known to be a server admin; nobody else sends either request. */
export const prefetchServerStatus = async (queryClient: QueryClient): Promise<void> => {
  if (typeof window === 'undefined') return;
  const switcher = await queryClient.ensureQueryData(switcherQueryOptions()).catch(() => null);
  if (!switcher?.platformAdmin) return;
  prefetchRouteData(queryClient, serverStatusQueryOptions());
  prefetchRouteData(queryClient, releaseCheckQueryOptions());
};
