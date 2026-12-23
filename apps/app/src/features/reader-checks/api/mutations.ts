import type { CreateReaderCheckBody, UpdateReaderCheckBody } from '@nibleaf/validators';
import { hashKey, type QueryClient } from '@tanstack/react-query';
import { mutateData } from '@/hooks/api/client-helpers';
import { useSessionMutation, useSessionQueryClient } from '@/integrations/tanstack-query/session-cache';
import { api } from '@/services/api';
import type { ReaderCheck, ReaderCheckResults } from '../model/results';
import { readerCheckKeys } from './keys';

// Server-confirmed: the server sets ids and can refuse a duplicate or a 51st
// question. Callers report the error where it happened.

// Results are cached for the exact questions they answer, so a saved question
// starts a new run by itself.
const refresh = (qc: QueryClient, projectId: string) => qc.invalidateQueries({ queryKey: readerCheckKeys.list(projectId) });

const putInList = (qc: QueryClient, projectId: string, saved: ReaderCheck) =>
  qc.setQueryData<ReaderCheck[]>(readerCheckKeys.list(projectId), (list) =>
    list?.some((check) => check.id === saved.id) ? list.map((check) => (check.id === saved.id ? saved : check)) : [...(list ?? []), saved],
  );

export const useCreateReaderCheck = (projectId: string) => {
  const qc = useSessionQueryClient();
  return useSessionMutation({
    mutationFn: async (body: CreateReaderCheckBody) =>
      mutateData<ReaderCheck>(
        await api.app.projects[':projectId']['reader-checks'].$post({ param: { projectId }, json: body }),
        'Could not save the question.',
      ),
    onSuccess: (saved) => {
      putInList(qc, projectId, saved);
      void refresh(qc, projectId);
    },
  });
};

export const useUpdateReaderCheck = (projectId: string) => {
  const qc = useSessionQueryClient();
  return useSessionMutation({
    mutationFn: async ({ id, ...body }: UpdateReaderCheckBody & { id: string }) =>
      mutateData<ReaderCheck>(
        await api.app.projects[':projectId']['reader-checks'][':id'].$patch({ param: { projectId, id }, json: body }),
        'Could not save the question.',
      ),
    onSuccess: (saved) => {
      putInList(qc, projectId, saved);
      void refresh(qc, projectId);
    },
  });
};

export const useDeleteReaderCheck = (projectId: string) => {
  const qc = useSessionQueryClient();
  return useSessionMutation({
    mutationFn: async (id: string) =>
      mutateData<{ id: string }>(
        await api.app.projects[':projectId']['reader-checks'][':id'].$delete({ param: { projectId, id } }),
        'Could not delete the question.',
      ),
    onSuccess: ({ id }) => {
      const before = qc.getQueryData<ReaderCheck[]>(readerCheckKeys.list(projectId)) ?? [];
      const after = before.filter((check) => check.id !== id);
      // The other questions' results still hold: keep them for the shorter list, so no new run is needed.
      for (const [key, run] of qc.getQueriesData<ReaderCheckResults>({ queryKey: readerCheckKeys.allResults(projectId) })) {
        const [, , , stateHash, checks] = key as ReturnType<typeof readerCheckKeys.results>;
        if (run && hashKey([checks]) === hashKey([before])) qc.setQueryData(readerCheckKeys.results(projectId, stateHash, after), run);
      }
      qc.setQueryData(readerCheckKeys.list(projectId), after);
      void refresh(qc, projectId);
    },
  });
};
