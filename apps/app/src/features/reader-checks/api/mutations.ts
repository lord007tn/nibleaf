import type { CreateReaderCheckBody, UpdateReaderCheckBody } from '@nibleaf/validators';
import type { QueryClient } from '@tanstack/react-query';
import { mutateData } from '@/hooks/api/client-helpers';
import { useSessionMutation, useSessionQueryClient } from '@/integrations/tanstack-query/session-cache';
import { api } from '@/services/api';
import type { ReaderCheck, ReaderCheckResults } from '../model/results';
import { readerCheckKeys } from './keys';

// Server-confirmed: the server sets ids and can refuse a duplicate or a 51st
// question. Callers report the error where it happened.

const refresh = (qc: QueryClient, projectId: string) =>
  Promise.all([
    qc.invalidateQueries({ queryKey: readerCheckKeys.list(projectId) }),
    qc.invalidateQueries({ queryKey: readerCheckKeys.allResults(projectId) }),
  ]);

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
      // The old result answers the old question: show none until the new run ends.
      qc.setQueriesData<ReaderCheckResults>({ queryKey: readerCheckKeys.allResults(projectId) }, (run) =>
        run?.status === 'ready' ? { ...run, results: run.results.filter((result) => result.id !== saved.id) } : run,
      );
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
    // The other questions' results still hold, so no new run is needed.
    onSuccess: ({ id }) => {
      qc.setQueryData<ReaderCheck[]>(readerCheckKeys.list(projectId), (list) => list?.filter((check) => check.id !== id));
      void qc.invalidateQueries({ queryKey: readerCheckKeys.list(projectId) });
    },
  });
};
