import { useT } from '@nibleaf/i18n/react';
import type { ReaderProblem, ReaderProblemsResult } from '@nibleaf/validators';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { friendlyErrorMessage } from '@/hooks/api';
import { ApiResponseError, mutateData } from '@/hooks/api/client-helpers';
import { queryKeys } from '@/hooks/api/query-keys';
import { api } from '@/services/api';
import { readerProblemsQueryOptions } from './query-options';

export const useReaderProblems = (projectId: string, enabled: boolean) => useQuery({ ...readerProblemsQueryOptions(projectId), enabled });

/** Dismiss and Undo share a key, so the list is read again once, after the last of them. */
const dismissalKey = (projectId: string) => ['reader-problem-dismissal', projectId] as const;

function useRefreshProblems(projectId: string) {
  const client = useQueryClient();
  return () =>
    client.isMutating({ mutationKey: dismissalKey(projectId) }) > 1
      ? undefined
      : client.invalidateQueries({ queryKey: queryKeys.readerProblems.all(projectId) });
}

/**
 * Dismisses a problem for the whole team. The row goes at once and comes back
 * if the request fails. Several can be dismissed before the first one answers,
 * so a failure puts back only its own row, never an older copy of the list.
 */
export function useDismissReaderProblem(projectId: string, onDismissed: (problem: ReaderProblem) => void) {
  const client = useQueryClient();
  const t = useT();
  const refresh = useRefreshProblems(projectId);
  const { queryKey } = readerProblemsQueryOptions(projectId);
  const setProblems = (update: (problems: ReaderProblem[]) => ReaderProblem[]) =>
    client.setQueryData<ReaderProblemsResult>(queryKey, (result) => result && { ...result, problems: update(result.problems) });
  return useMutation({
    mutationKey: dismissalKey(projectId),
    mutationFn: async ({ signals }: ReaderProblem) =>
      mutateData(
        await api.app.projects[':projectId']['reader-problems'].dismissals.$post({ param: { projectId }, json: { signals } }),
        'Could not dismiss the reader problem.',
      ),
    onMutate: async (problem) => {
      await client.cancelQueries({ queryKey });
      const index = client.getQueryData(queryKey)?.problems.findIndex(({ id }) => id === problem.id) ?? -1;
      setProblems((problems) => problems.filter(({ id }) => id !== problem.id));
      return { index };
    },
    // Here, not on the call: a call's own callbacks are dropped when another one follows it.
    onSuccess: (_data, problem) => onDismissed(problem),
    onError: (_error, problem, context) => {
      if (!context || context.index < 0) return;
      setProblems((problems) => (problems.some(({ id }) => id === problem.id) ? problems : problems.toSpliced(context.index, 0, problem)));
    },
    onSettled: refresh,
    meta: {
      errorMessage: (error) =>
        // The one conflict here is the limit on dismissals, which trying again doesn't change.
        error instanceof ApiResponseError && error.status === 409
          ? t('overview.attention.dismissLimit')
          : friendlyErrorMessage(t, error, 'overview.attention.dismissFailed'),
    },
  });
}

/** Undo of a dismissal: the problem is listed again for everyone. */
export function useRestoreReaderProblem(projectId: string) {
  const t = useT();
  return useMutation({
    mutationKey: dismissalKey(projectId),
    mutationFn: async ({ signals }: ReaderProblem) =>
      mutateData(
        await api.app.projects[':projectId']['reader-problems'].dismissals.undo.$post({ param: { projectId }, json: { signals } }),
        'Could not restore the reader problem.',
      ),
    onSettled: useRefreshProblems(projectId),
    meta: { errorMessage: (error) => friendlyErrorMessage(t, error, 'overview.attention.undoFailed') },
  });
}
