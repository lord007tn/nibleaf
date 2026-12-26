import { ActionDialog } from '@nibleaf/design-system/components/ui/action-dialog';
import { Button } from '@nibleaf/design-system/components/ui/button';
import { FieldError } from '@nibleaf/design-system/components/ui/form-field';
import { Label } from '@nibleaf/design-system/components/ui/label';
import { Textarea } from '@nibleaf/design-system/components/ui/textarea';
import { TooltipButton } from '@nibleaf/design-system/components/ui/tooltip-button';
import type { MessageKey } from '@nibleaf/i18n';
import { useT } from '@nibleaf/i18n/react';
import { Link } from '@tanstack/react-router';
import { type RefObject, useId, useRef, useState } from 'react';
import { friendlyErrorMessage } from '@/hooks/api';
import { ApiResponseError } from '@/hooks/api/client-helpers';
import { isolate } from '@/lib/bidi';
import { useApproveProposal, useReturnProposal, useWithdrawProposal } from '../api/mutations';
import type { Proposal } from '../api/query-options';

const BLOCKED: Record<NonNullable<Proposal['blocker']>, MessageKey> = {
  page_not_live: 'proposals.notPublished',
  page_deleted: 'proposals.pageDeleted',
  live_changed: 'proposals.liveChanged',
  draft_conflict: 'proposals.draftConflict',
  publish_in_progress: 'proposals.publishRunning',
  checks: 'publish.checks.blockedReason',
};

/** The proposal is not what the person saw: show it as it is now, don't let them
 *  retry blind. A busy site changed nothing, so they can try again. */
const isOutdated = (error: unknown) =>
  error instanceof ApiResponseError && error.code !== 'publish:busy' && [400, 403, 404, 409].includes(error.status);

type Decision = { kind: 'approve' | 'return' | 'withdraw'; revision: number; scopeHash: string | null };

/** What this person can do with the proposal. It stays at the bottom of the
 *  screen, in document order, so it is in reach at the end of a long diff. */
export function ProposalActions({
  projectId,
  proposal,
  onDecide,
  onOutdated,
  noticeRef,
}: {
  projectId: string;
  proposal: Proposal;
  /** A decision is being made on what is on screen. */
  onDecide: () => void;
  /** The server refused: read the proposal again and point at what changed. */
  onOutdated: () => Promise<void>;
  /** Takes focus after a refusal closes the dialog. */
  noticeRef: RefObject<HTMLElement | null>;
}) {
  const t = useT();
  const id = useId();
  const approve = useApproveProposal(projectId, proposal.id);
  const sendBack = useReturnProposal(projectId, proposal.id);
  const withdraw = useWithdrawProposal(projectId, proposal.id);
  // The revision on screen when the dialog opened: a newer one was not reviewed.
  const [decision, setDecision] = useState<Decision | null>(null);
  const [open, setOpen] = useState(false);
  const [refused, setRefused] = useState(false);
  const [comment, setComment] = useState('');
  const [commentMissing, setCommentMissing] = useState(false);
  const commentRef = useRef<HTMLTextAreaElement>(null);
  /** The last press sent nothing: it only pointed at the empty comment. */
  const stoppedAtComment = useRef(false);
  const { can } = proposal;

  const start = (kind: Decision['kind']) => {
    onDecide();
    setRefused(false);
    setCommentMissing(false);
    setDecision({ kind, revision: proposal.revision, scopeHash: proposal.scopeHash });
    setOpen(true);
  };
  const run = (action: (current: Decision) => Promise<unknown>) => async () => {
    if (!decision) return;
    try {
      await action(decision);
    } catch (error) {
      if (!isOutdated(error)) throw error;
      setRefused(true);
      await onOutdated();
    }
  };
  const dialog = (kind: Decision['kind']) => ({
    open: open && decision?.kind === kind,
    onOpenChange: setOpen,
    cancelLabel: t('common.cancel'),
    errorMessage: (error: unknown) => friendlyErrorMessage(t, error, 'proposals.actionFailed'),
    fallbackErrorMessage: t('proposals.actionFailed'),
    finalFocus: refused ? noticeRef : undefined,
  });

  return (
    <>
      {can.approve || can.return || can.edit || can.withdraw ? (
        // While someone types a comment, the bar scrolls with the page instead of covering it.
        <div
          className="sticky bottom-0 -mx-4 flex flex-wrap gap-2 border-border border-t bg-background px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] group-has-[textarea:focus]/proposal:static sm:mx-0 sm:px-0 max-sm:[&>*]:min-h-11 max-sm:[&>*]:flex-1"
          data-testid="proposal-actions"
        >
          {can.approve ? (
            <TooltipButton disabledReason={proposal.blocker ? t(BLOCKED[proposal.blocker]) : undefined} onClick={() => start('approve')}>
              {t('proposals.approve')}
            </TooltipButton>
          ) : null}
          {can.return ? (
            <Button onClick={() => start('return')} variant="outline">
              {t('proposals.return')}
            </Button>
          ) : null}
          {can.edit ? (
            <Button
              nativeButton={false}
              render={
                <Link params={{ projectId, proposalId: proposal.id }} search={{ edit: true }} to="/app/projects/$projectId/proposals/$proposalId" />
              }
              variant="outline"
            >
              {t('proposals.edit')}
            </Button>
          ) : null}
          {can.withdraw ? (
            <Button onClick={() => start('withdraw')} variant="outline">
              {t('proposals.withdraw')}
            </Button>
          ) : null}
        </div>
      ) : null}
      <ActionDialog
        {...dialog('approve')}
        confirmLabel={t('proposals.approve')}
        onConfirm={run(({ revision, scopeHash }) => approve.mutateAsync({ revision, scopeHash: scopeHash ?? '' }))}
        title={t('proposals.approveTitle', { page: isolate(proposal.after.title) })}
      />
      <ActionDialog
        {...dialog('return')}
        confirmLabel={t('proposals.return')}
        initialFocus="content"
        // The field says it itself.
        isCurrentAction={({ ok }) => ok || !stoppedAtComment.current}
        onConfirm={run(async ({ revision }) => {
          stoppedAtComment.current = !comment.trim();
          setCommentMissing(stoppedAtComment.current);
          if (stoppedAtComment.current) {
            commentRef.current?.focus();
            throw new Error('A comment is required.');
          }
          await sendBack.mutateAsync({ revision, body: comment });
          setComment('');
        })}
        title={t('proposals.returnTitle')}
      >
        <div className="grid gap-2">
          <Label htmlFor={`${id}-return`}>{t('proposals.returnComment')}</Label>
          <Textarea
            aria-describedby={commentMissing ? `${id}-return-error` : undefined}
            aria-invalid={commentMissing || undefined}
            autoFocus
            id={`${id}-return`}
            maxLength={4000}
            onChange={(event) => {
              setComment(event.target.value);
              setCommentMissing(false);
            }}
            ref={commentRef}
            value={comment}
          />
          <FieldError errors={commentMissing ? [t('proposals.returnCommentRequired')] : []} id={`${id}-return-error`} role="alert" />
        </div>
      </ActionDialog>
      <ActionDialog
        {...dialog('withdraw')}
        confirmLabel={t('proposals.withdraw')}
        destructive
        onConfirm={run(() => withdraw.mutateAsync())}
        title={t('proposals.withdrawTitle')}
      />
    </>
  );
}
