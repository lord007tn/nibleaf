import { Button } from '@nibleaf/design-system/components/ui/button';
import { Label } from '@nibleaf/design-system/components/ui/label';
import { Textarea } from '@nibleaf/design-system/components/ui/textarea';
import { useT } from '@nibleaf/i18n/react';
import { type FormEvent, useId, useState } from 'react';
import { toast } from 'sonner';
import { friendlyErrorMessage } from '@/hooks/api';
import { isolate } from '@/lib/bidi';
import { useFormatters } from '@/lib/format';
import { useCommentOnProposal } from '../api/mutations';
import type { ProposalEvent } from '../api/query-options';

/** A long thread opens on its latest entries. */
const SHOWN = 20;

/** What happened to the proposal, oldest first, and a comment box. */
export function ProposalThread({ projectId, proposalId, events }: { projectId: string; proposalId: string; events: readonly ProposalEvent[] }) {
  const t = useT();
  const fmt = useFormatters();
  const id = useId();
  const comment = useCommentOnProposal(projectId, proposalId);
  const [body, setBody] = useState('');
  const [all, setAll] = useState(false);

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (!body.trim() || comment.isPending) return;
    try {
      await comment.mutateAsync(body);
      setBody('');
    } catch (error) {
      toast.error(friendlyErrorMessage(t, error, 'proposals.commentFailed'));
    }
  };

  return (
    <section aria-labelledby={`${id}-heading`} className="flex flex-col gap-4">
      <h2 className="font-semibold text-base" id={`${id}-heading`}>
        {t('proposals.activity')}
      </h2>
      {events.length > SHOWN && !all ? (
        <Button className="self-start" onClick={() => setAll(true)} size="sm" variant="outline">
          {t('proposals.showEarlier')}
        </Button>
      ) : null}
      <ol className="flex flex-col gap-4">
        {(all ? events : events.slice(-SHOWN)).map((event) => (
          <li className="text-sm" key={event.id}>
            <div className="flex flex-wrap items-baseline gap-x-3">
              <span>{t(`proposals.event.${event.type}`, { name: isolate(event.user?.name ?? t('editor.history.unknownAuthor')) })}</span>
              <time className="text-muted-foreground text-xs" dateTime={event.createdAt}>
                {fmt.dateTime(event.createdAt)}
              </time>
            </div>
            {event.body ? (
              <p className="mt-1 whitespace-pre-wrap break-words" dir="auto">
                {event.body}
              </p>
            ) : null}
          </li>
        ))}
      </ol>
      <form className="grid gap-2" onSubmit={add}>
        <Label htmlFor={`${id}-comment`}>{t('proposals.comment')}</Label>
        <Textarea id={`${id}-comment`} maxLength={4000} onChange={(event) => setBody(event.target.value)} value={body} />
        <Button className="justify-self-start" disabled={!body.trim()} loading={comment.isPending} type="submit" variant="outline">
          {t('proposals.addComment')}
        </Button>
      </form>
    </section>
  );
}
