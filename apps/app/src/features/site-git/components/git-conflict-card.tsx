import { Badge } from '@nibleaf/design-system/components/ui/badge';
import { Button } from '@nibleaf/design-system/components/ui/button';
import { Label } from '@nibleaf/design-system/components/ui/label';
import { Textarea } from '@nibleaf/design-system/components/ui/textarea';
import { useLocale } from '@nibleaf/i18n/react';
import { useState } from 'react';
import { toast } from 'sonner';
import { friendlyErrorMessage, type GitConflict } from '@/hooks/api';
import type { GitConflictChoice } from '../model/git-conflict-resolution';
import { useGitConflictResolutionCommand } from './use-git-conflict-resolution';

const variants = { OURS: 'default', THEIRS: 'outline', CUSTOM: 'secondary', DELETE: 'destructive' } as const;

/**
 * One open conflict of a site's two-way sync: the base, Nibleaf and Git
 * versions side by side, a custom resolution, and the four ways to resolve it.
 * The custom text starts as the Nibleaf version and is kept through refetches,
 * language changes and failed or refused resolutions.
 */
export function GitConflictCard({
  projectId,
  conflict,
  checklist,
}: {
  projectId: string;
  conflict: GitConflict;
  checklist?: { operationId: string; draft?: string; edit: (text: string) => void };
}) {
  const { t } = useLocale();
  // The custom text belongs to this site's conflict: shown another one, the card starts from that one's Nibleaf version.
  const [draft, setDraft] = useState({ projectId, conflictId: conflict.id, text: conflict.oursContent ?? '' });
  const custom = checklist?.draft ?? (draft.projectId === projectId && draft.conflictId === conflict.id ? draft.text : (conflict.oursContent ?? ''));
  const [choice, setChoice] = useState<GitConflictChoice | null>(null);
  const command = useGitConflictResolutionCommand(projectId, conflict.id, checklist?.operationId);
  const labels = {
    OURS: t('settings.git.workflow.conflict.useNibleaf'),
    THEIRS: t('settings.git.workflow.conflict.useGit'),
    CUSTOM: t('settings.git.workflow.conflict.useCustom'),
    DELETE: t('settings.git.workflow.conflict.delete'),
  };
  const outcome = { OURS: conflict.oursContent, THEIRS: conflict.theirsContent, CUSTOM: custom, DELETE: null };
  const resolveConflict = (choice: GitConflictChoice) =>
    command.resolve(choice, custom, (error) => toast.error(friendlyErrorMessage(t, error, 'settings.git.workflow.conflict.error')));
  const choose = checklist ? setChoice : resolveConflict;
  return (
    <section className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <code className="break-all text-sm" dir="ltr">
          {conflict.path}
        </code>
        <Badge variant="destructive">{t('settings.git.workflow.conflict.badge')}</Badge>
      </div>
      <div className="grid gap-3 xl:grid-cols-3">
        {(
          [
            [t('settings.git.workflow.conflict.base'), conflict.baseContent],
            ['Nibleaf', conflict.oursContent],
            ['Git', conflict.theirsContent],
          ] as const
        ).map(([label, value]) => (
          <div className="min-w-0" key={label}>
            <span className="flex text-sm leading-none font-medium">{label}</span>
            <pre dir="auto" className="mt-1 max-h-52 overflow-auto whitespace-pre-wrap rounded-md border bg-background p-3 text-xs">
              {value ?? t('settings.git.workflow.conflict.deleted')}
            </pre>
          </div>
        ))}
      </div>
      <Label className="mt-3" htmlFor={`custom-${conflict.id}`}>
        {t('settings.git.workflow.conflict.custom')}
      </Label>
      <Textarea
        className="mt-1 min-h-32 font-mono text-xs"
        id={`custom-${conflict.id}`}
        dir="auto"
        readOnly={!!choice || (command.busy && !!checklist)}
        onChange={(event) =>
          checklist ? checklist.edit(event.target.value) : setDraft({ projectId, conflictId: conflict.id, text: event.target.value })
        }
        value={custom}
      />
      {choice ? (
        <div className="mt-3 space-y-2">
          <code className="block break-all text-sm" dir="ltr">
            {conflict.path}
          </code>
          <pre className="max-h-52 overflow-auto whitespace-pre-wrap rounded-md border bg-background p-3 text-xs" dir="auto">
            {outcome[choice] ?? t('settings.git.workflow.conflict.deleted')}
          </pre>
          <div className="flex flex-wrap gap-2">
            <Button disabled={command.busy} onClick={() => setChoice(null)} size="sm" variant="outline">
              {t('common.cancel')}
            </Button>
            <Button
              loading={command.busy}
              onClick={() => resolveConflict(choice)}
              size="sm"
              variant={outcome[choice] === null ? 'destructive' : 'default'}
            >
              {outcome[choice] === null ? labels.DELETE : labels[choice]}
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          {(['OURS', 'THEIRS', 'CUSTOM', 'DELETE'] as const).map((action) => (
            <Button key={action} loading={command.busy} onClick={() => choose(action)} size="sm" variant={variants[action]}>
              {labels[action]}
            </Button>
          ))}
        </div>
      )}
    </section>
  );
}
