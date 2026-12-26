import { Button } from '@nibleaf/design-system/components/ui/button';
import { DataList, RowActions, RowActionsItem } from '@nibleaf/design-system/components/ui/data-list';
import { Skeleton } from '@nibleaf/design-system/components/ui/skeleton';
import { cn } from '@nibleaf/design-system/lib/utils';
import type { MessageKey } from '@nibleaf/i18n';
import { useLocale, useT } from '@nibleaf/i18n/react';
import type { ReaderProblem, ReaderProblemEvidence, ReaderProblemPage } from '@nibleaf/validators';
import { Link, useNavigate } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { type ComponentProps, type ReactNode, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { toast } from 'sonner';
import { useLanguages } from '@/hooks/api';
import { isolate } from '@/lib/bidi';
import { useFormatters } from '@/lib/format';
import { copyToClipboard } from '@/lib/invitations';
import { languageName } from '@/lib/language-name';
import { useDismissReaderProblem, useRestoreReaderProblem } from '../api/hooks';
import { attentionActions, attentionRows, FIRST_ROWS, missingTerm } from '../model/attention';
import { ChoosePageDialog } from './choose-page-dialog';
import { WritePageDialog } from './write-page-dialog';

const EVIDENCE: Record<ReaderProblemEvidence['type'], MessageKey> = {
  zero_results: 'overview.attention.zeroResults',
  no_clicks: 'overview.attention.noClicks',
  unanswered: 'overview.attention.unanswered',
  answer_not_helpful: 'overview.attention.answerNotHelpful',
  page_not_helpful: 'overview.attention.pageNotHelpful',
};

type LinkProps = Omit<ComponentProps<'a'>, 'href'> & { projectId: string };

const EditorLink = ({ projectId, pageId, ...props }: LinkProps & { pageId: string }) => (
  <Link {...props} params={{ projectId }} search={{ page: pageId }} to="/app/projects/$projectId/editor" />
);
const PageAnalyticsLink = ({ projectId, path, ...props }: LinkProps & { path: string }) => (
  <Link {...props} params={{ projectId }} search={{ path }} to="/app/projects/$projectId/analytics/pages" />
);
const ConversationLink = ({ projectId, conversation, ...props }: LinkProps & { conversation: string }) => (
  <Link {...props} params={{ projectId }} search={{ tab: 'gaps', range: '30d', conversation }} to="/app/projects/$projectId/ai" />
);

const ROW = 'flex min-w-0 flex-1 items-center gap-3 rounded-md py-3 text-start -ms-3 ps-3 pe-3';
const ROW_ACTION = cn(ROW, 'cursor-pointer outline-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50');

/** The step sits under the problem on a narrow page and beside it on a wide one. */
const ROW_COLUMNS = 'flex min-w-0 flex-1 flex-col gap-x-6 gap-y-1 @2xl/inset:flex-row @2xl/inset:items-center';
/** Kept without a menu too, so every row ends at the same place. */
const MENU_SPACE = 'w-8 shrink-0 pointer-coarse:w-10';

/**
 * A custom domain that isn't connected yet, then what readers couldn't find or
 * didn't find helpful, as rows that each open their next step. Viewers can only look closer. Dismissing hides a problem
 * from the whole team, with Undo.
 */
export function NeedsAttention({
  projectId,
  problems,
  connectingDomain,
  viewOnly,
  onDismissing,
}: {
  projectId: string;
  problems: ReaderProblem[];
  /** Only for someone who can finish its setup. */
  connectingDomain: string | undefined;
  viewOnly: boolean;
  /** A row is about to leave with the menu button that has focus. */
  onDismissing: () => void;
}) {
  const t = useT();
  const { locale } = useLocale();
  const navigate = useNavigate();
  const headingId = useId();
  const onceId = useId();
  const list = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [dialog, setDialog] = useState<{ kind: 'write' | 'choose'; problem: ReaderProblem } | null>(null);
  const { data: languages } = useLanguages(projectId);
  const restore = useRestoreReaderProblem(projectId);
  const dismiss = useDismissReaderProblem(projectId, (problem) =>
    toast.success(t('overview.attention.dismissed'), {
      action: { label: t('editor.toolbar.undo'), onClick: () => restore.mutate(problem) },
    }),
  );
  const { repeated, once, more } = attentionRows(problems, expanded);

  const showMore = () => {
    const actionable = () => list.current?.querySelectorAll<HTMLElement>('[data-attention-row]') ?? [];
    const shown = actionable().length;
    flushSync(() => setExpanded(true));
    // The button is gone: go on from the first row it revealed.
    actionable()[shown]?.focus();
  };
  const copyTerm = async (problem: ReaderProblem) => {
    const term = missingTerm(problem);
    if (term !== null && (await copyToClipboard(term))) toast.success(t('overview.attention.copied', { term: isolate(term) }));
  };
  const leading = repeated.length > 0 || connectingDomain !== undefined;
  const severalLanguages = (languages?.length ?? 0) > 1;

  const row = (problem: ReaderProblem) => (
    <ProblemRow
      key={problem.id}
      languageLabel={(code) => (severalLanguages ? languageName(code, languages, locale) : undefined)}
      onChoose={() => setDialog({ kind: 'choose', problem })}
      onDismiss={() => {
        onDismissing();
        dismiss.mutate(problem);
      }}
      onOpenPage={() => void copyTerm(problem)}
      onWrite={() => setDialog({ kind: 'write', problem })}
      problem={problem}
      projectId={projectId}
      viewOnly={viewOnly}
    />
  );

  return (
    <section aria-labelledby={headingId} ref={list}>
      <h2 className="font-semibold text-lg" id={headingId}>
        {t('overview.attention.title')}
      </h2>
      {leading ? (
        <DataList aria-labelledby={headingId} className="mt-2">
          {connectingDomain === undefined ? null : <DomainRow domain={connectingDomain} projectId={projectId} />}
          {repeated.map(row)}
        </DataList>
      ) : null}
      {once.length > 0 ? (
        <>
          <h3 className={cn('font-semibold text-sm', leading ? 'mt-8' : 'mt-4')} id={onceId}>
            {t('overview.attention.oneReader')}
          </h3>
          <DataList aria-labelledby={onceId} className="mt-1">
            {once.map(row)}
          </DataList>
        </>
      ) : null}
      {more ? (
        <Button className="mt-3" onClick={showMore} size="sm" type="button" variant="outline">
          {t('overview.attention.showMore')}
        </Button>
      ) : null}
      {dialog?.kind === 'write' ? <WritePageDialog onClose={() => setDialog(null)} problem={dialog.problem} projectId={projectId} /> : null}
      {dialog?.kind === 'choose' ? (
        <ChoosePageDialog
          languageLabel={(id) => (severalLanguages ? languages?.find((language) => language.id === id)?.label : undefined)}
          onChoose={(page) => {
            void copyTerm(dialog.problem);
            void navigate({ to: '/app/projects/$projectId/editor', params: { projectId }, search: { page } });
          }}
          onClose={() => setDialog(null)}
          projectId={projectId}
        />
      ) : null}
    </section>
  );
}

/** The live site still opens at its default address until this is finished. */
function DomainRow({ projectId, domain }: { projectId: string; domain: string }) {
  const t = useT();
  return (
    <li className="flex min-w-0 items-center gap-1">
      <Link className={ROW_ACTION} data-attention-row="" params={{ projectId }} search={{ section: 'domain' }} to="/app/projects/$projectId/settings">
        <RowContent label={t('overview.live.finishSetup')} text={domain}>
          <span>{t('overview.attention.domainNotConnected')}</span>
        </RowContent>
      </Link>
      <div className={MENU_SPACE} />
    </li>
  );
}

function ProblemRow({
  projectId,
  problem,
  viewOnly,
  languageLabel,
  onOpenPage,
  onWrite,
  onChoose,
  onDismiss,
}: {
  projectId: string;
  problem: ReaderProblem;
  viewOnly: boolean;
  /** Undefined on a site with one language. */
  languageLabel: (code: string) => string | undefined;
  onOpenPage: () => void;
  onWrite: () => void;
  onChoose: () => void;
  onDismiss: () => void;
}) {
  const t = useT();
  const { count } = useFormatters();
  const { step, menu } = attentionActions(problem, viewOnly);
  const { subject } = problem;

  const improveLabel = (page: ReaderProblemPage) =>
    // A page row already names its page.
    subject.kind === 'page' ? t('overview.attention.improve') : t('overview.attention.improvePage', { page: isolate(page.title) });
  const content = (label?: string) => (
    <RowContent label={label} text={subject.text}>
      {problem.evidence.map((item) => (
        <span key={item.type}>{t(EVIDENCE[item.type], count(item.count))}</span>
      ))}
    </RowContent>
  );
  const shared = { className: ROW_ACTION, 'data-attention-row': '', projectId };

  let main: ReactNode;
  if (!step) main = <div className={ROW}>{content()}</div>;
  else if (step.type === 'write')
    main = (
      <button className={ROW_ACTION} data-attention-row="" onClick={onWrite} type="button">
        {content(t('overview.attention.write'))}
      </button>
    );
  else if (step.type === 'analytics')
    main = (
      <PageAnalyticsLink {...shared} path={step.path}>
        {content(t('overview.attention.viewPageAnalytics'))}
      </PageAnalyticsLink>
    );
  else if (step.type === 'conversation')
    main = (
      <ConversationLink {...shared} conversation={step.id}>
        {content(t('dashboard.ai.view'))}
      </ConversationLink>
    );
  else
    main = (
      <EditorLink {...shared} onClick={onOpenPage} pageId={step.page.id}>
        {content(step.type === 'addTerm' ? t('overview.attention.addTerm', { page: isolate(step.page.title) }) : improveLabel(step.page))}
      </EditorLink>
    );

  const items: ReactNode[] = [
    ...menu.pages.map((page) => {
      const language = languageLabel(page.language);
      return (
        <RowActionsItem key={page.id} render={<EditorLink onClick={onOpenPage} pageId={page.id} projectId={projectId} />}>
          <bdi>{page.title}</bdi>
          {language ? <span className="ms-2 text-muted-foreground text-xs">{language}</span> : null}
        </RowActionsItem>
      );
    }),
    menu.write ? (
      <RowActionsItem key="write" onSelect={onWrite}>
        {t('overview.attention.write')}
      </RowActionsItem>
    ) : null,
    menu.choose ? (
      <RowActionsItem key="choose" onSelect={onChoose}>
        {t('overview.attention.choose')}
      </RowActionsItem>
    ) : null,
    menu.conversationId === null ? null : (
      <RowActionsItem key="conversation" render={<ConversationLink conversation={menu.conversationId} projectId={projectId} />}>
        {t('dashboard.ai.view')}
      </RowActionsItem>
    ),
    menu.path === null ? null : (
      <RowActionsItem key="analytics" render={<PageAnalyticsLink path={menu.path} projectId={projectId} />}>
        {t('overview.attention.viewPageAnalytics')}
      </RowActionsItem>
    ),
    menu.dismiss ? (
      <RowActionsItem key="dismiss" onSelect={onDismiss}>
        {t('overview.attention.dismiss')}
      </RowActionsItem>
    ) : null,
  ].filter(Boolean);

  return (
    <li className="flex min-w-0 items-center gap-1">
      {main}
      <div className={MENU_SPACE}>
        {items.length > 0 ? <RowActions label={t('editor.pageActions', { title: isolate(subject.text) })}>{items}</RowActions> : null}
      </div>
    </li>
  );
}

function RowContent({ text, label, children }: { text: string; label?: string; children: ReactNode }) {
  return (
    <>
      <span className={ROW_COLUMNS}>
        <span className="min-w-0 flex-1">
          {/* A reader's question can be 500 characters long. The text is inline, so it reads in its own direction but starts where the row starts. */}
          <span className="line-clamp-3 break-words font-medium text-base">
            <span dir="auto">{text}</span>
          </span>
          <span className="mt-0.5 flex flex-wrap gap-x-4 text-muted-foreground text-sm">{children}</span>
        </span>
        {label ? <span className="min-w-0 break-words text-sm @2xl/inset:max-w-2/5 @2xl/inset:text-end">{label}</span> : null}
      </span>
      {label ? <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground rtl:-scale-x-100" /> : null}
    </>
  );
}

/**
 * The list before its answer: the heading, the rows shown first and "Show more".
 * Each box is as tall as the text line it stands for (heading 28px, problem
 * 24px, evidence and step 20px), so nothing moves when the rows arrive.
 */
export function NeedsAttentionSkeleton({ domainRow }: { domainRow: boolean }) {
  const rows = Array.from({ length: FIRST_ROWS + Number(domainRow) }, (_, index) => `row-${index}`);
  return (
    <div aria-hidden>
      <div className="flex h-7 items-center">
        <Skeleton className="h-5 w-40" />
      </div>
      <div className="mt-2 divide-y divide-border">
        {rows.map((row) => (
          <div className="flex min-w-0 items-center gap-1" data-slot="attention-skeleton-row" key={row}>
            <div className={ROW}>
              <div className={ROW_COLUMNS}>
                <div className="min-w-0 flex-1">
                  <div className="flex h-6 items-center">
                    <Skeleton className="h-4 w-2/5" />
                  </div>
                  <div className="mt-0.5 flex h-5 items-center">
                    <Skeleton className="h-3 w-1/4" />
                  </div>
                </div>
                <div className="flex h-5 items-center">
                  <Skeleton className="h-3 w-24" />
                </div>
              </div>
            </div>
            <div className={MENU_SPACE} />
          </div>
        ))}
      </div>
      <Skeleton className="mt-3 h-(--control-size-compact) w-24" />
    </div>
  );
}
