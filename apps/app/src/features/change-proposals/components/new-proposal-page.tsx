import { EmptyState } from '@nibleaf/design-system/components/ui/empty-state';
import { PageContainer } from '@nibleaf/design-system/components/ui/page-container';
import { PageHeader } from '@nibleaf/design-system/components/ui/page-header';
import type { MessageKey } from '@nibleaf/i18n';
import { useT } from '@nibleaf/i18n/react';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams, useSearch } from '@tanstack/react-router';
import { FileDiff } from 'lucide-react';
import { QueryErrorState } from '@/components/query-error-state';
import { useProjectMembers } from '@/hooks/api';
import { ApiResponseError } from '@/hooks/api/client-helpers';
import { useSession } from '@/services/auth-client';
import { useCreateProposal } from '../api/mutations';
import { proposalBaseQueryOptions } from '../api/query-options';
import { approversFor } from '../model/proposals';
import { ProposalForm } from './proposal-form';
import { ProposalFormSkeleton } from './proposal-form-skeleton';

/** Propose a change to one published page. */
export default function NewProposalPage() {
  const { projectId } = useParams({ from: '/app/projects/$projectId/proposals/new' });
  const { pageId = '' } = useSearch({ from: '/app/projects/$projectId/proposals/new' });
  const t = useT();
  return (
    <PageContainer>
      <PageHeader title={t('proposals.propose')} />
      <NewProposal key={pageId} pageId={pageId} projectId={projectId} />
    </PageContainer>
  );
}

/** Why the page can't be proposed on; anything else means that it is not published. */
const REFUSED: Record<string, MessageKey> = {
  'page:too_large': 'proposals.tooLong',
  'proposal:page_deleted': 'proposals.pageDeleted',
};

function NewProposal({ projectId, pageId }: { projectId: string; pageId: string }) {
  const t = useT();
  const base = useQuery(proposalBaseQueryOptions(projectId, pageId));
  const members = useProjectMembers(projectId);
  const session = useSession();
  const create = useCreateProposal(projectId);

  if (base.error instanceof ApiResponseError && base.error.status < 500 && base.error.status !== 429) {
    return <EmptyState headingLevel={2} icon={<FileDiff />} title={t(REFUSED[base.error.code ?? ''] ?? 'proposals.notPublished')} />;
  }
  if (base.isError || (members.isError && !members.data)) {
    const retry = () => void Promise.all([base.isError ? base.refetch() : null, members.isError ? members.refetch() : null]);
    return <QueryErrorState onRetry={retry} retrying={base.isFetching || members.isFetching} />;
  }
  if (!(base.data && members.data && session.data)) return <ProposalFormSkeleton />;

  const { title, description, content, direction, languageCode } = base.data;
  const from = { title, description, content };
  return (
    <ProposalForm
      approvers={approversFor(members.data.members, session.data.user.id)}
      cancel={<Link params={{ projectId }} search={{ page: pageId }} to="/app/projects/$projectId/editor" />}
      direction={direction}
      initial={from}
      languageCode={languageCode}
      onSend={(values) => create.mutateAsync({ pageId, base: from, ...values })}
      projectId={projectId}
      withNote
    />
  );
}
