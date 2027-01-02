import type { MdxWarning } from '@nibleaf/shared/docusaurus';
import { useQuery } from '@tanstack/react-query';
import { useSessionMutation as useMutation, useSessionQueryClient as useQueryClient } from '@/integrations/tanstack-query/session-cache';
import { api } from '@/services/api';
import { mutateData } from './client-helpers';
import { queryKeys } from './query-keys';
import { gitWorkflowQueryOptions } from './query-options';

export interface GitConflict {
  id: string;
  path: string;
  status: string;
  baseContent: string | null;
  oursContent: string | null;
  theirsContent: string | null;
}

export interface GitOperation {
  id: string;
  kind: string;
  status: string;
  commitMessage: string | null;
  /** `page`: whether the file is a page; absent from an operation a server older than #1105 ran.
   *  `address`: the page's, when it isn't the file's own or its earlier text is not in its history (`withoutHistory`). */
  changedFiles: Array<{
    path: string;
    status: string;
    page?: boolean;
    address?: string;
    withoutHistory?: boolean;
    warnings?: MdxWarning[];
    hidden?: boolean;
    noindex?: boolean;
    unreadable?: boolean;
    restrictionRemoved?: boolean;
    publicRepository?: boolean;
  }> | null;
  pullRequestNo: number | null;
  pullRequestUrl: string | null;
  error: string | null;
  createdAt: string;
  conflicts: GitConflict[];
  conflictBatch?: { revision: string; eligibleIds: string[]; eligibleCount: number } | null;
  headBranch?: string;
  request?: { sourceRef?: string } | null;
}

export interface GitWorkflowStatus {
  id: string;
  repository: string;
  baseBranch: string;
  headBranch: string;
  contentPath: string;
  /** The Nibleaf branch and language the connection syncs; null for the site's default. */
  importBranchId: string | null;
  importLanguageId: string | null;
  /** Moves on with every connection save (#876): the connection form sends the one it shows. Absent from a server older than it. */
  settingsRevision?: number;
  credentialConfigured: boolean;
  webhookConfigured: boolean;
  lastSyncStatus: string;
  lastSyncError: string | null;
  lastSyncedAt: string | null;
  operations: GitOperation[];
  pullRequests: Array<{
    id: string;
    number: number;
    url: string;
    title: string;
    draft: boolean;
    state: string;
    previews: Array<{ id: string; status: string; url: string | null; error: string | null }>;
  }>;
  files: Array<{ path: string }>;
}

/** Repository connection and recent operations. Polls while an operation is queued or running. */
export const useGitWorkflow = (projectId: string) =>
  useQuery({
    ...gitWorkflowQueryOptions(projectId),
    refetchInterval: (query) =>
      query.state.data?.operations.some((operation) => operation.status === 'QUEUED' || operation.status === 'RUNNING') ? 2500 : false,
  });

const useGitWorkflowMutation = <TVariables, TResult>(projectId: string, mutationFn: (variables: TVariables) => Promise<TResult>) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.gitWorkflow.detail(projectId) }),
  });
};

export const useDisconnectGitWorkflow = (projectId: string) =>
  useGitWorkflowMutation(projectId, async (_: undefined) =>
    mutateData(await api.app.projects[':projectId'].git.connection.$delete({ param: { projectId } }), 'Could not disconnect the repository.'),
  );
