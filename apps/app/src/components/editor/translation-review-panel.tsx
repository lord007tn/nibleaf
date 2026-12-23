import { Button } from '@nibleaf/design-system/components/ui/button';
import { Callout } from '@nibleaf/design-system/components/ui/callout';
import { EmptyState } from '@nibleaf/design-system/components/ui/empty-state';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@nibleaf/design-system/components/ui/sheet';
import { Skeleton } from '@nibleaf/design-system/components/ui/skeleton';
import { StatusBadge } from '@nibleaf/design-system/components/ui/status-badge';
import { TooltipButton } from '@nibleaf/design-system/components/ui/tooltip-button';
import { isRtl, type MessageKey } from '@nibleaf/i18n';
import { useLocale } from '@nibleaf/i18n/react';
import type { ChangeGroup, PageTranslationStatus, SourceDiffLine, SourceHighlights, TranslationChanges } from '@nibleaf/shared/translation-freshness';
import { type ReactNode, useState } from 'react';
import { toast } from 'sonner';
import { ApiResponseError } from '@/hooks/api/client-helpers';
import { friendlyErrorMessage } from '@/hooks/api/errors';
import { useReviewTranslation, useTranslationChanges } from '@/hooks/api/translations';
import { isolate } from '@/lib/bidi';
import { useFormatters } from '@/lib/format';

const GROUPS: ReadonlyArray<{ group: ChangeGroup; label: MessageKey }> = [
  { group: 'numbers', label: 'editor.translation.numbers' },
  { group: 'labels', label: 'editor.translation.labels' },
  { group: 'code', label: 'editor.translation.code' },
  { group: 'links', label: 'editor.translation.links' },
];

type Translation = PageTranslationStatus & { source: NonNullable<PageTranslationStatus['source']> };

/**
 * What changed in the source page since this translation was last checked, and
 * the two decisions about it. A decision is sent with the version of the source
 * this panel shows: if the source changed meanwhile the server refuses, and the
 * panel shows the new changes instead of sending it again.
 */
export default function TranslationReviewPanel({
  projectId,
  pageId,
  translation,
  canReview,
  onOpenSource,
  onClose,
}: {
  projectId: string;
  pageId: string;
  translation: Translation;
  canReview: boolean;
  onOpenSource: (sourcePageId: string) => void;
  onClose: () => void;
}) {
  const { t, locale } = useLocale();
  const changes = useTranslationChanges(projectId, pageId);
  const review = useReviewTranslation(projectId, pageId);
  const [sourceChanged, setSourceChanged] = useState(false);
  const shown = changes.isError ? undefined : changes.data;
  const language = isolate(translation.source.label);
  const disabledReason = canReview ? undefined : t('editor.translation.viewOnly');
  const waiting = !shown || changes.isFetching;

  const decide = async (decision: 'reviewed' | 'intentional') => {
    if (!shown) return;
    setSourceChanged(false);
    try {
      await review.mutateAsync({ decision, sourcePageId: shown.sourcePageId, expectedSourceHash: shown.sourceHash });
      toast.success(t('common.saved'));
      onClose();
    } catch (error) {
      if (error instanceof ApiResponseError && error.reason === 'source_changed') setSourceChanged(true);
      else toast.error(friendlyErrorMessage(t, error, 'settings.saveError'));
    }
  };
  const pending = (decision: 'reviewed' | 'intentional') => review.isPending && review.variables?.decision === decision;

  return (
    <Sheet
      onOpenChange={(open) => {
        if (!open && !review.isPending) onClose();
      }}
      open
    >
      <SheetContent
        className="gap-0 data-[side=left]:w-full data-[side=right]:w-full data-[side=left]:sm:max-w-3xl data-[side=right]:sm:max-w-3xl"
        dir={isRtl(locale) ? 'rtl' : 'ltr'}
        side={isRtl(locale) ? 'left' : 'right'}
      >
        <SheetHeader className="pe-14">
          <div className="flex flex-wrap items-center gap-2">
            <SheetTitle>{t('editor.translation.review')}</SheetTitle>
            {translation.state === 'outdated' ? <StatusBadge tone="warning">{t('editor.translation.outdated')}</StatusBadge> : null}
          </div>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto overscroll-contain px-4 pb-6">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <LastReview review={translation.review} />
            <Button className="min-h-11" onClick={() => onOpenSource(translation.source.id)} variant="outline">
              {t('editor.translation.openSource', { language })}
            </Button>
          </div>
          {sourceChanged ? (
            <Callout tone="warning" urgent>
              {t('editor.translation.sourceChanged', { language })}
            </Callout>
          ) : null}
          {changes.isError ? (
            <EmptyState
              action={
                <Button loading={changes.isFetching} onClick={() => void changes.refetch()} variant="outline">
                  {t('error.tryAgain')}
                </Button>
              }
              title={t('error.unexpected')}
            />
          ) : shown ? (
            <Changes changes={shown} direction={translation.source.direction === 'RTL' ? 'rtl' : 'ltr'} language={language} />
          ) : (
            <div aria-busy="true">
              <span className="sr-only" role="status">
                {t('common.loading')}
              </span>
              <Skeleton className="h-48 w-full" />
            </div>
          )}
        </div>
        <div className="flex flex-col gap-2 border-t p-4 sm:flex-row-reverse">
          <TooltipButton
            className="min-h-11 sm:flex-1"
            disabled={waiting || review.isPending}
            disabledReason={disabledReason}
            loading={pending('reviewed')}
            onClick={() => void decide('reviewed')}
          >
            {t('editor.translation.markReviewed')}
          </TooltipButton>
          <TooltipButton
            className="min-h-11 sm:flex-1"
            disabled={waiting || review.isPending}
            disabledReason={disabledReason}
            loading={pending('intentional')}
            onClick={() => void decide('intentional')}
            tooltip={t('editor.translation.intentionalHint', { language })}
            variant="outline"
          >
            {t('editor.translation.markIntentional')}
          </TooltipButton>
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** Who decided what about this translation, and when. A starting point for tracking names nobody. */
function LastReview({ review }: { review: PageTranslationStatus['review'] }) {
  const { t } = useLocale();
  const { date: formatDate } = useFormatters();
  if (!review) return null;
  const date = formatDate(review.reviewedAt);
  const name = review.reviewedBy ? isolate(review.reviewedBy) : null;
  const text =
    review.decision === 'baseline'
      ? t('editor.translation.trackedSince', { date })
      : review.decision === 'intentional'
        ? name
          ? t('editor.translation.intentionalBy', { name, date })
          : t('editor.translation.intentionalOn', { date })
        : name
          ? t('editor.translation.reviewedBy', { name, date })
          : t('editor.translation.reviewedOn', { date });
  return <p className="min-w-0 break-words text-muted-foreground text-sm">{text}</p>;
}

function Changes({ changes, direction, language }: { changes: TranslationChanges; direction: 'ltr' | 'rtl'; language: string }) {
  const { t } = useLocale();
  const { diff, title, description, highlights } = changes;
  if (diff.status === 'no-baseline') return <p className="text-sm">{t('editor.translation.noBaseline')}</p>;
  if (diff.status === 'equal') return <p className="text-sm">{t('editor.translation.unchanged', { language })}</p>;
  return (
    <>
      {highlights ? <Highlights direction={direction} highlights={highlights} /> : null}
      <section className="flex min-w-0 flex-col gap-4">
        <h3 className="font-medium text-sm">{t('editor.translation.changes', { language })}</h3>
        {title ? <Passage direction={direction} heading={t('editor.pageSettings.pageTitle')} lines={replaced(title)} /> : null}
        {description ? <Passage direction={direction} heading={t('editor.pageSettings.description')} lines={replaced(description)} /> : null}
        {diff.status === 'changed' ? (
          diff.hunks.map((hunk, index) => (
            <Passage
              direction={direction}
              heading={hunk.heading ? <bdi>{hunk.heading}</bdi> : null}
              // biome-ignore lint/suspicious/noArrayIndexKey: passages of one immutable comparison have positional identity
              key={index}
              lines={hunk.lines}
            />
          ))
        ) : (
          <p className="text-sm">{t('editor.history.tooLarge')}</p>
        )}
      </section>
    </>
  );
}

const replaced = ({ before, after }: { before: string; after: string }): SourceDiffLine[] => [
  ...(before ? [{ kind: 'removed' as const, text: before }] : []),
  ...(after ? [{ kind: 'added' as const, text: after }] : []),
];

/** Lines of the source, in its own direction. Added and removed lines have a sign and a name, not only a colour. */
function Passage({ heading, lines, direction }: { heading: ReactNode; lines: SourceDiffLine[]; direction: 'ltr' | 'rtl' }) {
  const { t } = useLocale();
  return (
    <div className="min-w-0">
      {heading ? <p className="mb-1 break-words text-muted-foreground text-xs">{heading}</p> : null}
      <div className="whitespace-pre-wrap break-words rounded-lg bg-muted/40 py-2 text-sm leading-6" dir={direction}>
        {lines.map((line, index) => (
          // biome-ignore lint/a11y/useSemanticElements: diff text groups are not form fieldsets
          <div
            aria-label={line.kind === 'same' ? undefined : t(line.kind === 'added' ? 'editor.history.added' : 'editor.history.removed')}
            className={
              line.kind === 'added' ? 'bg-emerald-500/10 px-3' : line.kind === 'removed' ? 'bg-red-500/10 px-3' : 'px-3 text-muted-foreground'
            }
            // biome-ignore lint/suspicious/noArrayIndexKey: lines of one immutable comparison have positional identity
            key={index}
            role="group"
          >
            <span aria-hidden>{line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '− ' : '  '}</span>
            {line.text || ' '}
          </div>
        ))}
      </div>
    </div>
  );
}

/** The numbers, bold labels, code and links that changed: what a translation most often gets wrong. */
function Highlights({ highlights, direction }: { highlights: SourceHighlights; direction: 'ltr' | 'rtl' }) {
  const { t } = useLocale();
  const { number } = useFormatters();
  const changed = GROUPS.filter(({ group }) => highlights[group].removed.length + highlights[group].added.length > 0);
  if (changed.length === 0) return null;
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <h3 className="font-medium text-sm">{t('editor.translation.check')}</h3>
      <dl className="grid min-w-0 grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-[max-content_minmax(0,1fr)]">
        {changed.map(({ group, label }) => {
          const { removed, added, more } = highlights[group];
          const literal = group === 'code' || group === 'links';
          const value = (kind: 'removed' | 'added') => (text: string) => (
            <li className="flex min-w-0 gap-1.5" key={`${kind}:${text}`}>
              <span aria-hidden>{kind === 'added' ? '+' : '−'}</span>
              <span className="sr-only">{t(kind === 'added' ? 'editor.history.added' : 'editor.history.removed')}</span>
              <bdi className={literal ? 'min-w-0 break-all font-mono text-xs leading-5' : 'min-w-0 break-words'} dir={literal ? 'ltr' : direction}>
                {text}
              </bdi>
            </li>
          );
          return (
            <div className="contents" key={group}>
              <dt className="text-muted-foreground text-sm">{t(label)}</dt>
              <dd className="min-w-0 text-sm">
                <ul className="flex min-w-0 flex-col gap-1">
                  {removed.map(value('removed'))}
                  {added.map(value('added'))}
                  {more > 0 ? <li className="text-muted-foreground">{t('editor.translation.more', { count: number(more) })}</li> : null}
                </ul>
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}
