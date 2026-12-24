import { EmptyState } from '@nibleaf/design-system/components/ui/empty-state';
import { PageContainer } from '@nibleaf/design-system/components/ui/page-container';
import { PageHeader } from '@nibleaf/design-system/components/ui/page-header';
import { Skeleton } from '@nibleaf/design-system/components/ui/skeleton';
import { useLocale, useT } from '@nibleaf/i18n/react';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams, useSearch } from '@tanstack/react-router';
import { ArrowLeft, FileDiff } from 'lucide-react';
import { type ReactNode, useRef, useState } from 'react';
import { QueryErrorState } from '@/components/query-error-state';
import { ChangeLines } from '@/features/publish/components/change-lines';
import { useLanguages, useProjectMembers } from '@/hooks/api';
import { ApiResponseError } from '@/hooks/api/client-helpers';
import { languageName } from '@/lib/language-name';
import { useUpdateProposal } from '../api/mutations';
import { type Proposal, proposalQueryOptions } from '../api/query-options';
import { approversFor, fieldLines } from '../model/proposals';
import { ProposalActions } from './proposal-actions';
import { ProposalBadge } from './proposal-badge';
import { ProposalForm } from './proposal-form';
import { ProposalFormSkeleton } from './proposal-form-skeleton';
import { ProposalNotice } from './proposal-notice';
import { ProposalPeople } from './proposal-people';
import { ProposalEventEntry, ProposalThread } from './proposal-thread';

/** One proposal: what it changes, what was said about it, and the decision. */
export default function ProposalPage() {
  const { projectId, proposalId } = useParams({ from: '/app/projects/$projectId/proposals/$proposalId' });
  const { edit } = useSearch({ from: '/app/projects/$projectId/proposals/$proposalId' });
  const t = useT();
  const query = useQuery(proposalQueryOptions(projectId, proposalId));
  const proposal = query.data;
  // Once the form is open it stays, even if the proposal is approved meanwhile:
  // sending is refused then, but the author's text is still there to copy.
  // Kept for that proposal only: another one shown in this place starts again.
  const [editableId, setEditableId] = useState<string | null>(null);
  if (proposal?.can.edit && editableId !== proposal.id) setEditableId(proposal.id);
  const back = (
    <Link
      className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
      params={{ projectId }}
      to="/app/projects/$projectId/proposals"
    >
      <ArrowLeft aria-hidden className="size-3.5 rtl:rotate-180" />
      {t('proposals.title')}
    </Link>
  );

  if (query.isPending) {
    return (
      <PageContainer aria-busy="true" width="wide">
        <PageHeader back={back} description={<Skeleton className="h-4 w-56" />} title={<Skeleton className="h-6 w-48" />} />
        <p className="sr-only" role="status">
          {t('common.loading')}
        </p>
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-64" />
      </PageContainer>
    );
  }
  if (!proposal) {
    const missing = query.error instanceof ApiResponseError && query.error.status === 404;
    return (
      <PageContainer width="wide">
        <PageHeader back={back} title={t(missing ? 'notFound.title' : 'proposals.title')} />
        {missing ? (
          <EmptyState headingLevel={2} icon={<FileDiff />} title={t('notFound.body')} />
        ) : (
          <QueryErrorState onRetry={() => void query.refetch()} retrying={query.isFetching} />
        )}
      </PageContainer>
    );
  }
  if (edit && editableId === proposal.id) {
    return (
      <PageContainer>
        <PageHeader title={t('proposals.editTitle')} />
        {/* Keyed: a history jump to another proposal must not keep this one's text and revision. */}
        <EditProposal key={proposal.id} projectId={projectId} proposal={proposal} />
      </PageContainer>
    );
  }
  return <ProposalReview back={back} key={proposal.id} projectId={projectId} proposal={proposal} reload={query.refetch} />;
}

function EditProposal({ projectId, proposal }: { projectId: string; proposal: Proposal }) {
  const members = useProjectMembers(projectId);
  const update = useUpdateProposal(projectId, proposal.id);
  // What the author opened. A newer revision was not read by them, and the
  // server knows the page's direction only while the proposal is open.
  const [{ revision, direction, state, events }] = useState(proposal);
  if (members.isError && !members.data) return <QueryErrorState onRetry={() => void members.refetch()} retrying={members.isFetching} />;
  if (!members.data) return <ProposalFormSkeleton />;
  // What the approver asked for, until the author sends it again.
  const request = state === 'returned' ? events.findLast((event) => event.type === 'returned') : undefined;
  return (
    <>
      {request ? <ProposalEventEntry event={request} /> : null}
      <ProposalForm
        approvers={approversFor(members.data.members, proposal.author?.id)}
        cancel={<Link params={{ projectId, proposalId: proposal.id }} to="/app/projects/$projectId/proposals/$proposalId" />}
        direction={direction}
        initial={proposal.text}
        initialReviewerId={proposal.reviewer?.id}
        languageCode={proposal.diff.languageCode}
        onSend={({ note: _, ...values }) => update.mutateAsync({ expectedRevision: revision, ...values })}
        projectId={projectId}
        withNote={false}
      />
    </>
  );
}

function ProposalReview({
  projectId,
  proposal,
  back,
  reload,
}: {
  projectId: string;
  proposal: Proposal;
  back: ReactNode;
  reload: () => Promise<unknown>;
}) {
  const t = useT();
  const notice = useRef<HTMLDivElement>(null);
  // The revision the person started reading; another one on screen is said out loud.
  const [seen, setSeen] = useState(proposal.revision);
  const [refused, setRefused] = useState(false);

  return (
    <PageContainer className="group/proposal" width="wide">
      <PageHeader
        back={back}
        badge={<ProposalBadge state={proposal.state} />}
        description={<ProposalPeople author={proposal.author} reviewer={proposal.reviewer} />}
        title={<span dir="auto">{proposal.after.title}</span>}
      />
      <div className="outline-none empty:hidden" ref={notice} tabIndex={-1}>
        <ProposalNotice changed={refused || seen !== proposal.revision} projectId={projectId} proposal={proposal} />
      </div>
      <ProposalScope projectId={projectId} proposal={proposal} />
      <ProposalChanges proposal={proposal} />
      {proposal.note ? (
        <section className="flex flex-col gap-2">
          <h2 className="font-semibold text-base">{t('proposals.field.note')}</h2>
          <p className="whitespace-pre-wrap break-words text-sm" dir="auto">
            {proposal.note}
          </p>
        </section>
      ) : null}
      <ProposalThread events={proposal.events} projectId={projectId} proposalId={proposal.id} />
      <ProposalActions
        noticeRef={notice}
        onDecide={() => {
          setSeen(proposal.revision);
          setRefused(false);
        }}
        onOutdated={async () => {
          await reload();
          setRefused(true);
        }}
        projectId={projectId}
        proposal={proposal}
      />
    </PageContainer>
  );
}

/** The published page is gone, or is no longer the one this proposal changes. */
const NO_LONGER_PUBLISHED: ReadonlySet<Proposal['blocker']> = new Set(['page_not_live', 'page_deleted', 'live_changed']);

/** Which page is published, and nothing else; then where it went. */
function ProposalScope({ projectId, proposal }: { projectId: string; proposal: Proposal }) {
  const t = useT();
  const { locale } = useLocale();
  const languages = useLanguages(projectId);
  const { state, blocker, deployment, diff, version } = proposal;
  // A failed publish leaves the change in the draft, for the next publish of the whole site.
  const alone = state !== 'withdrawn' && state !== 'publish_failed' && !(blocker && NO_LONGER_PUBLISHED.has(blocker));
  return (
    <div className="flex flex-col gap-1 text-sm">
      {deployment && (state === 'publishing' || state === 'published') ? (
        <p role="status">
          <Link
            className="underline underline-offset-4"
            params={{ projectId, deploymentId: deployment.id }}
            to="/app/projects/$projectId/publishes/$deploymentId"
          >
            {t(state === 'published' ? 'proposals.publishedIn' : 'proposals.publishingIn', { version: deployment.version })}
          </Link>
        </p>
      ) : state === 'published' ? (
        // Published without a publish of its own: a later one carried it.
        <p>{t('proposals.published')}</p>
      ) : alone ? (
        <p>{t('proposals.onlyThisPage')}</p>
      ) : null}
      <p className="flex flex-wrap items-baseline gap-x-3 text-muted-foreground">
        <span className="break-all font-mono text-xs" dir="ltr">
          /{diff.path}
        </span>
        <span dir="auto">{languageName(diff.languageCode, languages.data, locale)}</span>
        {version ? <span dir="auto">{version}</span> : null}
      </p>
    </div>
  );
}

function ProposalChanges({ proposal }: { proposal: Proposal }) {
  const t = useT();
  const { before, after, diff } = proposal;
  return (
    <>
      {(['title', 'description'] as const).map((field) =>
        before[field] === after[field] ? null : (
          <section className="flex flex-col gap-2" key={field}>
            <h2 className="font-semibold text-base">{t(`proposals.field.${field}`)}</h2>
            <ChangeLines change={{ lines: fieldLines(before[field], after[field]), truncated: false }} />
          </section>
        ),
      )}
      {diff.lines.some((line) => line.type !== 'unchanged') ? (
        <section className="flex flex-col gap-2">
          <h2 className="font-semibold text-base">{t('proposals.field.text')}</h2>
          <ChangeLines change={diff} />
        </section>
      ) : null}
      {proposal.variableLines.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="font-semibold text-base">{t('settings.variables.title')}</h2>
          <ChangeLines change={{ lines: proposal.variableLines, truncated: false }} />
        </section>
      ) : null}
    </>
  );
}
