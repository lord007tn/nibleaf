import type { ReaderProblemsResult } from '@nibleaf/validators';
import { queryOptions } from '@tanstack/react-query';
import { getData } from '@/hooks/api/client-helpers';
import { queryKeys } from '@/hooks/api/query-keys';
import { api } from '@/services/api';

// Imported by the overview's route loader: no i18n or components here (apps/app/DATA_LOADING.md).
export const readerProblemsQueryOptions = (projectId: string) =>
  queryOptions({
    queryKey: queryKeys.readerProblems.all(projectId),
    queryFn: async () =>
      getData<ReaderProblemsResult>(await api.app.projects[':projectId']['reader-problems'].$get({ param: { projectId } }), 'reader problems'),
    // Reads 30 days of reader activity, which a few minutes don't change.
    staleTime: 5 * 60_000,
  });
