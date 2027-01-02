import { ActionDialog } from '@nibleaf/design-system/components/ui/action-dialog';
import { Button } from '@nibleaf/design-system/components/ui/button';
import { Callout } from '@nibleaf/design-system/components/ui/callout';
import { DataList, DataListItem, DataListSkeleton } from '@nibleaf/design-system/components/ui/data-list';
import { EmptyState } from '@nibleaf/design-system/components/ui/empty-state';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@nibleaf/design-system/components/ui/sheet';
import { Skeleton } from '@nibleaf/design-system/components/ui/skeleton';
import { StatusBadge } from '@nibleaf/design-system/components/ui/status-badge';
import { Tabs, TabsList, TabsTrigger } from '@nibleaf/design-system/components/ui/tabs';
import { TooltipButton } from '@nibleaf/design-system/components/ui/tooltip-button';
import { isRtl } from '@nibleaf/i18n';
import { useLocale } from '@nibleaf/i18n/react';
import type { PageHistoryEntry } from '@nibleaf/shared/page-history';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { History } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { ApiResponseError } from '@/hooks/api/client-helpers';
import { invalidatePageRevisions } from '@/hooks/api/page-cache';
import { pageHistoryComparisonQueryOptions, pageHistoryQueryOptions, restorePageHistory } from '@/hooks/api/page-history';
import { queryKeys } from '@/hooks/api/query-keys';
import type { Page, PageNode } from '@/hooks/api/types';
import { localeTag } from '@/lib/format';
import { isEditorRevisionConflict } from './editor-draft';

export default function PageHistoryPanel({
  projectId,
  page,
  canRestore,
  onClose,
  onRestored,
}: {
  projectId: string;
  page: PageNode;
  canRestore: boolean;
  onClose: () => void;
  onRestored: (page: Page) => void;
}) {
  const { t, locale } = useLocale();
  const group = page.kind === 'GROUP';
  const errorMessage = t(group ? 'error.title' : 'editor.history.error');
  const qc = useQueryClient();
  const [source, setSource] = useState<'revision' | 'published'>('revision');
  const [selected, setSelected] = useState<PageHistoryEntry | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [restoreConflict, setRestoreConflict] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const history = useInfiniteQuery(pageHistoryQueryOptions(projectId, page.id, source));
  const comparison = useQuery(
    pageHistoryComparisonQueryOptions(projectId, page.id, selected ? { source: selected.source, entryId: selected.id } : null, page.updatedAt),
  );
  const entries = history.data?.pages.flatMap((batch) => batch.entries) ?? [];
  // Set when a Trash restore could not bring back all of this page's history.
  const trimmed = source === 'revision' ? history.data?.pages[0]?.trimmedFromTrash : undefined;
  // A failed refetch can leave the previous draft's timestamp in the query cache.
  const compared = comparison.isSuccess && comparison.fetchStatus === 'idle' ? comparison.data : undefined;
  const unchanged = compared?.diff.status === 'equal' && compared.title.before === compared.title.after;
  const disabledReason = !canRestore
    ? t(group ? 'access.viewOnly.title' : 'editor.history.viewOnly')
    : !selected || !compared
      ? t('editor.history.pick')
      : unchanged
        ? t('editor.history.noChanges')
        : undefined;
  const date = (value: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));

  return (
    <>
      <Sheet
        open
        onOpenChange={(open) => {
          if (!open && !restoring) onClose();
        }}
        disablePointerDismissal={restoring}
      >
        <SheetContent
          side={isRtl(locale) ? 'left' : 'right'}
          showCloseButton={!restoring}
          className="gap-0 data-[side=left]:w-full data-[side=right]:w-full data-[side=left]:sm:max-w-3xl data-[side=right]:sm:max-w-3xl"
          dir={isRtl(locale) ? 'rtl' : 'ltr'}
        >
          <SheetHeader className="border-b pe-14">
            <SheetTitle>{t('editor.history.title')}</SheetTitle>
            <SheetDescription>{t('editor.history.description')}</SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6">
            <Tabs
              value={source}
              onValueChange={(value) => {
                setSource(value as typeof source);
                setSelected(null);
                setRestoreConflict(false);
              }}
            >
              <TabsList className="mb-4 h-auto w-full flex-wrap">
                <TabsTrigger value="revision" className="min-h-11 flex-1">
                  {t('editor.history.revisions')}
                </TabsTrigger>
                <TabsTrigger value="published" className="min-h-11 flex-1">
                  {t('editor.history.published')}
                </TabsTrigger>
              </TabsList>
            </Tabs>
            {trimmed ? (
              <Callout className="mb-4" data-testid="history-trimmed-from-trash" tone="info">
                {t('editor.history.trimmedFromTrash', {
                  kept: new Intl.NumberFormat(localeTag(locale)).format(trimmed.kept),
                  total: new Intl.NumberFormat(localeTag(locale)).format(trimmed.total),
                })}
              </Callout>
            ) : null}
            {history.isPending ? (
              <DataListSkeleton loadingLabel={t('common.loading')} withLeading={false} bordered />
            ) : history.isError ? (
              <EmptyState title={errorMessage} action={<Button onClick={() => void history.refetch()}>{t('common.retry')}</Button>} />
            ) : entries.length === 0 ? (
              <EmptyState icon={<History />} title={t('editor.history.empty')} description={t('editor.history.emptyDescription')} />
            ) : (
              <DataList bordered aria-label={t(source === 'revision' ? 'editor.history.revisions' : 'editor.history.published')}>
                {entries.map((entry) => (
                  <DataListItem
                    key={entry.id}
                    className={selected?.id === entry.id ? 'bg-muted/50' : undefined}
                    title={<span dir="auto">{entry.title}</span>}
                    badges={
                      entry.source === 'published' ? (
                        <StatusBadge tone="success">{t('editor.history.version', { version: entry.version ?? 0 })}</StatusBadge>
                      ) : entry.reason === 'before-restore' ? (
                        <StatusBadge tone="neutral">{t('editor.history.beforeRestore')}</StatusBadge>
                      ) : group ? null : (
                        <StatusBadge tone="neutral">{t('editor.history.autosave')}</StatusBadge>
                      )
                    }
                    description={<span>{entry.author ?? t('editor.history.unknownAuthor')}</span>}
                    meta={
                      <>
                        <time dateTime={entry.createdAt}>{date(entry.createdAt)}</time>
                        <span>{t('editor.history.bytes', { bytes: new Intl.NumberFormat(locale).format(entry.contentBytes) })}</span>
                      </>
                    }
                    trailing={
                      <TooltipButton
                        tooltip={t('editor.history.compare')}
                        variant={selected?.id === entry.id ? 'secondary' : 'outline'}
                        className="min-h-11"
                        aria-pressed={selected?.id === entry.id}
                        onClick={() => {
                          setSelected(entry);
                          setRestoreConflict(false);
                        }}
                      >
                        {t('editor.history.compare')}
                      </TooltipButton>
                    }
                  />
                ))}
              </DataList>
            )}
            {history.hasNextPage ? (
              <Button
                variant="outline"
                className="mt-3 min-h-11 w-full"
                loading={history.isFetchingNextPage}
                onClick={() => void history.fetchNextPage()}
              >
                {t('editor.history.more')}
              </Button>
            ) : null}
            {selected ? (
              <section className="mt-6 min-w-0" aria-label={t('editor.history.diff')} aria-live="polite">
                <h3 className="font-medium text-sm">{t('editor.history.diff')}</h3>
                {restoreConflict ? (
                  <Callout className="my-3" tone="warning" urgent>
                    {t('editor.history.restoreConflict')}
                  </Callout>
                ) : null}
                <p className="mt-1 text-muted-foreground text-xs">{t('editor.history.diffDirection')}</p>
                {comparison.isPending || comparison.isFetching ? (
                  <Skeleton className="mt-3 h-48 w-full" />
                ) : comparison.isError ? (
                  <EmptyState title={errorMessage} action={<Button onClick={() => void comparison.refetch()}>{t('common.retry')}</Button>} />
                ) : compared ? (
                  <>
                    {compared.title.before !== compared.title.after ? (
                      <div className="mt-3 rounded-lg border p-3 text-sm">
                        <p className="break-words">
                          <span className="inline-block w-5">− </span>
                          <bdi dir="auto">{compared.title.before}</bdi>
                        </p>
                        <p className="break-words">
                          <span className="inline-block w-5">+ </span>
                          <bdi dir="auto">{compared.title.after}</bdi>
                        </p>
                      </div>
                    ) : null}
                    {compared.diff.status === 'too-large' ? (
                      <EmptyState title={t(group ? 'publishes.tooLarge' : 'editor.history.tooLarge')} />
                    ) : unchanged ? (
                      <EmptyState title={t('editor.history.noChanges')} />
                    ) : group && compared.diff.status === 'equal' ? null : (
                      <section
                        className="mt-3 max-h-[45vh] overflow-auto whitespace-pre rounded-lg border bg-muted/20 py-3 font-mono text-xs leading-6"
                        aria-label={t('editor.history.diff')}
                      >
                        {compared.diff.lines.map((line, index) => (
                          // biome-ignore lint/a11y/useSemanticElements: diff text groups are not form fieldsets
                          <div
                            // biome-ignore lint/suspicious/noArrayIndexKey: immutable server diff lines have positional identity
                            key={index}
                            role="group"
                            aria-label={
                              line.kind === 'same' ? undefined : t(line.kind === 'added' ? 'editor.history.added' : 'editor.history.removed')
                            }
                            className={
                              line.kind === 'added'
                                ? 'bg-emerald-500/10 px-3'
                                : line.kind === 'removed'
                                  ? 'bg-red-500/10 px-3'
                                  : 'px-3 text-muted-foreground'
                            }
                          >
                            <span aria-hidden className="inline-block w-5">
                              {line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '− ' : '  '}
                            </span>
                            <bdi dir="auto">{line.text || ' '}</bdi>
                          </div>
                        ))}
                      </section>
                    )}
                  </>
                ) : null}
              </section>
            ) : entries.length > 0 ? (
              <p className="py-6 text-center text-muted-foreground text-sm">{t('editor.history.pick')}</p>
            ) : null}
          </div>
          <div className="border-t p-4">
            <TooltipButton className="min-h-11 w-full" disabledReason={disabledReason} onClick={() => setConfirming(true)}>
              {t('editor.history.restore')}
            </TooltipButton>
          </div>
        </SheetContent>
      </Sheet>
      <ActionDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t('editor.history.restore')}
        description={t('editor.history.confirm')}
        confirmLabel={t('editor.history.restore')}
        cancelLabel={t('common.cancel')}
        fallbackErrorMessage={errorMessage}
        errorMessage={(error) => {
          if (!(error instanceof ApiResponseError)) return;
          if (error.code === 'page:group_restore_content') return t('editor.history.groupRestoreContent');
          if (error.reason === 'history_snapshot_too_large') return t('editor.history.snapshotTooLarge');
        }}
        onConfirm={async () => {
          if (!selected || !compared || !canRestore || unchanged) return;
          setRestoreConflict(false);
          setRestoring(true);
          try {
            const saved = await restorePageHistory(projectId, page.id, { source: selected.source, entryId: selected.id }, compared.expectedUpdatedAt);
            await invalidatePageRevisions(qc, projectId, page.id, 'none');
            await qc.cancelQueries({ queryKey: queryKeys.pages.detail(projectId, page.id), exact: true });
            qc.setQueryData(queryKeys.pages.detail(projectId, page.id), saved);
            onRestored(saved);
            void qc.invalidateQueries({ queryKey: queryKeys.pages.allForProject(projectId) });
            void qc.invalidateQueries({ queryKey: queryKeys.deployments.changes(projectId) });
            toast.success(group ? t('editor.trash.restored', { title: saved.title }) : t('editor.history.restored'));
          } catch (error) {
            if (!(error instanceof ApiResponseError) || error.status !== 409 || !isEditorRevisionConflict(error)) throw error;
            setConfirming(false);
            setRestoreConflict(true);
            void comparison.refetch();
          } finally {
            setRestoring(false);
          }
        }}
      />
    </>
  );
}
