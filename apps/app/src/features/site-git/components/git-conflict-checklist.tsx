import { Button } from '@nibleaf/design-system/components/ui/button';
import { Checkbox } from '@nibleaf/design-system/components/ui/checkbox';
import { useLocale } from '@nibleaf/i18n/react';
import { Check } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { friendlyErrorMessage, type GitConflict, type GitOperation, type GitWorkflowStatus } from '@/hooks/api';
import { ApiResponseError } from '@/hooks/api/client-helpers';
import { useFormatters } from '@/lib/format';
import { useConflictOperation } from '../api/git-conflict-resolution';
import { GitConflictCard } from './git-conflict-card';

type Side = 'OURS' | 'THEIRS';
type Selection = { revision: string; ids: string[]; side?: Side; reviewing?: boolean };
const pageSize = 5;

// Show the first differing text, including changes well past the first line.
// Quoting makes empty strings, line breaks and whitespace visible.
function excerpts(left: string, right: string) {
  let i = 0;
  while (i < left.length && left[i] === right[i]) i++;
  const start = Math.max(i - 24, 0);
  const end = i + 60;
  return [left, right].map((text) => (start ? '…' : '') + JSON.stringify(text.slice(start, end)) + (end < text.length ? '…' : ''));
}

function FileChange({ file, side }: { file: GitConflict; side?: Side }) {
  const { t } = useLocale();
  const { oursContent, theirsContent } = file;
  if (oursContent === null || theirsContent === null) {
    return (
      <span className="block text-destructive">
        {t('settings.git.workflow.conflict.deletedIn', { source: oursContent === null ? 'Nibleaf' : 'Git' })}
      </span>
    );
  }
  const [ours, theirs] = excerpts(oursContent, theirsContent);
  return (
    <span className="grid gap-1 [overflow-wrap:anywhere]">
      <span className={side === 'THEIRS' ? 'text-muted-foreground' : ''}>
        Nibleaf <bdi dir="auto">{ours}</bdi>
      </span>
      <span className={side === 'OURS' ? 'text-muted-foreground' : ''}>
        Git <bdi dir="auto">{theirs}</bdi>
      </span>
    </span>
  );
}

export function GitConflictChecklist({
  projectId,
  connection,
  operation,
}: {
  projectId: string;
  connection: GitWorkflowStatus;
  operation: GitOperation;
}) {
  const { t } = useLocale();
  const { number, dateTime } = useFormatters();
  const { id: operationId, conflictBatch: batch } = operation;
  const { pending, failed, send, error, reset } = useConflictOperation(projectId, operationId);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [expanded, setExpanded] = useState<string[]>([]);
  const [limit, setLimit] = useState(pageSize);
  const open = operation.conflicts.filter((file) => file.status === 'OPEN');
  const waiting = !open.length && operation.status === 'QUEUED';
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    if (!waiting) {
      setDelayed(false);
      return;
    }
    const timer = setTimeout(() => setDelayed(true), 15_000);
    return () => clearTimeout(timer);
  }, [waiting]);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (selection?.reviewing) reviewHeading.current?.focus();
  }, [selection?.reviewing]);
  useEffect(() => {
    if (error) alert.current?.focus();
  }, [error]);

  // Only the server's ordered window is selectable. Keep the editor in place
  // while a writer types, but remove that file from the selection immediately.
  const ids = new Set(batch?.eligibleIds);
  const files = open.filter((file) => ids.has(file.id));
  const limited = batch && batch.eligibleCount > batch.eligibleIds.length;
  const end = limited ? open.findIndex((file) => file.id === batch.eligibleIds.at(-1)) + 1 : open.length;
  const separate = open.slice(0, end).filter((file) => !ids.has(file.id));
  const dirty = (file: GitConflict) => drafts[file.id] !== undefined && drafts[file.id] !== (file.oursContent ?? '');
  const eligible = files.filter((file) => !dirty(file));
  const changed = error instanceof ApiResponseError && error.status === 409;
  const busy = changed && error.details?.retryable === true;
  const stale = changed && !busy;
  const replaced = selection && selection.revision !== batch?.revision;
  if (selection && (replaced || stale)) setSelection(null);
  if (!open.length && !(waiting && (failed || delayed))) return null;
  const selected = eligible.filter((file) => selection?.ids.includes(file.id));
  const side = selection?.side;
  const reviewing = selection?.reviewing && side && selected.length > 0 && !replaced && !stale;
  const source = side === 'THEIRS' ? 'Git' : 'Nibleaf';
  const other = side === 'THEIRS' ? 'Nibleaf' : 'Git';
  const count = number(selected.length);
  const changeSelection = (next: string[]) => {
    reset();
    setSelection(batch && next.length ? { revision: batch.revision, ids: next, side } : null);
  };
  const branch = (operation.kind === 'PULL' && operation.request?.sourceRef) || operation.headBranch || connection.headBranch;
  const row = (file: GitConflict) => {
    const { id, path } = file;
    const checked = selection?.ids.includes(id) ?? false;
    const comparing = expanded.includes(id);
    const selectable = !reviewing && ids.has(id);
    const Row = selectable ? 'label' : 'div';
    return (
      <li className="space-y-3 p-3" key={id}>
        <div className="relative flex items-start gap-3">
          <Row
            className={
              selectable && !dirty(file) && !pending
                ? 'flex min-w-0 flex-1 cursor-pointer items-start gap-3 before:absolute before:-inset-3'
                : 'flex min-w-0 flex-1 items-start gap-3'
            }
          >
            {selectable ? (
              <Checkbox
                aria-label={path}
                checked={checked}
                className="mt-1"
                disabled={dirty(file) || pending}
                onCheckedChange={(value) =>
                  changeSelection(value ? [...(selection?.ids ?? []), id] : (selection?.ids ?? []).filter((item) => item !== id))
                }
              />
            ) : null}
            <span className="min-w-0 flex-1 space-y-1 text-xs">
              <span className="block break-all font-mono text-sm">
                <bdi dir="ltr">{path}</bdi>
              </span>
              <FileChange file={file} side={checked ? side : undefined} />
              {dirty(file) ? <span className="font-medium">{t('forms.unsavedChanges')}</span> : null}
            </span>
          </Row>
          {!reviewing ? (
            <Button
              aria-expanded={comparing}
              className="relative"
              disabled={pending}
              onClick={() => setExpanded(comparing ? expanded.filter((item) => item !== id) : [...expanded, id])}
              size="sm"
              variant="outline"
            >
              {t('editor.history.compare')}
            </Button>
          ) : null}
        </div>
        {!reviewing && comparing ? (
          <GitConflictCard
            key={batch?.revision}
            conflict={file}
            projectId={projectId}
            checklist={{
              operationId,
              draft: drafts[id],
              edit: (text) => {
                setDrafts({ ...drafts, [id]: text });
                if (checked) changeSelection(selection?.ids.filter((item) => item !== id) ?? []);
              },
            }}
          />
        ) : null}
      </li>
    );
  };

  return (
    <div className="min-w-0 space-y-3 rounded-xl border p-3 text-sm">
      <header className="flex flex-wrap items-center gap-2 text-muted-foreground text-xs">
        <bdi className="break-all" dir="ltr">
          {connection.repository}
        </bdi>
        <bdi className="break-all font-mono" dir="ltr">
          {operation.kind === 'PULL' ? `${branch} → Nibleaf` : `Nibleaf → ${branch}`}
        </bdi>
        <time className="ms-auto" dateTime={operation.createdAt}>
          {dateTime(operation.createdAt)}
        </time>
      </header>
      {error ? (
        <p className="text-destructive" ref={alert} role="alert" tabIndex={-1}>
          {busy
            ? t('settings.git.workflow.conflict.busy')
            : stale
              ? t('settings.git.workflow.conflict.stale')
              : friendlyErrorMessage(t, error, 'settings.git.workflow.operationError')}
        </p>
      ) : null}
      {!open.length ? (
        <Button loading={pending} onClick={() => send()} size="sm" variant="outline">
          {t('settings.git.workflow.conflict.retry')}
        </Button>
      ) : null}
      {batch && files.length > 0 ? (
        <>
          {reviewing ? (
            <h4 className="font-medium" ref={reviewHeading} tabIndex={-1}>
              {t('settings.git.workflow.conflict.question', { source, other })}
            </h4>
          ) : (
            <>
              {limited ? <p>{t('settings.git.workflow.conflict.limit', { limit: number(files.length) })}</p> : null}
              <label className="flex items-center gap-2">
                <Checkbox
                  checked={eligible.length > 0 && selected.length === eligible.length}
                  disabled={!eligible.length || pending}
                  indeterminate={selected.length > 0 && selected.length < eligible.length}
                  onCheckedChange={(value) => changeSelection(value ? eligible.map((file) => file.id) : [])}
                />
                {t('settings.git.workflow.conflict.selectAll')} ({number(eligible.length)})
              </label>
              <div className="flex flex-wrap gap-2">
                {(['OURS', 'THEIRS'] as const).map((choice) => (
                  <Button
                    aria-pressed={side === choice}
                    className="flex-1 aria-pressed:border-primary aria-pressed:bg-primary/5 aria-pressed:text-primary"
                    disabled={!selection || pending}
                    key={choice}
                    onClick={() => selection && setSelection({ ...selection, side: choice })}
                    variant="outline"
                  >
                    {side === choice ? <Check aria-hidden /> : null}
                    {choice === 'OURS' ? t('settings.git.workflow.conflict.useNibleaf') : t('settings.git.workflow.conflict.useGit')}
                  </Button>
                ))}
              </div>
            </>
          )}
          <ul className="divide-y border-y">{(reviewing ? selected : files.slice(0, limit)).map(row)}</ul>
          {!reviewing && files.length > limit ? (
            <Button onClick={() => setLimit(limit + 25)} size="sm" variant="ghost">
              {t('settings.languages.showMore')} ({number(files.length - limit)})
            </Button>
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {reviewing && selection && side ? (
              <>
                <Button disabled={pending} onClick={() => setSelection({ ...selection, reviewing: false })} variant="outline">
                  {t('common.back')}
                </Button>
                <Button
                  loading={pending}
                  onClick={() => send({ revision: selection.revision, conflictIds: selected.map((file) => file.id), resolution: side })}
                >
                  {t('settings.git.workflow.conflict.confirm', { source, count })}
                </Button>
              </>
            ) : (
              <Button
                aria-live="polite"
                disabled={!selection || !side || pending}
                onClick={() => selection && setSelection({ ...selection, reviewing: true })}
              >
                {t('editor.conflict.review')} ({count})
              </Button>
            )}
          </div>
        </>
      ) : null}
      {!reviewing && separate.length > 0 ? (
        <>
          <h4 className="font-medium">
            {t('settings.git.workflow.conflict.separate')} ({number(separate.length)})
          </h4>
          <ul className="divide-y">{separate.map(row)}</ul>
        </>
      ) : null}
    </div>
  );
}
