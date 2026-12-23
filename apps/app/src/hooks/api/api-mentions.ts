import type { ApiMentionsBody } from '@nibleaf/validators';
import { useSessionMutation, useSessionQueryClient } from '@/integrations/tanstack-query/session-cache';
import { api } from '@/services/api';
import { mutateData } from './client-helpers';
import { queryKeys } from './query-keys';

/**
 * Marks page mentions of outdated API names as intentional for the whole site,
 * or shows them again (all of them without `items`). Server-confirmed: it
 * settles once the publish checks have been read again. Callers report errors.
 */
export const useMarkApiMentions = (projectId: string) => {
  const qc = useSessionQueryClient();
  return useSessionMutation({
    mutationFn: async ({ intentional, items }: { intentional: boolean; items?: ApiMentionsBody['items'] }) => {
      const { mentions } = api.app.projects[':projectId'].openapi;
      const param = { projectId };
      return mutateData<{ count: number }>(
        intentional && items
          ? await mentions.dismiss.$post({ param, json: { items } })
          : await mentions.restore.$post({ param, json: items ? { items } : {} }),
        'Could not save the mentions.',
      );
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.deployments.changes(projectId) }),
  });
};
