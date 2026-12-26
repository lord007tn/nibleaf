import type { ImportRehearsal } from '@nibleaf/shared/import-rehearsal';
import { type MutationKey, useIsMutating } from '@tanstack/react-query';
import { mutateData } from '@/hooks/api/client-helpers';
import { useSessionMutation as useMutation, useSessionQueryClient as useQueryClient } from '@/integrations/tanstack-query/session-cache';
import { api } from '@/services/api';
import { type GitbookImportRequest, isRepositoryImportFor } from '../model/repository-import';

const REPOSITORY_REHEARSAL_KEY: MutationKey = ['site-import', 'rehearsal'];

/**
 * Previews a GitBook import. It changes nothing on the site, so it refreshes
 * nothing, and it is not retried. `pending` and `isPending()` say whether a
 * preview for `projectId` is in flight, as in `useRepositoryImport`.
 */
export function useRepositoryRehearsal(projectId: string) {
  const queryClient = useQueryClient();
  const { mutateAsync } = useMutation({
    mutationKey: REPOSITORY_REHEARSAL_KEY,
    mutationFn: async ({ projectId, body }: GitbookImportRequest): Promise<ImportRehearsal> =>
      mutateData(
        await api.app.projects[':projectId'].settings.import.gitbook.rehearsal.$post({ param: { projectId }, json: body }),
        'Could not preview the import.',
      ),
  });
  const filters = {
    mutationKey: REPOSITORY_REHEARSAL_KEY,
    predicate: ({ state }: { state: { variables: unknown } }) => isRepositoryImportFor(state.variables, projectId),
  };
  const pending = useIsMutating(filters) > 0;
  return { pending, isPending: () => queryClient.isMutating(filters) > 0, send: mutateAsync };
}
