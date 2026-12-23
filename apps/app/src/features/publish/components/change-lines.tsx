import { cn } from '@nibleaf/design-system/lib/utils';
import type { MessageKey } from '@nibleaf/i18n';
import { useT } from '@nibleaf/i18n/react';
import type { PendingChange } from '@/hooks/api/types';

type ChangeLine = PendingChange['lines'][number];
type ReviewRow = { kind: 'line'; line: ChangeLine } | { kind: 'gap'; key: string };

/** The changed lines of a page with a few unchanged lines around each change.
 *  Longer unchanged stretches collapse into a gap, so a one-word fix in a long
 *  article is on screen at once instead of somewhere in the whole page. */
export const reviewRows = (lines: readonly ChangeLine[], context = 3): ReviewRow[] => {
  const keep = lines.map(() => false);
  lines.forEach((line, index) => {
    if (line.type === 'unchanged') return;
    for (let near = Math.max(0, index - context); near <= Math.min(lines.length - 1, index + context); near++) keep[near] = true;
  });
  const rows: ReviewRow[] = [];
  let skipped = false;
  lines.forEach((line, index) => {
    if (!keep[index]) {
      skipped = true;
      return;
    }
    if (skipped) rows.push({ kind: 'gap', key: `gap-${index}` });
    skipped = false;
    rows.push({ kind: 'line', line });
  });
  if (skipped) rows.push({ kind: 'gap', key: 'gap-end' });
  return rows;
};

const LINE_META = {
  added: {
    marker: '+',
    labelKey: 'publish.added',
    row: 'bg-emerald-500/10 text-foreground',
    mark: 'text-emerald-700 dark:text-emerald-400',
  },
  removed: {
    marker: '−',
    labelKey: 'publish.removed',
    row: 'bg-rose-500/10 text-foreground',
    mark: 'text-rose-700 dark:text-rose-400',
  },
} as const satisfies Record<'added' | 'removed', { marker: string; labelKey: MessageKey; row: string; mark: string }>;

/** What changed in one page's text, line by line. Theme tokens only (readable in
 *  light and dark), each line takes its own direction (an Arabic sentence in an
 *  English page reads right to left and the reverse), and an added/removed line
 *  says so in words for screen readers, not only by colour and sign. */
export function ChangeLines({ change }: { change: Pick<PendingChange, 'lines' | 'truncated'> }) {
  const t = useT();
  const hasTextChanges = change.lines.some((line) => line.type !== 'unchanged');
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-background text-sm leading-6">
      {hasTextChanges ? (
        reviewRows(change.lines).map((row) => {
          if (row.kind === 'gap') {
            return (
              // Screen readers hear that lines were skipped, not a silent jump.
              <div className="border-border border-y bg-muted/60 text-center text-muted-foreground leading-5" key={row.key}>
                <span aria-hidden>⋯</span>
                <span className="sr-only">{t('publish.unchangedHidden')}</span>
              </div>
            );
          }
          const { line } = row;
          const meta = line.type === 'unchanged' ? null : LINE_META[line.type];
          return (
            <div
              className={cn('grid grid-cols-[2.75rem_1.5rem_minmax(0,1fr)] pe-3', meta ? meta.row : 'text-muted-foreground')}
              key={`${line.type}-${line.oldLine ?? 'x'}-${line.newLine ?? 'x'}`}
            >
              <span aria-hidden className="select-none pe-2 text-end font-mono text-muted-foreground/70 text-xs tabular-nums">
                {line.newLine ?? line.oldLine ?? ''}
              </span>
              <span className={cn('select-none text-center font-mono', meta?.mark)}>
                {meta ? (
                  <>
                    <span aria-hidden>{meta.marker}</span>
                    <span className="sr-only">{t(meta.labelKey)}</span>
                  </>
                ) : null}
              </span>
              <span className="min-w-0 whitespace-pre-wrap break-words" dir="auto">
                {line.text || ' '}
              </span>
            </div>
          );
        })
      ) : (
        <p className="px-3 py-8 text-center text-muted-foreground text-sm">{t('publish.noLineDiff')}</p>
      )}
      {change.truncated ? <p className="border-border border-t px-3 py-2 text-muted-foreground text-xs">{t('publish.diffTruncated')}</p> : null}
    </div>
  );
}
