import { Button } from '@nibleaf/design-system/components/ui/button';
import { DataList, DataListSkeleton } from '@nibleaf/design-system/components/ui/data-list';
import { Popover, PopoverContent, PopoverDescription, PopoverTrigger } from '@nibleaf/design-system/components/ui/popover';
import { Skeleton } from '@nibleaf/design-system/components/ui/skeleton';
import { StatusBadge } from '@nibleaf/design-system/components/ui/status-badge';
import { TooltipButton } from '@nibleaf/design-system/components/ui/tooltip-button';
import { cn } from '@nibleaf/design-system/lib/utils';
import type { MessageKey } from '@nibleaf/i18n';
import { useT } from '@nibleaf/i18n/react';
import { READER_CHECK_LIMIT } from '@nibleaf/validators';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChevronDown, ExternalLink, Info, Plus } from 'lucide-react';
import { type ReactNode, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { toast } from 'sonner';
import { publishedPageUrl } from '@/components/project/deploy-pipeline';
import { friendlyErrorMessage } from '@/hooks/api';
import { ApiResponseError } from '@/hooks/api/client-helpers';
import { languagesQueryOptions, pagesQueryOptions } from '@/hooks/api/query-options';
import type { Project } from '@/hooks/api/types';
import type { SiteUrlOptions } from '@/lib/site-seo';
import { useDeleteReaderCheck, useUpdateReaderCheck } from '../api/mutations';
import { readerCheckResultsQueryOptions, readerChecksQueryOptions } from '../api/query-options';
import { orderChecks, type ReaderCheck, type ReaderCheckLanding, type ReaderCheckResult, withRenamedSection } from '../model/results';
import { ReaderCheckForm } from './reader-check-form';

const FIRST_ROWS = 5;
const NO_CHECKS: readonly ReaderCheck[] = [];

/** Keeps a title's own direction inside a translated sentence. */
const isolate = (value: string) => `\u2068${value}\u2069`;

const PROBLEM_TEXT: Record<NonNullable<ReaderCheckResult['problem']>, MessageKey> = {
  'page-missing': 'publish.questions.pageMissing',
  'page-not-searchable': 'publish.questions.pageNotSearchable',
  'language-not-served': 'publish.questions.languageNotServed',
  'section-missing': 'publish.questions.sectionMissing',
};

interface ReaderChecksProps {
  project: Project;
  /** Names the draft the panel is reviewing; a new one starts a new run. */
  stateHash: string | undefined;
  /** The panel's own checks have settled. */
  ready: boolean;
  site: SiteUrlOptions;
  /** Closes the panel when a link opens the editor. */
  onNavigate: () => void;
}

/** "Search questions" in the publish sheet: where each saved question lands in
 *  search, live and in the draft. Advisory; nothing here can block Publish. */
export function ReaderChecks({ project, stateHash, ready, site, onNavigate }: ReaderChecksProps) {
  const t = useT();
  const id = useId();
  const list = useQuery(readerChecksQueryOptions(project.id));
  const pages = useQuery(pagesQueryOptions(project.id));
  const languages = useQuery(languagesQueryOptions(project.id));
  const saved = list.data ?? NO_CHECKS;
  const run = useQuery({
    ...readerCheckResultsQueryOptions(project.id, stateHash, saved),
    enabled: ready && Boolean(stateHash) && saved.length > 0,
  });
  /** The open form: a new question, or the id of the one being edited. The rows
   *  keep the order they had then, so a finished run can't move or hide the form. */
  const [form, setForm] = useState<'new' | { edit: string; order: readonly string[] } | null>(null);
  const [showAll, setShowAll] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);

  const answerPages = (pages.data ?? []).filter((page) => page.kind === 'PAGE');
  // An older API without this feature answers 404: there is nothing to show.
  const unsupported = list.isLoadingError && list.error instanceof ApiResponseError && list.error.status === 404;
  if (unsupported || (pages.data && answerPages.length === 0)) return null;

  const loading = list.isPending || pages.isPending || languages.isPending;
  // A failed re-read keeps what is on screen, an open form included.
  const loadFailed = list.isLoadingError || pages.isLoadingError || languages.isLoadingError;
  const results = run.data?.status === 'ready' ? run.data : undefined;
  const rows = orderChecks(saved, results?.results ?? [], form !== null && form !== 'new' ? form.order : undefined);
  const visible = showAll ? rows : rows.slice(0, FIRST_ROWS);
  const waiting = run.isPending || (run.isPlaceholderData && results !== undefined);
  const readersNote = results ? READERS_NOTE[results.accessMode] : null;

  const closeForm = (saved: boolean) => {
    const editing = form !== null && form !== 'new' ? form.edit : null;
    flushSync(() => {
      setForm(null);
      // A saved question waits for its result at the end: don't hide it there.
      if (saved) setShowAll(true);
    });
    (editing ? document.getElementById(`${id}-${editing}`) : addButton.current)?.focus();
  };

  return (
    <section aria-labelledby={`${id}-heading`} className="flex flex-col gap-2" data-testid="reader-checks">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <h3 className="font-medium text-sm" id={`${id}-heading`}>
            {t('publish.questions.title')}
          </h3>
          {saved.length > 0 && readersNote ? <ReadersNote text={t(readersNote)} /> : null}
        </div>
        <TooltipButton
          disabled={loading || loadFailed || form === 'new' || saved.length >= READER_CHECK_LIMIT}
          disabledReason={saved.length >= READER_CHECK_LIMIT ? t('publish.questions.limit', { count: READER_CHECK_LIMIT }) : undefined}
          onClick={() => setForm('new')}
          ref={addButton}
          size="sm"
          type="button"
          variant="outline"
        >
          <Plus aria-hidden /> {t('publish.questions.add')}
        </TooltipButton>
      </div>
      {loading && !loadFailed ? (
        <DataListSkeleton bordered loadingLabel={t('common.loading')} rows={2} withLeading={false} />
      ) : loadFailed ? (
        <RetryLine
          message={t('publish.questions.loadFailed')}
          onRetry={() => {
            for (const query of [list, pages, languages]) if (query.isError) void query.refetch();
          }}
          retrying={list.isFetching || pages.isFetching || languages.isFetching}
        />
      ) : (
        <>
          {form === 'new' ? (
            <div className="rounded-xl border border-border bg-card">
              <ReaderCheckForm languages={languages.data ?? []} onClose={closeForm} pages={answerPages} project={project} />
            </div>
          ) : null}
          {rows.length > 0 ? (
            <DataList aria-labelledby={`${id}-heading`} bordered className="overflow-hidden">
              {visible.map(({ check, result }) => (
                <li key={check.id}>
                  {form !== null && form !== 'new' && form.edit === check.id ? (
                    <ReaderCheckForm check={check} languages={languages.data ?? []} onClose={closeForm} pages={answerPages} project={project} />
                  ) : (
                    <ReaderCheckRow
                      check={check}
                      onDeleted={() => addButton.current?.focus()}
                      onEdit={() => setForm({ edit: check.id, order: rows.map((row) => row.check.id) })}
                      onNavigate={onNavigate}
                      project={project}
                      result={result}
                      site={site}
                      toggleId={`${id}-${check.id}`}
                      waiting={waiting}
                    />
                  )}
                </li>
              ))}
            </DataList>
          ) : null}
          {visible.length < rows.length ? (
            <Button className="self-start" onClick={() => setShowAll(true)} size="sm" type="button" variant="ghost">
              {t('publish.questions.showMore')}
            </Button>
          ) : null}
          {run.isFetching ? (
            <p className="sr-only" role="status">
              {t('publish.questions.running')}
            </p>
          ) : null}
          {saved.length > 0 && run.isError ? (
            <RetryLine
              message={t(run.error instanceof ApiResponseError && run.error.status === 429 ? 'error.rateLimited' : 'publish.questions.failed')}
              onRetry={() => void run.refetch()}
              retrying={run.isFetching}
            />
          ) : null}
          {saved.length > 0 && run.data?.status === 'too-large' ? (
            <p className="text-muted-foreground text-xs">{t('publish.questions.tooLarge')}</p>
          ) : null}
        </>
      )}
    </section>
  );
}

function RetryLine({ message, onRetry, retrying }: { message: string; onRetry: () => void; retrying: boolean }) {
  const t = useT();
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" role="alert">
      <p>{message}</p>
      <Button loading={retrying} onClick={onRetry} size="sm" type="button" variant="outline">
        {t('error.tryAgain')}
      </Button>
    </div>
  );
}

/** Who the results are for, when they do not hold for every visitor. */
const READERS_NOTE = {
  PUBLIC: null,
  WORKSPACE: 'publish.questions.membersOnly',
  READERS: 'publish.questions.readersNote',
} as const satisfies Record<string, MessageKey | null>;

/** A tooltip on the heading that also opens by touch. */
function ReadersNote({ text }: { text: string }) {
  const t = useT();
  return (
    <Popover>
      <PopoverTrigger
        aria-label={t('analytics.metric.about', { metric: t('publish.questions.title') })}
        className="inline-grid size-6 shrink-0 cursor-pointer place-items-center rounded-full text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        openOnHover
      >
        <Info aria-hidden className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent align="start" aria-label={t('publish.questions.title')} className="w-64 max-w-[calc(100vw-2rem)] p-3">
        <PopoverDescription className="text-xs">{text}</PopoverDescription>
      </PopoverContent>
    </Popover>
  );
}

function ReaderCheckRow({
  check,
  result,
  waiting,
  toggleId,
  project,
  site,
  onEdit,
  onDeleted,
  onNavigate,
}: {
  check: ReaderCheck;
  result: ReaderCheckResult | undefined;
  /** A result is still to come, so its line keeps its place. */
  waiting: boolean;
  toggleId: string;
  project: Project;
  site: SiteUrlOptions;
  onEdit: () => void;
  onDeleted: () => void;
  onNavigate: () => void;
}) {
  const t = useT();
  const update = useUpdateReaderCheck(project.id);
  const [open, setOpen] = useState(false);
  const renamed = result?.renamedSection;
  return (
    <>
      <button
        aria-controls={`${toggleId}-details`}
        aria-expanded={open}
        className="flex w-full cursor-pointer items-start gap-3 px-4 py-3 text-start outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset sm:px-5"
        id={toggleId}
        onClick={() => setOpen((value) => !value)}
        type="button"
      >
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 break-words font-medium text-sm" dir="auto">
              {check.question}
            </span>
            {result && !result.problem && result.change === 'slipped' ? (
              <StatusBadge size="sm" tone="warning">
                {t('publish.questions.slipped')}
              </StatusBadge>
            ) : null}
          </span>
          {result ? (
            <span className={cn('mt-0.5 block text-sm', result.problem ? 'text-warning' : 'text-muted-foreground')}>{summaryOf(t, result)}</span>
          ) : waiting ? (
            <span className="mt-0.5 flex h-5 items-center">
              <Skeleton className="h-3.5 w-40" />
            </span>
          ) : null}
        </span>
        <ChevronDown aria-hidden className={cn('mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} />
      </button>
      {renamed ? (
        <div className="flex flex-wrap items-center gap-2 px-4 pb-3 text-sm sm:px-5">
          <p className="min-w-0 break-words">{t('publish.questions.renamed', { title: isolate(renamed.title) })}</p>
          <Button
            loading={update.isPending}
            onClick={() =>
              update.mutateAsync({ id: check.id, targets: withRenamedSection(check.targets, renamed) }).then(
                // The button goes away with the old heading: keep focus on its question.
                () => document.getElementById(toggleId)?.focus(),
                (error: unknown) => toast.error(friendlyErrorMessage(t, error, 'publish.questions.saveFailed')),
              )
            }
            size="sm"
            type="button"
            variant="outline"
          >
            {t('publish.questions.useHeading')}
          </Button>
        </div>
      ) : null}
      <div className="flex flex-col gap-3 px-4 pb-4 sm:px-5" hidden={!open} id={`${toggleId}-details`}>
        {result && (result.live?.lands || result.draft.lands) ? (
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
            {result.live ? (
              <Landing
                label={t('publish.questions.live')}
                landing={result.live}
                notFound={result.live.rank === null && result.draft.rank !== null}
                link={(lands, text) => (
                  <a
                    className="inline-flex max-w-full items-center gap-1 text-primary underline"
                    href={`${publishedPageUrl(project.id, lands, site)}${lands.section ? `#${encodeURIComponent(lands.section.id)}` : ''}`}
                    rel="noreferrer"
                    target="_blank"
                  >
                    <bdi className="min-w-0 break-words">{text}</bdi>
                    <ExternalLink aria-hidden className="size-3.5 shrink-0" />
                  </a>
                )}
              />
            ) : null}
            <Landing
              label={t('publish.questions.draft')}
              landing={result.draft}
              link={(lands, text) => (
                <Link
                  className="text-primary underline"
                  onClick={onNavigate}
                  params={{ projectId: project.id }}
                  search={{ page: lands.pageId }}
                  to="/app/projects/$projectId/editor"
                >
                  <bdi className="break-words">{text}</bdi>
                </Link>
              )}
            />
          </dl>
        ) : null}
        <RowActions checkId={check.id} onDeleted={onDeleted} onEdit={onEdit} projectId={project.id} />
      </div>
    </>
  );
}

const summaryOf = (t: ReturnType<typeof useT>, { problem, change, live, draft }: ReaderCheckResult): string => {
  if (problem) return t(PROBLEM_TEXT[problem]);
  if (draft.rank === null || !draft.lands) return t('publish.questions.notFound');
  // A result can slip to another section while its position rises, or the
  // reverse: then the place it opens is the news, not the position.
  if (live?.rank && live.rank !== draft.rank && change === (draft.rank > live.rank ? 'slipped' : 'improved'))
    return t('publish.questions.moved', { from: live.rank, to: draft.rank });
  return t('publish.questions.rank', { rank: draft.rank, place: isolate(draft.lands.section?.title ?? draft.lands.title) });
};

/** Where search sends a reader in one version of the site. `notFound` says that
 *  the answer is not there, when the row itself doesn't. */
function Landing({
  label,
  landing,
  notFound = false,
  link,
}: {
  label: string;
  landing: ReaderCheckLanding;
  notFound?: boolean;
  link: (lands: NonNullable<ReaderCheckLanding['lands']>, text: string) => ReactNode;
}) {
  const t = useT();
  const { lands, rank } = landing;
  if (!lands && !notFound) return null;
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 flex-col items-start">
        {notFound ? <span>{t('publish.questions.notFound')}</span> : null}
        {lands ? link(lands, rank === null ? t('publish.questions.rank', { rank: 1, place: isolate(lands.title) }) : lands.title) : null}
        {lands?.section ? <bdi className="break-words text-muted-foreground">{lands.section.title}</bdi> : null}
      </dd>
    </>
  );
}

/** Edit and Delete. Delete asks in place: the panel is already a dialog. */
function RowActions({ checkId, projectId, onEdit, onDeleted }: { checkId: string; projectId: string; onEdit: () => void; onDeleted: () => void }) {
  const t = useT();
  const remove = useDeleteReaderCheck(projectId);
  const [confirming, setConfirming] = useState(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const ask = (next: boolean) => {
    flushSync(() => setConfirming(next));
    (next ? keepButton : deleteButton).current?.focus();
  };
  if (confirming) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <p className="me-1 text-sm" role="status">
          {t('publish.questions.deleteConfirm')}
        </p>
        <Button
          loading={remove.isPending}
          // Not mutate's own callbacks: they are dropped once the deleted row is gone.
          onClick={() =>
            remove
              .mutateAsync(checkId)
              .then(onDeleted, (error: unknown) => toast.error(friendlyErrorMessage(t, error, 'publish.questions.deleteFailed')))
          }
          size="sm"
          type="button"
          variant="destructive"
        >
          {t('publish.questions.delete')}
        </Button>
        <Button disabled={remove.isPending} onClick={() => ask(false)} ref={keepButton} size="sm" type="button" variant="outline">
          {t('publish.questions.keep')}
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap gap-2">
      <Button onClick={onEdit} size="sm" type="button" variant="outline">
        {t('publish.questions.edit')}
      </Button>
      <Button onClick={() => ask(true)} ref={deleteButton} size="sm" type="button" variant="ghost">
        {t('publish.questions.delete')}
      </Button>
    </div>
  );
}
