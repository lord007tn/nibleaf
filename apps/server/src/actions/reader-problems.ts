import { createHash } from 'node:crypto';
import {
  clickHouseReadsEnabled,
  keys,
  queryAiQuestionProblems,
  queryFailedSearchTerms,
  queryPageFeedbackVotes,
  resolveInsightsMeta,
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
  normalizePagePath,
  type PageRef,
  presentReaderProblems,
  questionSignals,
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
/** Signals read per source, on top of the ones the team dismissed. */
const SOURCE_LIMIT = 50;
const TITLE_LIMIT = 5000;
const MAX_ACTIVE_DISMISSALS = 500;

type Project = Awaited<ReturnType<typeof assertProjectInOrg>>;
type Sources = ReaderProblemsResult['sources'];
interface SourceRead<Status, Row> {
  status: Status;
  rows: Row[];
}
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

const readSearchTerms = async (project: Project, limit: number) => {
  const scope = insightsScope(project);
  const skipped = (status: Sources['search']) => ({ status, rows: [] });
  if (!clickHouseReadsEnabled(keys().ANALYTICS_MODE)) return skipped('not_configured');
  if (scope.visibility === 'private_site') return skipped('private');
  if (scope.visibility === 'disabled_by_setting') return skipped('off');
  const { meta, terms } = await withInsightsCache(scope, JSON.stringify(['FailedSearchTerms', limit]), (input) =>
    queryFailedSearchTerms(input, limit),
  );
  return meta.availability === 'unavailable' ? skipped('unavailable') : { status: 'available' as const, rows: terms };
};

const readQuestions = async (project: Project, limit: number) => {
  if (keys().ANALYTICS_MODE === 'disabled') return { status: 'not_configured' as const, rows: [] };
  const rows = await queryAiQuestionProblems({ tenantId: project.dataTenantId, projectId: project.id }, limit);
  // Questions saved before saving stopped stay listed, as in Reader questions.
  const config = project.config as { search?: { aiConversationCapture?: boolean } } | null;
  const status: Sources['questions'] =
    config?.search?.aiConversationCapture === false ? 'off' : aiConversationCaptureReady() ? 'available' : 'not_configured';
  return { status, rows };
};

const readFeedback = async (project: Project, limit: number) => {
  if (!clickHouseReadsEnabled(keys().ANALYTICS_MODE)) {
    const since = new Date(Date.now() - WINDOW_DAYS * DAY_MS);
    return { status: 'available' as const, rows: await relationalPageFeedbackVotes(project.id, since, limit) };
  }
  const { meta, pages } = await queryPageFeedbackVotes(insightsScope(project), limit);
  return { status: meta.availability === 'unavailable' ? ('unavailable' as const) : ('available' as const), rows: pages };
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

/** Postgres rejects a NUL byte, which any visitor could put in a path (`%00`). */
const storablePath = (path: string) => path !== '' && !path.includes('\0');

const pagesByPath = async (projectId: string, paths: string[]): Promise<Map<string, PageRef | null>> => {
  if (paths.length === 0) return new Map();
  const spellings = [...new Set(paths.flatMap((path) => [path, `/${path}`, encodeURI(path)]))];
  // Counting per path keeps this to one row each, however many languages and versions share it.
  const groups = await prisma.page.groupBy({
    by: ['path'],
    where: { projectId, kind: 'PAGE', path: { in: spellings } },
    _count: { _all: true },
    _min: { id: true },
  });
  const matches = new Map<string, { count: number; id: string | null }>();
  for (const group of groups) {
    const path = normalizePagePath(group.path);
    matches.set(path, { count: (matches.get(path)?.count ?? 0) + group._count._all, id: group._min.id });
  }
  const pages = await pagesById(
    projectId,
    [...matches.values()].flatMap(({ count, id }) => (count === 1 && id ? [id] : [])),
  );
  return new Map([...matches].map(([path, { count, id }]) => [path, count === 1 && id ? (pages.get(id) ?? null) : null]));
};

const pagesById = async (projectId: string, ids: string[]): Promise<Map<string, PageRef>> => {
  if (ids.length === 0) return new Map();
  const pages = await prisma.page.findMany({ where: { projectId, kind: 'PAGE', id: { in: ids } }, select: pageSelect });
  return new Map(pages.map((page) => [page.id, pageRef(page)]));
};

/** One row per page, whichever way its path was recorded, with an opaque key:
 * dismissals must not store the path. Voters are not added up, because the same
 * person may have voted under both spellings. */
const votesByPage = (projectId: string, rows: Awaited<ReturnType<typeof readFeedback>>['rows']) => {
  const votes = new Map<string, { key: string; path: string; helpful: number; notHelpful: number; voters: number }>();
  for (const row of rows) {
    const path = normalizePagePath(row.path);
    if (!storablePath(path)) continue;
    const seen = votes.get(path);
    votes.set(path, {
      key: createHash('sha256').update(`${projectId}:${path}`).digest('hex'),
      path,
      helpful: row.helpful + (seen?.helpful ?? 0),
      notHelpful: row.notHelpful + (seen?.notHelpful ?? 0),
      voters: Math.max(row.voters, seen?.voters ?? 0),
    });
  }
  return [...votes.values()];
};

export const listReaderProblems = async (organizationId: string, projectId: string): Promise<ReaderProblemsResult> => {
  const project = await assertProjectInOrg(organizationId, projectId);
  const dismissals = await prisma.readerProblemDismissal.findMany({
    where: { projectId: project.id, expiresAt: { gt: new Date() } },
    select: { kind: true, signalKey: true },
    take: MAX_ACTIVE_DISMISSALS,
  });
  const dismissed = new Set(dismissals.map(({ kind, signalKey }) => `${kind}:${signalKey}`));
  // Read past the dismissed signals, or enough of them would hide every other problem.
  const limitFor = (kind: ReaderProblemKind) => SOURCE_LIMIT + dismissals.filter((row) => row.kind === kind).length;
  const active = <Row>(kind: ReaderProblemKind, rows: Row[], key: (row: Row) => string) =>
    rows.filter((row) => !dismissed.has(`${kind}:${key(row)}`)).slice(0, SOURCE_LIMIT);

  const [search, questions, feedback] = await Promise.all([
    orUnavailable('search', readSearchTerms(project, limitFor('search'))),
    orUnavailable('questions', readQuestions(project, limitFor('question'))),
    orUnavailable('feedback', readFeedback(project, limitFor('page'))),
  ]);
  const terms = active('search', search.rows, (row) => row.termId);
  const asked = active('question', questions.rows, (row) => row.key);
  const votes = active('page', votesByPage(project.id, feedback.rows), (row) => row.key);

  const [cited, rated] = await Promise.all([
    pagesById(project.id, [...new Set(asked.flatMap((row) => row.citedPageIds))].filter(Boolean)),
    pagesByPath(
      project.id,
      votes.map((row) => row.path),
    ),
  ]);
  const problems = mergeReaderProblems([...searchSignals(terms), ...questionSignals(asked, cited), ...feedbackSignals(votes, rated)]);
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
