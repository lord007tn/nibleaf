import type {
  CreateAudienceBody,
  EmergencyRestoreBody,
  InviteReaderBody,
  InviteReadersBody,
  JwtAccessConfigBody,
  ProjectAccessModeBody,
  ReaderAccessRequestsSettingBody,
  ReaderEmailDomainsBody,
} from '@nibleaf/validators';
import { useQuery } from '@tanstack/react-query';
import { useSessionMutation as useMutation, useSessionQueryClient as useQueryClient } from '@/integrations/tanstack-query/session-cache';
import { api } from '@/services/api';
import { mutateData } from './client-helpers';
import { queryKeys } from './query-keys';
import { readerAccessQueryOptions } from './query-options';

export interface ReaderAccessData {
  accessMode: 'PUBLIC' | 'WORKSPACE' | 'READERS';
  /** Addresses at these domains can sign in to an Invited readers site without an invitation. */
  readerEmailDomains: string[];
  /** The sign-in screen lets people without access ask for it. */
  readerAccessRequests: boolean;
  /** Pending requests, newest first. */
  accessRequests: Array<{ id: string; email: string; name: string | null; note: string | null; createdAt: string }>;
  readers: Array<{
    id: string;
    email: string | null;
    name: string | null;
    invitationDeliveryFailed?: boolean;
    /** INVITED, ACTIVE or REVOKED. */
    status: string;
    createdAt: string;
    activatedAt: string | null;
    revokedAt: string | null;
    lastSeenAt: string | null;
    audiences: Array<{ audience: { id: string; name: string } }>;
    _count: { sessions: number };
  }>;
  audiences: Array<{
    id: string;
    name: string;
    grants: Array<{ pageId: string | null }>;
    _count: { readers: number };
  }>;
  jwt: {
    enabled: boolean;
    issuer: string;
    audience: string;
    jwksUrl: string | null;
    publicJwks: unknown;
    groupsClaim: string;
    claimMapping: unknown;
    sessionTtlMinutes: number;
    maxTokenAgeSeconds: number;
    clockToleranceSecs: number;
  } | null;
  audit: Array<{ id: string; action: string; createdAt: string; metadata?: unknown }>;
  /** The latest emergency revocation that still has readers to restore, and how many. */
  restorableEmergency: { id: string; createdAt: string; readers: number } | null;
}

export const useReaderAccess = (projectId: string) => useQuery(readerAccessQueryOptions(projectId));

const useReaderAccessMutation = <TVariables, TResult>(projectId: string, mutationFn: (variables: TVariables) => Promise<TResult>) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.readerAccess.detail(projectId) }),
  });
};

export const useUpdateReaderAccessMode = (projectId: string) =>
  useReaderAccessMutation(projectId, async (json: ProjectAccessModeBody) =>
    mutateData(
      await api.app.projects[':projectId']['reader-access'].mode.$put({ param: { projectId }, json }),
      'Could not update the reader access mode.',
    ),
  );

export const useCreateReaderAudience = (projectId: string) =>
  useReaderAccessMutation(projectId, async (json: CreateAudienceBody) =>
    mutateData(
      await api.app.projects[':projectId']['reader-access'].audiences.$post({ param: { projectId }, json }),
      'Could not create the reader audience.',
    ),
  );

export const useDeleteReaderAudience = (projectId: string) =>
  useReaderAccessMutation(projectId, async (audienceId: string) =>
    mutateData(
      await api.app.projects[':projectId']['reader-access'].audiences[':audienceId'].$delete({ param: { projectId, audienceId } }),
      'Could not delete the reader audience.',
    ),
  );

export const useInviteReader = (projectId: string) =>
  useReaderAccessMutation(projectId, async (json: InviteReaderBody) =>
    mutateData(
      await api.app.projects[':projectId']['reader-access'].readers.invite.$post({ param: { projectId }, json }),
      'Could not invite the reader.',
    ),
  );

export const useInviteReaders = (projectId: string) =>
  useReaderAccessMutation(projectId, async (json: InviteReadersBody) =>
    mutateData(
      await api.app.projects[':projectId']['reader-access'].readers['invite-bulk'].$post({ param: { projectId }, json }),
      'Could not invite the readers.',
    ),
  );

export const useResendReaderInvitation = (projectId: string) =>
  useReaderAccessMutation(projectId, async (readerId: string) =>
    mutateData(
      await api.app.projects[':projectId']['reader-access'].readers[':readerId'].resend.$post({ param: { projectId, readerId } }),
      'Could not resend the invitation.',
    ),
  );

export const useUpdateReaderEmailDomains = (projectId: string) =>
  useReaderAccessMutation(projectId, async (json: ReaderEmailDomainsBody) =>
    mutateData(
      await api.app.projects[':projectId']['reader-access'].domains.$put({ param: { projectId }, json }),
      'Could not save the allowed email domains.',
    ),
  );

export const useUpdateReaderAccessRequests = (projectId: string) =>
  useReaderAccessMutation(projectId, async (json: ReaderAccessRequestsSettingBody) =>
    mutateData(
      await api.app.projects[':projectId']['reader-access']['requests-setting'].$put({ param: { projectId }, json }),
      'Could not change access requests.',
    ),
  );

export const useApproveAccessRequest = (projectId: string) =>
  useReaderAccessMutation(projectId, async (requestId: string) =>
    mutateData(
      await api.app.projects[':projectId']['reader-access'].requests[':requestId'].approve.$post({ param: { projectId, requestId } }),
      'Could not approve the request.',
    ),
  );

export const useDeclineAccessRequest = (projectId: string) =>
  useReaderAccessMutation(projectId, async (requestId: string) =>
    mutateData(
      await api.app.projects[':projectId']['reader-access'].requests[':requestId'].decline.$post({ param: { projectId, requestId } }),
      'Could not decline the request.',
    ),
  );

export const useRevokeReader = (projectId: string) =>
  useReaderAccessMutation(projectId, async (readerId: string) =>
    mutateData(
      await api.app.projects[':projectId']['reader-access'].readers[':readerId'].revoke.$post({ param: { projectId, readerId } }),
      'Could not revoke the reader.',
    ),
  );

export const useRestoreReader = (projectId: string) =>
  useReaderAccessMutation(projectId, async (readerId: string) =>
    mutateData(
      await api.app.projects[':projectId']['reader-access'].readers[':readerId'].restore.$post({ param: { projectId, readerId } }),
      'Could not restore the reader.',
    ),
  );

export const useUpdateReaderJwt = (projectId: string) =>
  useReaderAccessMutation(projectId, async (json: JwtAccessConfigBody) =>
    mutateData(
      await api.app.projects[':projectId']['reader-access'].jwt.$put({ param: { projectId }, json }),
      'Could not update the reader JWT configuration.',
    ),
  );

export const useUnlinkPortalSubject = (projectId: string) =>
  useReaderAccessMutation(projectId, async ({ readerId, token }: { readerId: string; token: string }) =>
    mutateData(
      await api.app.projects[':projectId']['reader-access'].readers[':readerId']['unlink-subject'].$post({
        param: { projectId, readerId },
        json: { token },
      }),
      'Could not unlink portal subject.',
    ),
  );

export const useTestReaderJwt = (projectId: string) =>
  useMutation({
    mutationFn: async (token: string) =>
      mutateData(
        await api.app.projects[':projectId']['reader-access'].jwt.test.$post({ param: { projectId }, json: { token } }),
        'Could not validate the reader JWT.',
      ),
  });

export const useEmergencyRevokeReaderAccess = (projectId: string) =>
  useReaderAccessMutation(projectId, async (_: undefined) =>
    mutateData(
      await api.app.projects[':projectId']['reader-access']['emergency-revoke'].$post({ param: { projectId } }),
      'Could not revoke reader access.',
    ),
  );

export const useRestoreEmergencyRevokedReaders = (projectId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (json: EmergencyRestoreBody) =>
      mutateData(
        await api.app.projects[':projectId']['reader-access']['emergency-restore'].$post({ param: { projectId }, json }),
        'Could not restore the readers.',
      ),
    // A refusal means what was reviewed is out of date, so it is read again too.
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.readerAccess.detail(projectId) }),
  });
};
