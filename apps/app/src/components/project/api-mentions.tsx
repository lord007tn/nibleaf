import { Button } from '@nibleaf/design-system/components/ui/button';
import { useConfirm } from '@nibleaf/design-system/components/ui/confirm';
import { useT } from '@nibleaf/i18n/react';
import type { ReactNode } from 'react';
import { toast } from 'sonner';
import { useMarkApiMentions } from '@/hooks/api/api-mentions';
import type { PublishCheck } from '@/hooks/api/types';

type ApiChange = NonNullable<PublishCheck['apiChange']>;
interface Mention {
  pageId: string;
  changeKey: string;
}

/** Keeps a name's own direction inside a translated sentence. */
const isolate = (value: string) => `\u2068${value}\u2069`;

/** The outdated name, and what happened to it. */
export function ApiMentionDetails({ change }: { change: ApiChange }) {
  const t = useT();
  return (
    <span className="flex flex-col items-start gap-0.5">
      <code className="break-all rounded bg-muted px-1 py-0.5 text-foreground text-xs" dir="ltr">
        {change.name}
      </code>
      <span>
        {change.change === 'type' && change.from && change.to
          ? t('publish.checks.apiTypeChanged', { from: isolate(change.from), to: isolate(change.to) })
          : t('publish.checks.apiRemoved')}
      </span>
      {change.suggestion ? <span>{t('publish.checks.apiSuggestion', { name: isolate(change.suggestion) })}</span> : null}
    </span>
  );
}

/** Hides mentions for the whole site, with Undo. The row goes once the checks are read again. */
export function MarkIntentional({
  projectId,
  mentions,
  label,
  confirmFirst = false,
  children,
}: {
  projectId: string;
  mentions: readonly Mention[];
  label?: string;
  confirmFirst?: boolean;
  children: ReactNode;
}) {
  const t = useT();
  const confirm = useConfirm();
  const { mutateAsync, isPending } = useMarkApiMentions(projectId);
  const save = async (intentional: boolean) => {
    try {
      await mutateAsync({ intentional, items: [...mentions] });
      return true;
    } catch {
      toast.error(t('publish.checks.intentionalError'));
      return false;
    }
  };
  const mark = async (group: Element | null) => {
    if (
      confirmFirst &&
      !(await confirm({
        title: t('publish.checks.intentionalAll'),
        description: t('publish.checks.intentionalAllConfirm'),
        confirmLabel: t('publish.checks.intentionalAll'),
      }))
    )
      return;
    if (!(await save(true))) return;
    toast.success(t('publish.checks.intentionalDone'), { action: { label: t('editor.toolbar.undo'), onClick: () => void save(false) } });
    // The button left with its row, so focus fell back to the panel or the page: return it to the list.
    if (group && document.activeElement?.contains(group)) group.querySelector<HTMLElement>('button')?.focus();
  };
  return (
    <Button
      aria-label={label}
      className="min-h-9"
      loading={isPending}
      onClick={(event) => void mark(event.currentTarget.closest('[data-check-group]'))}
      size="sm"
      type="button"
      variant="outline"
    >
      {children}
    </Button>
  );
}
