import { queryOptions, skipToken } from '@tanstack/react-query';
import { getData } from '@/hooks/api/client-helpers';
import { api } from '@/services/api';
import type { ReaderCheck, ReaderCheckResults } from '../model/results';
import { readerCheckKeys } from './keys';

export const readerChecksQueryOptions = (projectId: string) =>
  queryOptions({
    queryKey: readerCheckKeys.list(projectId),
    queryFn: async () => getData<ReaderCheck[]>(await api.app.projects[':projectId']['reader-checks'].$get({ param: { projectId } }), 'questions'),
  });

/** Where every question lands, for the draft named by `stateHash`. */
export const readerCheckResultsQueryOptions = (projectId: string, stateHash: string | undefined) =>
  queryOptions({
    queryKey: readerCheckKeys.results(projectId, stateHash ?? ''),
    queryFn: stateHash
      ? async () =>
          getData<ReaderCheckResults>(
            await api.app.projects[':projectId']['reader-checks'].results.$get({ param: { projectId } }),
            'question results',
          )
      : skipToken,
    // A run is work for the server and its answer only changes with the draft
    // (a new hash), the questions or the live version, which all invalidate it.
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
