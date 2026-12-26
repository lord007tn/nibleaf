import type { ApproveChangeProposalBody, CreateChangeProposalBody, ReturnChangeProposalBody, UpdateChangeProposalBody } from '@nibleaf/validators';
import type { QueryClient } from '@tanstack/react-query';
import { mutateData } from '@/hooks/api/client-helpers';
import { queryKeys } from '@/hooks/api/query-keys';
import { useSessionMutation, useSessionQueryClient } from '@/integrations/tanstack-query/session-cache';
import { api } from '@/services/api';
import { proposalKeys } from './keys';

// Server-confirmed: the server can refuse each of these, and only it knows what
// a proposal shows next. Callers report the error where it happened.

type Receipt = { id: string };

const proposalsApi = api.app.projects[':projectId']['change-proposals'];

const refresh = (qc: QueryClient, projectId: string, id: string) => {
  void qc.invalidateQueries({ queryKey: proposalKeys.lists(projectId) });
  return qc.invalidateQueries({ queryKey: proposalKeys.detail(projectId, id) });
};

export const useCreateProposal = (projectId: string) => {
  const qc = useSessionQueryClient();
  return useSessionMutation({
    mutationFn: async (json: CreateChangeProposalBody) =>
      mutateData<Receipt>(await proposalsApi.$post({ param: { projectId }, json }), 'Could not send the proposal.'),
    onSuccess: ({ id }) => refresh(qc, projectId, id),
  });
};

export const useUpdateProposal = (projectId: string, id: string) => {
  const qc = useSessionQueryClient();
  return useSessionMutation({
    mutationFn: async (json: UpdateChangeProposalBody) =>
      mutateData<Receipt>(await proposalsApi[':id'].$patch({ param: { projectId, id }, json }), 'Could not send the proposal.'),
    onSuccess: () => refresh(qc, projectId, id),
  });
};

export const useCommentOnProposal = (projectId: string, id: string) => {
  const qc = useSessionQueryClient();
  return useSessionMutation({
    mutationFn: async (body: string) =>
      mutateData<Receipt>(await proposalsApi[':id'].comments.$post({ param: { projectId, id }, json: { body } }), 'Could not add the comment.'),
    onSuccess: () => refresh(qc, projectId, id),
  });
};

export const useWithdrawProposal = (projectId: string, id: string) => {
  const qc = useSessionQueryClient();
  return useSessionMutation({
    mutationFn: async () =>
      mutateData<Receipt>(await proposalsApi[':id'].withdraw.$post({ param: { projectId, id } }), 'Could not withdraw the proposal.'),
    onSuccess: () => refresh(qc, projectId, id),
  });
};

export const useReturnProposal = (projectId: string, id: string) => {
  const qc = useSessionQueryClient();
  return useSessionMutation({
    mutationFn: async (json: ReturnChangeProposalBody) =>
      mutateData<Receipt>(await proposalsApi[':id'].return.$post({ param: { projectId, id }, json }), 'Could not return the proposal.'),
    onSuccess: () => refresh(qc, projectId, id),
  });
};

export const useApproveProposal = (projectId: string, id: string) => {
  const qc = useSessionQueryClient();
  return useSessionMutation({
    mutationFn: async (json: ApproveChangeProposalBody) =>
      mutateData<Receipt>(await proposalsApi[':id'].approve.$post({ param: { projectId, id }, json }), 'Could not publish the change.'),
    onSuccess: () => {
      // Approving started a publish and changed the page's draft.
      void qc.invalidateQueries({ queryKey: queryKeys.deployments.all(projectId) });
      void qc.invalidateQueries({ queryKey: queryKeys.pages.allForProject(projectId) });
      return refresh(qc, projectId, id);
    },
  });
};
