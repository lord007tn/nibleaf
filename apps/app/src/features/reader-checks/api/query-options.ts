import { queryOptions, skipToken } from '@tanstack/react-query';
import { getData } from '@/hooks/api/client-helpers';
import { api } from '@/services/api';
import { type ReaderCheck, type ReaderCheckResults, resultsStillTrue } from '../model/results';
import { readerCheckKeys } from './keys';

export const readerChecksQueryOptions = (projectId: string) =>
  queryOptions({
    queryKey: readerCheckKeys.list(projectId),
    queryFn: async () => getData<ReaderCheck[]>(await api.app.projects[':projectId']['reader-checks'].$get({ param: { projectId } }), 'questions'),
  });

/** Where every one of `checks` lands, for the draft named by `stateHash`. */
export const readerCheckResultsQueryOptions = (projectId: string, stateHash: string | undefined, checks: readonly ReaderCheck[]) =>
  queryOptions({
    queryKey: readerCheckKeys.results(projectId, stateHash ?? '', checks),
    queryFn: stateHash
      ? async () =>
          getData<ReaderCheckResults>(
            await api.app.projects[':projectId']['reader-checks'].results.$get({ param: { projectId }, query: { draft: stateHash } }),
            'question results',
          )
      : skipToken,
    // A run is work for the server and its answer only changes with the draft or
    // the questions (a new key), or with the live version, which resets it.
    staleTime: Number.POSITIVE_INFINITY,
    // After a question is saved, the others keep their results until the new run ends.
    placeholderData: (previous, query) =>
      previous && query && query.queryKey[3] === stateHash ? resultsStillTrue(previous, query.queryKey[4], checks) : undefined,
    retry: false,
  });
