import { Button } from '@nibleaf/design-system/components/ui/button';
import { DataList, DataListSkeleton } from '@nibleaf/design-system/components/ui/data-list';
import { TooltipButton } from '@nibleaf/design-system/components/ui/tooltip-button';
import { cn } from '@nibleaf/design-system/lib/utils';
import type { MessageKey } from '@nibleaf/i18n';
import { useT } from '@nibleaf/i18n/react';
import { READER_CHECK_LIMIT } from '@nibleaf/validators';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChevronDown, ExternalLink, Plus } from 'lucide-react';
import { type ReactNode, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { toast } from 'sonner';
import { type CheckResult, CheckRow, InlineConfirm, ResultSkeleton, ROW_STEP, SHEET_TOAST, ShowMore } from '@/components/project/check-row';
import { publishedPageUrl } from '@/components/project/deploy-pipeline';
import { RetryLine } from '@/components/project/retry-line';
import { friendlyErrorMessage } from '@/hooks/api';
import { ApiResponseError } from '@/hooks/api/client-helpers';
import { languagesQueryOptions, pagesQueryOptions } from '@/hooks/api/query-options';
import type { Project } from '@/hooks/api/types';
import { useFormatters } from '@/lib/format';
import type { SiteUrlOptions } from '@/lib/site-seo';
import { useDeleteReaderCheck, useUpdateReaderCheck } from '../api/mutations';
import { readerCheckResultsQueryOptions, readerChecksQueryOptions } from '../api/query-options';
import {
  hasSlipped,
  needsAttention,
  orderChecks,
  type ReaderCheck,
  type ReaderCheckLanding,
  type ReaderCheckResult,
  withRenamedSection,
} from '../model/results';
import { ReaderCheckForm } from './reader-check-form';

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
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** "Search questions", a row of the publish sheet's checks: where each saved
 *  question lands in search, live and in the draft. Advisory; nothing here can
 *  block Publish. */
export function ReaderChecks({ project, stateHash, ready, site, onNavigate, open, onOpenChange }: ReaderChecksProps) {
  const t = useT();
  const { count } = useFormatters();
  const id = useId();
  const list = useQuery(readerChecksQueryOptions(project.id));
  const pages = useQuery(pagesQueryOptions(project.id));
  const languages = useQuery(languagesQueryOptions(project.id));
  const saved = list.data ?? NO_CHECKS;
  const run = useQuery({
    ...readerCheckResultsQueryOptions(project.id, stateHash, saved),
    enabled: ready && Boolean(stateHash) && saved.length > 0,
  });
  /** The open form: a new question, or the id of the one being edited. */
  const [form, setForm] = useState<'new' | { edit: string } | null>(null);
  /** The order the questions had when the row was opened. They keep it while they
   *  are on screen, so results that arrive never move a question or a form. */
  const [order, setOrder] = useState<readonly string[] | null>(null);
  const [shown, setShown] = useState(ROW_STEP);
  const addButton = useRef<HTMLButtonElement>(null);

  const answerPages = (pages.data ?? []).filter((page) => page.kind === 'PAGE');
  // An older API without this feature answers 404: there is nothing to show.
  const unsupported = list.isLoadingError && list.error instanceof ApiResponseError && list.error.status === 404;
  if (unsupported || (pages.data && answerPages.length === 0)) return null;

  const loading = list.isPending || pages.isPending || languages.isPending;
  // A failed re-read keeps what is on screen, an open form included.
  const loadFailed = list.isLoadingError || pages.isLoadingError || languages.isLoadingError;
  const results = run.data?.status === 'ready' ? run.data : undefined;
  const rows = orderChecks(saved, results?.results ?? [], order ?? undefined);
  if (open && !order && list.data) setOrder(rows.map((row) => row.check.id));
  if (!open && order && !form) setOrder(null);
  const waiting = run.isPending || (run.isPlaceholderData && results !== undefined);
  const readersNote = results ? READERS_NOTE[results.accessMode] : null;

  const summary = (): CheckResult | 'loading' | undefined => {
    if (loadFailed) return { text: t('publish.checks.notChecked'), tone: 'warning' };
    if (loading) return 'loading';
    if (saved.length === 0) return undefined;
    if (waiting) return 'loading';
    if (!results) return { text: t('publish.checks.notChecked'), tone: 'warning' };
    // Only the saved questions: a kept run can still hold the result of one that was deleted.
    const attention = rows.flatMap(({ result }) => (result && needsAttention(result) ? [result] : []));
    if (attention.length === 0) return { text: t('publish.questions.noProblems'), tone: 'muted' };
    return {
      text: t(attention.every(hasSlipped) ? 'publish.questions.slippedCount' : 'publish.questions.attentionCount', {
        ...count(attention.length),
        total: count(saved.length).count,
      }),
      tone: 'warning',
    };
  };

  const closeForm = () => {
    const editing = form !== null && form !== 'new' ? form.edit : null;
    flushSync(() => setForm(null));
    (editing ? document.getElementById(`${id}-${editing}`) : addButton.current)?.focus();
  };

  return (
    <div data-testid="reader-checks">
      {/* Outside the row's panel, so it is announced while the row is closed too. */}
      {run.isFetching ? (
        <p className="sr-only" role="status">
          {t('publish.questions.running')}
        </p>
      ) : null}
      <CheckRow id="search-questions" keepMounted onOpenChange={onOpenChange} open={open} result={summary()} title={t('publish.questions.title')}>
        {loading && !loadFailed ? (
          <DataListSkeleton loadingLabel={t('common.loading')} rows={2} withLeading={false} />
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
            <TooltipButton
              className="self-start pointer-coarse:min-h-11"
              disabled={form === 'new' || saved.length >= READER_CHECK_LIMIT}
              disabledReason={saved.length >= READER_CHECK_LIMIT ? t('publish.questions.limit', { count: READER_CHECK_LIMIT }) : undefined}
              onClick={() => setForm('new')}
              ref={addButton}
              size="sm"
              type="button"
              variant="outline"
            >
              <Plus aria-hidden /> {t('publish.questions.add')}
            </TooltipButton>
            {form === 'new' ? <ReaderCheckForm languages={languages.data ?? []} onClose={closeForm} pages={answerPages} project={project} /> : null}
            {rows.length > 0 ? (
              <DataList aria-label={t('publish.questions.title')} className="divide-y-0" id={`${id}-list`}>
                {rows.slice(0, shown).map(({ check, result }) => (
                  <li data-row key={check.id}>
                    {form !== null && form !== 'new' && form.edit === check.id ? (
                      <ReaderCheckForm check={check} languages={languages.data ?? []} onClose={closeForm} pages={answerPages} project={project} />
                    ) : (
                      <ReaderCheckRow
                        check={check}
                        onDeleted={() => addButton.current?.focus()}
                        onEdit={() => setForm({ edit: check.id })}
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
            <ShowMore listId={`${id}-list`} onShow={setShown} shown={shown} total={rows.length} />
            {/* Under the questions: these arrive after them and must not push them down. */}
            {saved.length > 0 && readersNote ? <p className="text-muted-foreground text-sm">{t(readersNote)}</p> : null}
            {saved.length > 0 && run.isError ? (
              <RetryLine
                message={t(run.error instanceof ApiResponseError && run.error.status === 429 ? 'error.rateLimited' : 'publish.questions.failed')}
                onRetry={() => void run.refetch()}
                retrying={run.isFetching}
              />
            ) : null}
            {saved.length > 0 && run.data?.status === 'too-large' ? (
              <p className="text-muted-foreground text-sm">{t('publish.questions.tooLarge')}</p>
            ) : null}
          </>
        )}
      </CheckRow>
    </div>
  );
}

/** Who the results are for, when they do not hold for every visitor. */
const READERS_NOTE = {
  PUBLIC: null,
  WORKSPACE: 'publish.questions.membersOnly',
  READERS: 'publish.questions.readersNote',
} as const satisfies Record<string, MessageKey | null>;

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
        className="group flex w-full cursor-pointer items-start gap-3 rounded-sm py-2 text-start text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        id={toggleId}
        onClick={() => setOpen((value) => !value)}
        type="button"
      >
        <span className="min-w-0 flex-1">
          <span className="block break-words" dir="auto">
            {check.question}
          </span>
          {/* One line in every state, so a result that arrives or fails never moves the rows below. */}
          <span
            className={cn('flex min-h-5 min-w-0 items-center gap-2', result && needsAttention(result) ? 'text-warning' : 'text-muted-foreground')}
          >
            {result ? (
              <>
                {hasSlipped(result) ? <span className="shrink-0">{t('publish.questions.slipped')}</span> : null}
                <span className={open ? 'break-words' : 'truncate'}>{summaryOf(t, result)}</span>
              </>
            ) : waiting ? (
              <ResultSkeleton className="h-3.5 w-40" />
            ) : (
              t('publish.checks.notChecked')
            )}
          </span>
        </span>
        <ChevronDown
          aria-hidden
          className={cn('mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-hover:text-foreground', open && 'rotate-180')}
        />
      </button>
      <div className="flex flex-col gap-3 pt-1 pb-3" hidden={!open} id={`${toggleId}-details`}>
        {renamed ? (
          <Button
            className="self-start pointer-coarse:min-h-11"
            loading={update.isPending}
            onClick={() =>
              update.mutateAsync({ id: check.id, targets: withRenamedSection(check.targets, renamed) }).then(
                // The button goes away with the old heading: keep focus on its question.
                () => document.getElementById(toggleId)?.focus(),
                (error: unknown) => toast.error(friendlyErrorMessage(t, error, 'publish.questions.saveFailed'), SHEET_TOAST),
              )
            }
            size="sm"
            type="button"
            variant="outline"
          >
            {t('publish.questions.useHeading')}
          </Button>
        ) : null}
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

const summaryOf = (t: ReturnType<typeof useT>, { problem, renamedSection, change, live, draft }: ReaderCheckResult): string => {
  if (problem) return t(PROBLEM_TEXT[problem]);
  if (renamedSection) return t('publish.questions.renamed', { title: isolate(renamedSection.title) });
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
  if (confirming) {
    return (
      <InlineConfirm
        cancelLabel={t('publish.questions.keep')}
        confirmLabel={t('publish.questions.delete')}
        destructive
        loading={remove.isPending}
        onCancel={() => {
          flushSync(() => setConfirming(false));
          deleteButton.current?.focus();
        }}
        // Not mutate's own callbacks: they are dropped once the deleted row is gone.
        onConfirm={() =>
          void remove
            .mutateAsync(checkId)
            .then(onDeleted, (error: unknown) => toast.error(friendlyErrorMessage(t, error, 'publish.questions.deleteFailed'), SHEET_TOAST))
        }
        question={t('publish.questions.deleteConfirm')}
      />
    );
  }
  return (
    <div className="flex flex-wrap gap-2">
      <Button className="pointer-coarse:min-h-11" onClick={onEdit} size="sm" type="button" variant="outline">
        {t('publish.questions.edit')}
      </Button>
      <Button className="pointer-coarse:min-h-11" onClick={() => setConfirming(true)} ref={deleteButton} size="sm" type="button" variant="ghost">
        {t('publish.questions.delete')}
      </Button>
    </div>
  );
}
