import { setImmediate as nextTurn } from 'node:timers/promises';
import { Prisma, prisma } from '@nibleaf/database';
import { type DocIndex, localizeSearchHits, matchedSearchSection, parseSearchSections, readerSearchDocs, searchDocs } from '@nibleaf/search';
import type { SiteSnapshot, SnapshotPage } from '@nibleaf/shared/site';
import { pagesForVersion } from '@nibleaf/shared/site-route';
import {
  type CreateReaderCheckBody,
  READER_CHECK_LIMIT,
  type ReaderCheckTarget,
  readerCheckTargetSchema,
  type UpdateReaderCheckBody,
} from '@nibleaf/validators';
import { AppError, badRequest, conflict, notFound } from '@/errors';
import { type ReaderCheckResult, readerCheckResult, readerCheckSide, type SavedReaderCheck } from '@/lib/reader-check-results';
import { buildSearchIndex, estimateIndexBytes, getCachedIndex } from '@/lib/search-cache';
import { resolvePreferredSearchLanguage, resolvePublishedSearchContext, resolvePublishedSearchLanguages } from '@/lib/search-configuration';
import { matchedSearchSection as matchedPublishedSection } from '@/lib/search-sections';
import { getCurrentSnapshot } from './deployments';
import { getPublishedForChecks } from './sites';

/** The largest draft indexes one run may build, by the search cache's own
 *  estimate: about 3.2 million characters. That took about two seconds to build
 *  and one to search 50 questions twice, measured on a laptop with our own docs'
 *  text. Building is work in the API process, so a larger site gets no results. */
const MAX_DRAFT_INDEX_BYTES = 32 * 1024 * 1024;

const QUERY_LIMIT_MS = 10_000;
const RUN_LIMIT_MS = 30_000;

// Bound each wait, including clients that cannot cancel an outstanding read.
// A late result cannot resume the loop or start another question.
const timed = async <T>(work: () => Promise<T>, deadline = Number.POSITIVE_INFINITY): Promise<T> => {
  const timeout = () => new AppError({ code: 'search:unavailable', message: 'The search question check timed out. Try again.' });
  const end = Math.min(deadline, Date.now() + QUERY_LIMIT_MS);
  if (Date.now() >= end) throw timeout();
  let timer: NodeJS.Timeout | undefined;
  try {
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(timeout()), Math.max(0, end - Date.now()));
    });
    const result = await Promise.race([work(), limit]);
    // A synchronous index build can keep the timer from firing on time.
    if (Date.now() >= end) throw timeout();
    return result;
  } finally {
    clearTimeout(timer);
  }
};

const checkSelect = { id: true, question: true, languageCode: true, targets: true } as const;
const targetsSchema = readerCheckTargetSchema.array();

const toCheck = (row: { id: string; question: string; languageCode: string; targets: unknown }): SavedReaderCheck => ({
  id: row.id,
  question: row.question,
  languageCode: row.languageCode,
  targets: targetsSchema.catch([]).parse(row.targets),
});

export const listReaderChecks = async (projectId: string): Promise<SavedReaderCheck[]> =>
  (await prisma.readerCheck.findMany({ where: { projectId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: checkSelect })).map(toCheck);

const assertLanguage = async (projectId: string, code: string): Promise<void> => {
  const language = await prisma.language.findFirst({ where: { projectId, code }, select: { id: true } });
  if (!language) throw badRequest('This site does not have that language.', { reason: 'reader_check_language' });
};

/** Only pages of this site's main version. Another site's page and a page that
 *  does not exist get the same answer. */
const assertPages = async (projectId: string, targets: readonly ReaderCheckTarget[]): Promise<void> => {
  const ids = [...new Set(targets.map((target) => target.pageId))];
  if (ids.length === 0) return;
  const pages = await prisma.page.findMany({
    where: { id: { in: ids }, projectId, kind: 'PAGE', branch: { isDefault: true } },
    select: { id: true },
  });
  const known = new Set(pages.map((page) => page.id));
  const missing = ids.find((id) => !known.has(id));
  if (missing) throw notFound('page', { id: missing });
};

/** The answer for a write the database refused. */
const refusal = (error: unknown): unknown => {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'P2002') return conflict('This question is already saved.', { reason: 'reader_check_duplicate' });
  // Deleted since it was read.
  if (code === 'P2025') return notFound('question');
  return error;
};

export const createReaderCheck = async (projectId: string, body: CreateReaderCheckBody): Promise<SavedReaderCheck> => {
  await assertLanguage(projectId, body.languageCode);
  await assertPages(projectId, body.targets);
  const row = await prisma
    .$transaction(async (tx) => {
      // Creates of one site wait for each other here, so the limit is exact.
      await tx.$queryRaw(Prisma.sql`SELECT 1 FROM "project" WHERE "id" = ${projectId} FOR NO KEY UPDATE`);
      if ((await tx.readerCheck.count({ where: { projectId } })) >= READER_CHECK_LIMIT) {
        throw conflict('This site has reached its limit of saved questions.', { reason: 'reader_check_limit', limit: READER_CHECK_LIMIT });
      }
      return tx.readerCheck.create({
        data: { projectId, question: body.question, languageCode: body.languageCode, targets: body.targets },
        select: checkSelect,
      });
    })
    .catch((error: unknown) => {
      throw refusal(error);
    });
  return toCheck(row);
};

export const updateReaderCheck = async (projectId: string, id: string, body: UpdateReaderCheckBody): Promise<SavedReaderCheck> => {
  const existing = await prisma.readerCheck.findFirst({ where: { id, projectId }, select: checkSelect });
  if (!existing) throw notFound('question', { id });
  const saved = toCheck(existing);
  if (body.languageCode !== undefined && body.languageCode !== saved.languageCode) await assertLanguage(projectId, body.languageCode);
  if (body.targets) {
    // A page already saved here may be in the trash; the wording can still change.
    const known = new Set(saved.targets.map((target) => target.pageId));
    await assertPages(
      projectId,
      body.targets.filter((target) => !known.has(target.pageId)),
    );
  }
  const row = await prisma.readerCheck
    .update({
      where: { id, projectId },
      data: { question: body.question, languageCode: body.languageCode, targets: body.targets },
      select: checkSelect,
    })
    .catch((error: unknown) => {
      throw refusal(error);
    });
  return toCheck(row);
};

export const deleteReaderCheck = async (projectId: string, id: string): Promise<void> => {
  const { count } = await prisma.readerCheck.deleteMany({ where: { id, projectId } });
  if (count === 0) throw notFound('question', { id });
};

/** The main version of a snapshot, searched as public search does by default. */
const searchSide = (snapshot: SiteSnapshot) => {
  const { version, limit, language } = resolvePublishedSearchContext(snapshot, {});
  const pages = pagesForVersion(snapshot, version);
  const languages = resolvePublishedSearchLanguages(snapshot);
  return { snapshot, version, limit, defaultLanguage: language, pages, languages, side: readerCheckSide(pages, languages) };
};
type SearchSide = ReturnType<typeof searchSide>;

const searchFields = (page: SnapshotPage): string =>
  JSON.stringify([
    page.id,
    page.kind,
    page.hidden,
    page.title,
    page.path,
    page.description,
    page.icon,
    page.config?.sidebarTitle,
    page.config?.seo?.noindex,
  ]);

/** Whether two lists of pages build the same index. */
const samePages = (left: readonly SnapshotPage[], right: readonly SnapshotPage[]): boolean =>
  left.length === right.length &&
  left.every((page, index) => {
    const other = right[index];
    return other !== undefined && page.content === other.content && searchFields(page) === searchFields(other);
  });

const searchAs = async (
  { snapshot, limit, defaultLanguage, pages, languages }: SearchSide,
  indexes: ReadonlyMap<string, DocIndex>,
  check: SavedReaderCheck,
  matchSection: (page: SnapshotPage, query: string) => ReturnType<typeof matchedSearchSection>,
) => {
  const perLanguage = await Promise.all(
    languages.map(async (language) => {
      const index = indexes.get(language);
      return { language, result: { hits: index ? await searchDocs(index, check.question, { limit, relevance: 'reader' }) : [] } };
    }),
  );
  return localizeSearchHits(perLanguage, {
    query: check.question,
    limit,
    preferredLanguage: resolvePreferredSearchLanguage(snapshot, check.languageCode) ?? defaultLanguage,
    pages,
    matchSection,
  });
};

export type ReaderCheckResults =
  | { status: 'too-large' }
  | {
      status: 'ready';
      hasLiveVersion: boolean;
      accessMode: 'PUBLIC' | 'WORKSPACE' | 'READERS';
      results: ReaderCheckResult[];
    };

/** Runs that have not finished, by everything their answer depends on. */
const unfinishedRuns = new Map<string, Promise<ReaderCheckResults>>();
/** Settles when the last run in line is done. */
let lineEnd: Promise<void> = Promise.resolve();

/**
 * Where every saved question lands, live and in the draft. A run is work in the
 * API process, so this process does one at a time, whichever site asked, and
 * requests that would get the same answer share one. `draftHash` names the draft
 * the caller is looking at; without it the request gets a run of its own.
 * The caller authorizes the request: this reads the draft.
 */
export const getReaderCheckResults = async (projectId: string, draftHash?: string): Promise<ReaderCheckResults> => {
  const project = await timed(() => prisma.project.findUnique({ where: { id: projectId }, select: { accessMode: true } }));
  if (!project) throw notFound('project', { id: projectId });
  const { accessMode } = project;
  const checks = await timed(() => listReaderChecks(projectId));
  if (checks.length === 0) return { status: 'ready', accessMode, hasLiveVersion: false, results: [] };

  const published = await timed(() => getPublishedForChecks(projectId));
  const key = draftHash ? JSON.stringify([projectId, draftHash, accessMode, published?.deploymentId, checks]) : null;
  const same = key ? unfinishedRuns.get(key) : undefined;
  if (same) return same;
  const run = lineEnd.then(() => runReaderChecks(projectId, accessMode, checks, published));
  const done = () => {
    if (key) unfinishedRuns.delete(key);
  };
  if (key) unfinishedRuns.set(key, run);
  lineEnd = run.then(done, done);
  return run;
};

/**
 * Run every question through keyword search twice: on the live version and on
 * the draft. The live side uses the same cached index as public search. The
 * draft side is built here and dropped at the end; nothing of it is cached.
 */
const runReaderChecks = async (
  projectId: string,
  accessMode: Extract<ReaderCheckResults, { status: 'ready' }>['accessMode'],
  checks: readonly SavedReaderCheck[],
  published: Awaited<ReturnType<typeof getPublishedForChecks>>,
): Promise<ReaderCheckResults> => {
  const deadline = Date.now() + RUN_LIMIT_MS;
  const wait = <T>(work: () => Promise<T>) => timed(work, deadline);
  const draftSnapshot = await wait(() => getCurrentSnapshot(projectId));
  const live = published ? { ...searchSide(published.snapshot), deploymentId: published.deploymentId } : null;
  const draft = searchSide(draftSnapshot);

  const pagesIn = (pages: readonly SnapshotPage[], language: string) => pages.filter((page) => page.languageCode === language);
  // A language nobody edited is the live one: reuse its index.
  const unchanged = new Set(
    live
      ? draft.languages.filter(
          (language) => live.languages.includes(language) && samePages(pagesIn(live.pages, language), pagesIn(draft.pages, language)),
        )
      : [],
  );
  const changedDocs = draft.languages
    .filter((language) => !unchanged.has(language))
    .map((language) => ({ language, docs: readerSearchDocs(pagesIn(draft.pages, language)) }));
  if (changedDocs.reduce((total, { docs }) => total + estimateIndexBytes(docs), 0) > MAX_DRAFT_INDEX_BYTES) return { status: 'too-large' };

  // One build at a time, with a turn for other requests between them.
  const liveIndexes = new Map<string, DocIndex>();
  if (live) {
    const key = `${live.deploymentId}:${live.version.slug}`;
    for (const language of live.languages) liveIndexes.set(language, await wait(() => getCachedIndex(projectId, key, language, live.pages, null)));
  }
  const draftIndexes = new Map([...liveIndexes].filter(([language]) => unchanged.has(language)));
  for (const { language, docs } of changedDocs) {
    await wait(nextTurn);
    draftIndexes.set(language, await wait(() => buildSearchIndex(language, docs)));
  }

  // Parsed for this run only: the published section cache must never hold draft text.
  const draftSections = new Map<string, ReturnType<typeof parseSearchSections>>();
  const matchDraftSection = (page: SnapshotPage, query: string) =>
    matchedSearchSection(page, query, () => {
      const sections = draftSections.get(page.id) ?? parseSearchSections(page.content);
      draftSections.set(page.id, sections);
      return sections;
    });

  const results: ReaderCheckResult[] = [];
  for (const check of checks) {
    // Let other requests in between questions.
    await wait(nextTurn);
    const liveHits = live
      ? await wait(() => searchAs(live, liveIndexes, check, (page, query) => matchedPublishedSection(page, query, `${live.deploymentId}:${page.id}`)))
      : [];
    const draftHits = await wait(() => searchAs(draft, draftIndexes, check, matchDraftSection));
    results.push(readerCheckResult(check, { side: draft.side, hits: draftHits }, live ? { side: live.side, hits: liveHits } : null));
  }
  return { status: 'ready', accessMode, hasLiveVersion: live !== null, results };
};
