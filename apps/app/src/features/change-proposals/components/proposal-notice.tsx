import { Button } from '@nibleaf/design-system/components/ui/button';
import { Callout } from '@nibleaf/design-system/components/ui/callout';
import { useT } from '@nibleaf/i18n/react';
import { Link } from '@tanstack/react-router';
import { PublishChecks } from '@/components/project/publish-checks';
import { RedirectIssue } from '@/components/project/redirect-issue';
import type { Proposal } from '../api/query-options';

const noop = () => undefined;

/** The one thing to know before deciding: what stops the change from being
 *  published, or what else it needs. Nothing when there is nothing to say. */
export function ProposalNotice({ projectId, proposal, changed }: { projectId: string; proposal: Proposal; changed: boolean }) {
  const t = useT();
  switch (proposal.blocker) {
    case 'page_not_live':
      return <Callout tone="warning">{t('proposals.notPublished')}</Callout>;
    case 'page_deleted':
      return <Callout tone="warning">{t('proposals.pageDeleted')}</Callout>;
    case 'live_changed':
      return (
        <Callout
          action={
            proposal.can.edit ? (
              <Button
                nativeButton={false}
                render={<Link params={{ projectId }} search={{ pageId: proposal.pageId }} to="/app/projects/$projectId/proposals/new" />}
                size="sm"
                variant="outline"
              >
                {t('proposals.startAgain')}
              </Button>
            ) : undefined
          }
          tone="warning"
        >
          {t('proposals.liveChanged')}
        </Callout>
      );
    case 'draft_conflict':
      return (
        <Callout
          action={
            <Button
              nativeButton={false}
              render={<Link params={{ projectId }} search={{ page: proposal.pageId }} to="/app/projects/$projectId/editor" />}
              size="sm"
              variant="outline"
            >
              {t('proposals.openDraft')}
            </Button>
          }
          tone="warning"
        >
          {t('proposals.draftConflict')}
        </Callout>
      );
    case 'publish_in_progress':
      return <Callout>{t('proposals.publishRunning')}</Callout>;
    case 'checks':
      return proposal.checks.length > 0 ? (
        <PublishChecks checks={proposal.checks} loading={false} onFix={noop} projectId={projectId} />
      ) : (
        <Callout title={t('publish.redirectsBlocked')} tone="danger">
          <ul className="space-y-2">
            {proposal.redirectIssues.map((issue) => (
              <RedirectIssue issue={issue} key={`${issue.code}-${issue.sequence.join('>')}`} />
            ))}
          </ul>
        </Callout>
      );
    default:
  }
  if (changed) return <Callout tone="warning">{t('proposals.changed')}</Callout>;
  if (proposal.state === 'publish_failed') {
    return (
      <Callout
        action={
          proposal.deployment ? (
            <Button
              nativeButton={false}
              render={<Link params={{ projectId, deploymentId: proposal.deployment.id }} to="/app/projects/$projectId/publishes/$deploymentId" />}
              size="sm"
              variant="outline"
            >
              {t('proposals.viewPublish')}
            </Button>
          ) : undefined
        }
        tone="danger"
      >
        {t('proposals.publishFailed')}
      </Callout>
    );
  }
  return proposal.fromGit ? <Callout>{t('proposals.fromGit')}</Callout> : null;
}
