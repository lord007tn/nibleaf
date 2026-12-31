import { createHash } from 'node:crypto';
import {
  clickHouseReadsEnabled,
  keys,
  queryAiQuestionProblems,
  queryFailedSearchTerms,
  queryPageFeedbackVotes,
  resolveInsightsMeta,
  withAiConversationCache,
  withInsightsCache,
} from '@nibleaf/clickhouse';
import { type Prisma, prisma } from '@nibleaf/database';
import { createLogger } from '@nibleaf/logger';
import { type ReaderProblemKind, type ReaderProblemSignal, type ReaderProblemsResult, readerProblemsResultSchema } from '@nibleaf/validators';
import { conflict } from '@/errors';
import { aiConversationCaptureReady } from '@/lib/ai-search/conversation-archive';
import {
  feedbackSignals,
  mergeReaderProblems,
  needPageTitles,
  type PageRef,
  presentReaderProblems,
  questionSignals,
  type RatedPage,
  searchSignals,
} from '@/lib/reader-problems';
import { relationalPageFeedbackVotes } from '@/lib/relational-analytics';
import { searchTermsVisibility } from './analytics-insights';
import { assertProjectInOrg } from './projects';

const log = createLogger({ action: 'reader-problems' });
const DAY_MS = 86_400_000;
/** The evidence window. A dismissal lasts as long, so once it ends everything
 * left to show happened after it. */
const WINDOW_DAYS = 30;
/** Signals considered per source. */
const SOURCE_LIMIT = 50;
const TITLE_LIMIT = 5000;
/** Page paths votes are looked up for. A website with more gets a `partial` feedback source. */
const PATH_LIMIT = 10_000;
const MAX_ACTIVE_DISMISSALS = 500;
/** Rows read per source: enough that dismissed signals can never hide the rest,
 * plus one to tell that there is more. Fixed, so a dismissal reuses the cache. */
const READ_LIMIT = SOURCE_LIMIT + MAX_ACTIVE_DISMISSALS + 1;

type Project = Awaited<ReturnType<typeof assertProjectInOrg>>;
type Sources = ReaderProblemsResult['sources'];
interface SourceRead<Status, Row> {
  status: Status;
  rows: Row[];
}
/** An opaque key for this website only: the same question or path elsewhere gets
 * another, so stored dismissals can't be matched across websites. */
const siteKey = (projectId: string, value: string) => createHash('sha256').update(`${projectId}:${value}`).digest('hex');

const pageSelect = { id: true, title: true, language: { select: { code: true } } } as const;
const pageRef = (page: { id: string; title: string; language: { code: string } }): PageRef => ({
  id: page.id,
  title: page.title,
  language: page.language.code,
});

const insightsScope = (project: Project) => ({
  tenantId: project.dataTenantId,
  projectId: project.id,
  meta: resolveInsightsMeta({ range: '30d', timezone: 'UTC', compare: 'none' }),
  visibility: searchTermsVisibility(project),
});

const readSearchTerms = async (project: Project) => {
  const scope = insightsScope(project);
  const skipped = (status: Sources['search']) => ({ status, rows: [] });
  if (!clickHouseReadsEnabled(keys().ANALYTICS_MODE)) return skipped('not_configured');
  if (scope.visibility === 'private_site') return skipped('private');
  if (scope.visibility === 'disabled_by_setting') return skipped('off');
  const { meta, terms } = await withInsightsCache(scope, JSON.stringify(['FailedSearchTerms']), (input) => queryFailedSearchTerms(input, READ_LIMIT));
  return meta.availability === 'unavailable' ? skipped('unavailable') : { status: 'available' as const, rows: terms };
};

const readQuestions = async (project: Project) => {
  if (keys().ANALYTICS_MODE === 'disabled') return { status: 'not_configured' as const, rows: [] };
  const scope = { tenantId: project.dataTenantId, projectId: project.id };
  const rows = await withAiConversationCache(scope, JSON.stringify(['AiQuestionProblems', READ_LIMIT]), () =>
    queryAiQuestionProblems(scope, READ_LIMIT),
  );
  // Questions saved before saving stopped stay listed, as in Reader questions.
  const config = project.config as { search?: { aiConversationCapture?: boolean } } | null;
  const status: Sources['questions'] =
    config?.search?.aiConversationCapture === false ? 'off' : aiConversationCaptureReady() ? 'available' : 'not_configured';
  return { status, rows: rows.map((row) => ({ ...row, key: siteKey(project.id, row.key) })) };
};

const readFeedback = async (project: Project) => {
  if (!clickHouseReadsEnabled(keys().ANALYTICS_MODE)) {
    const until = new Date();
    const since = new Date(until.getTime() - WINDOW_DAYS * DAY_MS);
    return { status: 'available' as const, rows: await relationalPageFeedbackVotes(project.id, { since, until }, READ_LIMIT) };
  }
  const { meta, pages, morePaths } = await withInsightsCache(insightsScope(project), JSON.stringify(['PageFeedbackVotes']), async (input) => {
    const known = await prisma.page.groupBy({
      by: ['path'],
      where: { projectId: project.id, kind: 'PAGE', branch: { importStagingAt: null } },
      orderBy: { path: 'asc' },
      take: PATH_LIMIT + 1,
    });
    const paths = known.slice(0, PATH_LIMIT).map(({ path }) => path);
    return { ...(await queryPageFeedbackVotes(input, paths, READ_LIMIT)), morePaths: known.length > PATH_LIMIT };
  });
  if (meta.availability === 'unavailable') return { status: 'unavailable' as const, rows: [] };
  return { status: morePaths ? ('partial' as const) : ('available' as const), rows: pages };
};

/** One source failing never hides the others, and is never reported as "nothing found". */
const orUnavailable = async <Status, Row>(source: keyof Sources, read: Promise<SourceRead<Status, Row>>) => {
  try {
    return await read;
  } catch {
    // The error could quote a reader's words, so only the source is logged.
    log.warn({ source }, 'reader problem source could not be read');
    return { status: 'unavailable' as const, rows: [] };
  }
};

const pagesByPath = async (projectId: string, paths: string[]): Promise<Map<string, RatedPage>> => {
  if (paths.length === 0) return new Map();
  // Counting per path keeps this to one row each, however many languages and versions share it.
  const groups = await prisma.page.groupBy({
    by: ['path'],
    where: { projectId, kind: 'PAGE', path: { in: paths }, branch: { importStagingAt: null } },
    _count: { _all: true },
    _min: { id: true },
  });
  const shared = groups.filter(({ _count }) => _count._all > 1).map(({ path }) => path);
  const [pages, defaults] = await Promise.all([
    pagesById(
      projectId,
      groups.flatMap(({ _min }) => _min.id ?? []),
    ),
    // A shared path is named as the site's default version and language name it, or by any of its pages.
    shared.length > 0
      ? prisma.page.findMany({
          where: { projectId, kind: 'PAGE', path: { in: shared }, branch: { isDefault: true }, language: { isDefault: true } },
          select: { ...pageSelect, path: true },
          // Even there nothing stops two pages sharing a path: always take the same one.
          distinct: ['path'],
          orderBy: { id: 'asc' },
        })
      : [],
  ]);
  const byPath = new Map<string, RatedPage>();
  for (const { path, _count, _min } of groups) {
    const page = _min.id ? pages.get(_min.id) : undefined;
    if (page) byPath.set(path, _count._all > 1 ? { ...page, shared: true } : page);
  }
  for (const page of defaults) byPath.set(page.path, { ...pageRef(page), shared: true });
  return byPath;
};

const pagesById = async (projectId: string, ids: string[]): Promise<Map<string, PageRef>> => {
  if (ids.length === 0) return new Map();
  const pages = await prisma.page.findMany({ where: { projectId, kind: 'PAGE', id: { in: ids } }, select: pageSelect });
  return new Map(pages.map((page) => [page.id, pageRef(page)]));
};

export const listReaderProblems = async (organizationId: string, projectId: string): Promise<ReaderProblemsResult> => {
  const project = await assertProjectInOrg(organizationId, projectId);
  const dismissals = await prisma.readerProblemDismissal.findMany({
    where: { projectId: project.id, expiresAt: { gt: new Date() } },
    select: { kind: true, signalKey: true },
    take: MAX_ACTIVE_DISMISSALS,
  });
  const dismissed = new Set(dismissals.map(({ kind, signalKey }) => `${kind}:${signalKey}`));
  /** What is left of a source without its dismissed signals. Anything past the limit makes it `partial`. */
  const consider = <Status, Row>(kind: ReaderProblemKind, { status, rows }: SourceRead<Status, Row>, key: (row: Row) => string) => {
    const active = rows.filter((row) => !dismissed.has(`${kind}:${key(row)}`));
    return { status: status === 'available' && active.length > SOURCE_LIMIT ? ('partial' as const) : status, rows: active.slice(0, SOURCE_LIMIT) };
  };

  const [searchRead, questionRead, feedbackRead] = await Promise.all([
    orUnavailable('search', readSearchTerms(project)),
    orUnavailable('questions', readQuestions(project)),
    orUnavailable('feedback', readFeedback(project)),
  ]);
  const search = consider('search', searchRead, (row) => row.termId);
  const questions = consider('question', questionRead, (row) => row.key);
  const votes = feedbackRead.rows.map((row) => ({ ...row, key: siteKey(project.id, row.path) }));
  const feedback = consider('page', { status: feedbackRead.status, rows: votes }, (row) => row.key);

  const [cited, rated] = await Promise.all([
    pagesById(project.id, [...new Set(questions.rows.flatMap((row) => row.citedPageIds))].filter(Boolean)),
    pagesByPath(
      project.id,
      feedback.rows.map((row) => row.path),
    ),
  ]);
  const problems = mergeReaderProblems([
    ...searchSignals(search.rows),
    ...questionSignals(questions.rows, cited),
    ...feedbackSignals(feedback.rows, rated),
  ]);
  const titles = needPageTitles(problems)
    ? await prisma.page.findMany({
        where: { projectId: project.id, kind: 'PAGE', branch: { isDefault: true } },
        select: pageSelect,
        orderBy: { id: 'asc' },
        take: TITLE_LIMIT,
      })
    : [];
  return readerProblemsResultSchema.parse({
    problems: presentReaderProblems(problems, titles.map(pageRef)),
    sources: { search: search.status, questions: questions.status, feedback: feedback.status },
  });
};

const matching = (projectId: string, signals: ReaderProblemSignal[]): Prisma.ReaderProblemDismissalWhereInput => ({
  projectId,
  OR: signals.map(({ kind, key }) => ({ kind, signalKey: key })),
});

/** Hides these signals from the whole team for 30 days. Dismissing one again restarts its 30 days. */
export const dismissReaderProblem = async (organizationId: string, projectId: string, signals: ReaderProblemSignal[]) => {
  const project = await assertProjectInOrg(organizationId, projectId);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + WINDOW_DAYS * DAY_MS);
  await prisma.$transaction(async (tx) => {
    // One at a time per website, so the limit holds when teammates dismiss together.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`reader-problem-dismissals:${project.id}`}, 0))::text`;
    await tx.readerProblemDismissal.deleteMany({ where: { projectId: project.id, expiresAt: { lte: now } } });
    await tx.readerProblemDismissal.deleteMany({ where: matching(project.id, signals) });
    await tx.readerProblemDismissal.createMany({
      data: signals.map(({ kind, key }) => ({ projectId: project.id, kind, signalKey: key, expiresAt })),
      skipDuplicates: true,
    });
    if ((await tx.readerProblemDismissal.count({ where: { projectId: project.id } })) > MAX_ACTIVE_DISMISSALS)
      throw conflict('This website has too many dismissed problems. Fix some of the listed problems instead.');
  });
  return { dismissedUntil: expiresAt.toISOString() };
};

export const restoreReaderProblem = async (organizationId: string, projectId: string, signals: ReaderProblemSignal[]) => {
  const project = await assertProjectInOrg(organizationId, projectId);
  await prisma.readerProblemDismissal.deleteMany({ where: matching(project.id, signals) });
  return { restored: true as const };
};
