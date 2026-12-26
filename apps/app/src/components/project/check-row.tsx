import { Button } from '@nibleaf/design-system/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@nibleaf/design-system/components/ui/collapsible';
import { skeletonClassName } from '@nibleaf/design-system/components/ui/skeleton';
import { cn } from '@nibleaf/design-system/lib/utils';
import { useT } from '@nibleaf/i18n/react';
import { ChevronDown } from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { useFormatters } from '@/lib/format';

/** Rows a list opens on, and how many each "Show more" adds. */
export const ROW_STEP = 5;

/** A quiet text action at the end of a row; the filled button stays Publish. */
export const ROW_ACTION = 'px-2 underline underline-offset-4 pointer-coarse:min-h-11';

/** Beside the publish sheet, which is on the right in every language, so a toast never covers Publish. */
export const SHEET_TOAST = { position: 'bottom-left' } as const;

export interface CheckResult {
  text: string;
  tone: 'danger' | 'warning' | 'muted';
}

const TONE = { danger: 'text-destructive', warning: 'text-warning', muted: 'text-muted-foreground' } as const;
const ROW = 'flex min-h-12 w-full items-center justify-between gap-4 py-2 text-start text-sm';

/** Holds the place of a result inside a row. */
export function ResultSkeleton({ className }: { className?: string }) {
  return <span aria-hidden className={cn(skeletonClassName, 'block h-4', className)} data-slot="skeleton" />;
}

/** A closed row whose check has not answered yet. */
export function CheckRowSkeleton() {
  return (
    <div aria-hidden className={ROW} data-testid="check-row-skeleton">
      <ResultSkeleton className="w-40" />
      <ResultSkeleton className="w-20" />
    </div>
  );
}

/** One kind of check in the publish sheet: its name and result, opening in place. */
export function CheckRow({
  id,
  title,
  result,
  open,
  onOpenChange,
  keepMounted = false,
  children,
}: {
  id: string;
  title: string;
  /** Left out while there is nothing to say. */
  result?: CheckResult | 'loading';
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Keeps what is typed inside while the row is closed. */
  keepMounted?: boolean;
  children: ReactNode;
}) {
  return (
    <Collapsible data-check-group={id} onOpenChange={onOpenChange} open={open}>
      <h4>
        <CollapsibleTrigger
          className={cn(ROW, 'group/check-row cursor-pointer rounded-sm font-normal outline-none focus-visible:ring-3 focus-visible:ring-ring/50')}
        >
          <span className="min-w-0 break-words">{title}</span>
          <span className="flex items-center gap-2 text-end">
            {result === 'loading' ? <ResultSkeleton className="w-20" /> : result ? <span className={TONE[result.tone]}>{result.text}</span> : null}
            <ChevronDown
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground transition-transform group-hover/check-row:text-foreground group-data-[panel-open]/check-row:rotate-180"
            />
          </span>
        </CollapsibleTrigger>
      </h4>
      <CollapsibleContent keepMounted={keepMounted}>
        <div className="flex flex-col gap-3 pb-4">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** Shows five more rows of a list and moves on to the first of them. The list's
 *  rows carry `data-row`; one without a control of its own takes the focus. */
export function ShowMore({ listId, shown, total, onShow }: { listId: string; shown: number; total: number; onShow: (shown: number) => void }) {
  const t = useT();
  const { count } = useFormatters();
  if (shown >= total) return null;
  const show = () => {
    flushSync(() => onShow(shown + ROW_STEP));
    const row = document.getElementById(listId)?.querySelectorAll<HTMLElement>('[data-row]')[shown];
    (row?.querySelector<HTMLElement>('a, button') ?? row)?.focus();
  };
  return (
    <Button className="self-start pointer-coarse:min-h-11" onClick={show} size="sm" type="button" variant="outline">
      {t('publish.showMore', count(Math.min(ROW_STEP, total - shown)))}
    </Button>
  );
}

/** Asks in place of the button that was pressed: the sheet is already a dialog.
 *  Focus starts on the answer that changes nothing. */
export function InlineConfirm({
  question,
  confirmLabel,
  cancelLabel,
  destructive = false,
  loading,
  onConfirm,
  onCancel,
}: {
  question: string;
  confirmLabel: string;
  cancelLabel: string;
  destructive?: boolean;
  loading: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm" role="status">
        {question}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          className="pointer-coarse:min-h-11"
          loading={loading}
          onClick={onConfirm}
          size="sm"
          type="button"
          variant={destructive ? 'destructive' : 'outline'}
        >
          {confirmLabel}
        </Button>
        <Button className="pointer-coarse:min-h-11" disabled={loading} onClick={onCancel} ref={cancel} size="sm" type="button" variant="ghost">
          {cancelLabel}
        </Button>
      </div>
    </div>
  );
}
