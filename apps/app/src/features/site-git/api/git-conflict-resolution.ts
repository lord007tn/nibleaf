import type { GitConflictBatchBody } from '@nibleaf/validators';
import { type MutationKey, useIsMutating, useMutationState } from '@tanstack/react-query';
import { ApiResponseError, mutateData } from '@/hooks/api/client-helpers';
import { queryKeys } from '@/hooks/api/query-keys';
import { useSessionMutation as useMutation, useSessionQueryClient as useQueryClient } from '@/integrations/tanstack-query/session-cache';
import { api } from '@/services/api';
import { type GitConflictResolutionRequest, isGitConflictResolutionFor } from '../model/git-conflict-resolution';

// A fixed key: a key built from the rendered site or conflict would be rewritten on a pending request by a later
// render. Each request's own variables say which site and conflict it is for.
const GIT_CONFLICT_RESOLUTION_KEY: MutationKey = ['site-git', 'conflict-resolution'];

const sendResolution = async ({ projectId, conflictId, body }: GitConflictResolutionRequest) =>
  mutateData(
    await api.app.projects[':projectId'].git.conflicts[':conflictId'].resolve.$post({ param: { projectId, conflictId }, json: body }),
    'Could not resolve the conflict.',
  );

/**
 * Resolves one conflict of a site's two-way sync: the request's body, for the
 * request's site and conflict. A success refreshes that site's Git workflow
 * status, whatever the page shows by then, and settles only after that read
 * (the resolved conflict leaves the list then). Refresh a checklist after failure too: the last answer can commit before the queue fails.
 * Not retried.
 *
 * `pending` and `isPending()` say whether a resolution of this site's conflict
 * is in flight, from any instance: `pending` for rendering, `isPending()` for a
 * press, which reads the cache in the same tick, before any render.
 */
export function useGitConflictResolution(projectId: string, conflictId: string, operationId?: string) {
  const queryClient = useQueryClient();
  const { mutateAsync } = useMutation({
    mutationKey: GIT_CONFLICT_RESOLUTION_KEY,
    mutationFn: sendResolution,
    onError: (_error, request) =>
      request.operationId ? queryClient.invalidateQueries({ queryKey: queryKeys.gitWorkflow.detail(request.projectId) }) : undefined,
    onSuccess: (_conflict, { projectId }) => queryClient.invalidateQueries({ queryKey: queryKeys.gitWorkflow.detail(projectId) }),
  });
  const filters = {
    mutationKey: GIT_CONFLICT_RESOLUTION_KEY,
    predicate: ({ state }: { state: { variables: unknown } }) =>
      operationId ? sameOperation(state.variables, projectId, operationId) : isGitConflictResolutionFor(state.variables, projectId, conflictId),
  };
  const pending = useIsMutating(filters) > 0;
  return { pending, isPending: () => queryClient.isMutating(filters) > 0, send: mutateAsync };
}

type OperationRequest = { projectId: string; operationId: string; answer?: Omit<GitConflictBatchBody, 'operationId'> };

function sameOperation(variables: unknown, projectId: string, operationId: string) {
  const request = variables as Partial<OperationRequest> | undefined;
  return request?.projectId === projectId && request.operationId === operationId;
}

async function sendOperation({ projectId, operationId, answer }: OperationRequest) {
  const git = api.app.projects[':projectId'].git;
  if (answer) {
    await mutateData(await git.conflicts.resolve.$post({ param: { projectId }, json: { ...answer, operationId } }), 'Could not resolve conflicts.');
  } else {
    await mutateData(await git.operations[':operationId'].retry.$post({ param: { projectId, operationId } }), 'Could not retry sync.');
  }
}

export function useConflictOperation(projectId: string, operationId: string) {
  const client = useQueryClient();
  const filters = {
    mutationKey: GIT_CONFLICT_RESOLUTION_KEY,
    predicate: ({ state }: { state: { variables: unknown } }) => sameOperation(state.variables, projectId, operationId),
  };
  // The final answer can also come from a single card that disappears on readback.
  const last = useMutationState({
    filters,
    select: ({ state }) => (state.error instanceof ApiResponseError && state.error.status === 409 ? 'conflict' : state.status),
  }).at(-1);
  const { mutate, error, reset } = useMutation({
    mutationKey: GIT_CONFLICT_RESOLUTION_KEY,
    mutationFn: sendOperation,
    retry: false,
    onSettled: (_data, _error, request) => client.invalidateQueries({ queryKey: queryKeys.gitWorkflow.detail(request.projectId) }),
  });
  return {
    pending: last === 'pending',
    failed: last === 'error',
    error,
    reset,
    send: (answer?: OperationRequest['answer']) => {
      if (!client.isMutating(filters)) mutate({ projectId, operationId, answer });
    },
  };
}
