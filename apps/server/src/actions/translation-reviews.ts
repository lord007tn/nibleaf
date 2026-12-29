import { Prisma, prisma } from '@nibleaf/database';
import { markdownLineKinds } from '@nibleaf/shared/markdown-code';
import { PAGE_REVISION_MAX_BYTES, pageDiffLimit } from '@nibleaf/shared/page-history';
import {
  type PageTranslationStatus,
  pairTranslations,
  type SourceDiffLine,
  sourceHighlights,
  type TranslationChanges,
  type TranslationDecision,
  type TranslationOverview,
} from '@nibleaf/shared/translation-freshness';
import type { ReviewTranslationBody } from '@nibleaf/validators';
import { structuredPatch } from 'diff';
import { conflict, notFound } from '@/errors';
import { comparableBody, comparableLine, sourceFingerprint } from '@/lib/translation-fingerprint';
import { versionImporting } from './import-draft';
import { assertLanguageInProject } from './languages';

/**
 * Which translations are behind their source page. A review row records the
 * source text a translation was last checked against; everything else is worked
 * out when read, so a change from the editor, MCP, Git sync, an import or a
 * promoted version is noticed without a hook in any of them.
 */

/** Rows the Languages screen lists; `total` says how many there are. */
const LIST_LIMIT = 200;
const ID_CHUNK = 1000;

const pairSelect = { id: true, languageId: true, title: true, path: true, translationKey: true } as const;
/** The order coverage pairs pages in (`listLanguagesWithCoverage`), so both always agree. */
const pairOrder = [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] satisfies Prisma.PageOrderByWithRelationInput[];

/** The default branch's pages, and each translated language's pages paired with the default language's. */
const pairedLanguages = async (projectId: string) => {
  const [languages, pages] = await Promise.all([
    prisma.language.findMany({
      where: { projectId },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, isDefault: true },
    }),
    prisma.page.findMany({ where: { projectId, kind: 'PAGE', branch: { isDefault: true } }, orderBy: pairOrder, select: pairSelect }),
  ]);
  const defaultLanguage = languages.find((language) => language.isDefault);
  const sources = pages.filter((page) => page.languageId === defaultLanguage?.id);
  return languages
    .filter((language) => !language.isDefault)
    .map((language) => {
      const translations = pages.filter((page) => page.languageId === language.id);
      return { languageId: language.id, translations, pairs: pairTranslations(sources, translations) };
    });
};

/** Each page's current fingerprint, by page id. */
const currentHashes = async (projectId: string, pageIds: string[]) => {
  const hashes = new Map<string, string>();
  for (let from = 0; from < pageIds.length; from += ID_CHUNK) {
    const rows = await prisma.$queryRaw<Array<{ id: string; hash: string }>>`
      SELECT s."id", ${sourceFingerprint()} AS "hash" FROM "page" s
      WHERE s."projectId" = ${projectId} AND s."id" IN (${Prisma.join(pageIds.slice(from, from + ID_CHUNK))})`;
    for (const row of rows) hashes.set(row.id, row.hash);
  }
  return hashes;
};

/** The translations to review on the default branch. Only sources of reviewed pages are hashed. */
export const getTranslationStatus = async (projectId: string): Promise<TranslationOverview> => {
  const [languages, reviews] = await Promise.all([
    pairedLanguages(projectId),
    prisma.pageTranslationReview.findMany({ where: { projectId }, select: { pageId: true, sourceHash: true } }),
  ]);
  const reviewedHash = new Map(reviews.map((review) => [review.pageId, review.sourceHash]));
  const sourceIds = new Set<string>();
  for (const { pairs } of languages) for (const [pageId, source] of pairs) if (reviewedHash.has(pageId)) sourceIds.add(source.id);
  const hashes = await currentHashes(projectId, [...sourceIds]);

  const outdated: TranslationOverview['items'] = [];
  const unreviewed: TranslationOverview['items'] = [];
  const counts = languages.map(({ languageId, translations, pairs }) => {
    const before = { outdated: outdated.length, unreviewed: unreviewed.length };
    for (const page of translations) {
      const source = pairs.get(page.id);
      if (!source) continue;
      const item = { pageId: page.id, languageId, title: page.title };
      const hash = reviewedHash.get(page.id);
      if (hash === undefined) unreviewed.push({ ...item, state: 'unreviewed' });
      else if (hash !== hashes.get(source.id)) outdated.push({ ...item, state: 'outdated' });
    }
    return { languageId, outdated: outdated.length - before.outdated, unreviewed: unreviewed.length - before.unreviewed };
  });
  const items = [...outdated, ...unreviewed];
  return { languages: counts, items: items.slice(0, LIST_LIMIT), total: items.length };
};

/** A page and the default-language page it translates, on its own branch. */
const translationOf = async (projectId: string, pageId: string) => {
  const page = await prisma.page.findFirst({
    where: { id: pageId, projectId },
    select: {
      kind: true,
      branchId: true,
      languageId: true,
      language: { select: { isDefault: true } },
      branch: { select: { importStagingAt: true } },
    },
  });
  if (!page) throw notFound('page', { id: pageId });
  if (page.branch?.importStagingAt) throw versionImporting();
  if (page.language.isDefault) return { isSource: true, source: null, language: null };
  const language = await prisma.language.findFirst({ where: { projectId, isDefault: true }, select: { id: true, label: true, direction: true } });
  if (!language || page.kind !== 'PAGE') return { isSource: false, source: null, language };
  const pages = await prisma.page.findMany({
    where: { projectId, branchId: page.branchId, kind: 'PAGE', languageId: { in: [language.id, page.languageId] } },
    orderBy: pairOrder,
    select: pairSelect,
  });
  const pairs = pairTranslations(
    pages.filter((candidate) => candidate.languageId === language.id),
    pages.filter((candidate) => candidate.languageId === page.languageId),
  );
  return { isSource: false, source: pairs.get(pageId) ?? null, language };
};

export const getPageTranslation = async (projectId: string, pageId: string): Promise<PageTranslationStatus> => {
  const { isSource, source, language } = await translationOf(projectId, pageId);
  if (!source || !language) return { state: isSource ? 'source' : 'unlinked', source: null, review: null };
  const [review, hashes] = await Promise.all([
    prisma.pageTranslationReview.findFirst({
      where: { pageId, projectId },
      select: { sourceHash: true, decision: true, reviewedAt: true, reviewedBy: { select: { name: true } } },
    }),
    currentHashes(projectId, [source.id]),
  ]);
  return {
    state: !review ? 'unreviewed' : review.sourceHash === hashes.get(source.id) ? 'current' : 'outdated',
    source: { id: source.id, label: language.label, direction: language.direction },
    review: review && {
      // The table's CHECK allows only these.
      decision: review.decision as TranslationDecision,
      reviewedAt: review.reviewedAt.toISOString(),
      reviewedBy: review.reviewedBy?.name ?? null,
    },
  };
};

type ComparisonRow = {
  sourceHash: string;
  title: string;
  description: string;
  content: string | null;
  reviewedHash: string | null;
  reviewedTitle: string;
  reviewedDescription: string;
  reviewedContent: string | null;
};

const HEADING = /^ {0,3}#{1,6}[ \t]+(\S.*)$/;

/** The changed passages, each with the heading it is under (none when the passage shows it), or null when the comparison gives up. */
const sourceHunks = (before: string, after: string) => {
  if (pageDiffLimit(before) || pageDiffLimit(after)) return null;
  const patch = structuredPatch('', '', before, after, '', '', { context: 2, maxEditLength: 1000, timeout: 250 });
  if (!patch) return null;
  const lines = after.split('\n');
  const kinds = markdownLineKinds(lines);
  const headings = lines.map((line, index) => (kinds[index] === 'prose' ? (HEADING.exec(line)?.[1]?.replace(/[ \t]+#+[ \t]*$/, '') ?? null) : null));
  let headingAt = -1;
  let read = 0;
  return patch.hunks.map((hunk) => {
    const start = hunk.newStart - 1;
    const firstChange = start + hunk.lines.findIndex((line) => !line.startsWith(' '));
    for (; read < firstChange; read++) if (headings[read]) headingAt = read;
    return {
      heading: headingAt < start ? (headings[headingAt] ?? null) : null,
      lines: hunk.lines
        // "\ No newline at end of file" is about the file, not the page.
        .filter((line) => !line.startsWith('\\'))
        .map((line): SourceDiffLine => ({ kind: line[0] === '+' ? 'added' : line[0] === '-' ? 'removed' : 'same', text: line.slice(1) })),
    };
  });
};

/** What changed in the source since this translation was last checked. The text
 *  and its hash come from one statement, so a review of `sourceHash` approves
 *  exactly what is returned here. It is the text as the hash reads it, so only
 *  differences that count are shown. */
export const getTranslationChanges = async (projectId: string, pageId: string): Promise<TranslationChanges> => {
  const { source } = await translationOf(projectId, pageId);
  if (!source) throw notFound('source page', { id: pageId });
  const [row] = await prisma.$queryRaw<ComparisonRow[]>`
    SELECT ${sourceFingerprint()} AS "sourceHash",
      ${comparableLine(Prisma.sql`s."title"`)} AS "title", ${comparableLine(Prisma.sql`s."description"`)} AS "description",
      CASE WHEN octet_length(s."content") <= ${PAGE_REVISION_MAX_BYTES} THEN ${comparableBody(Prisma.sql`s."content"`)} END AS "content",
      r."sourceHash" AS "reviewedHash", ${comparableLine(Prisma.sql`r."sourceTitle"`)} AS "reviewedTitle",
      ${comparableLine(Prisma.sql`r."sourceDescription"`)} AS "reviewedDescription",
      ${comparableBody(Prisma.sql`r."sourceContent"`)} AS "reviewedContent"
    FROM "page" s
    LEFT JOIN "page_translation_review" r ON r."pageId" = ${pageId} AND r."projectId" = ${projectId}
    WHERE s."id" = ${source.id} AND s."projectId" = ${projectId}`;
  if (!row) throw notFound('source page', { id: pageId });
  const version = { sourcePageId: source.id, sourceHash: row.sourceHash };
  const nothing = { title: null, description: null, highlights: null };
  if (row.reviewedHash === null) return { ...version, ...nothing, diff: { status: 'no-baseline' } };
  if (row.reviewedHash === row.sourceHash) return { ...version, ...nothing, diff: { status: 'equal' } };

  const changed = (before: string, after: string) => (before === after ? null : { before, after });
  const texts = {
    title: changed(row.reviewedTitle, row.title),
    description: changed(row.reviewedDescription, row.description),
  };
  if (row.content === null || row.reviewedContent === null) return { ...version, ...texts, diff: { status: 'too-large' }, highlights: null };
  const { reviewedContent: before, content: after } = row;
  const hunks = sourceHunks(before, after);
  return {
    ...version,
    ...texts,
    diff: hunks ? { status: 'changed', hunks } : { status: 'too-large' },
    highlights: sourceHighlights(before, after),
  };
};

/** The review columns that come from the source page `s`. */
const sourceColumns = () => Prisma.sql`s."projectId", s."id", ${sourceFingerprint()}, s."title", s."description",
  CASE WHEN octet_length(s."content") <= ${PAGE_REVISION_MAX_BYTES} THEN s."content" END`;
const REVIEW_COLUMNS = () =>
  Prisma.sql`"pageId", "projectId", "sourcePageId", "sourceHash", "sourceTitle", "sourceDescription", "sourceContent", "decision", "reviewedById", "reviewedAt"`;
const OVERWRITE = () => Prisma.sql`"projectId" = EXCLUDED."projectId", "sourcePageId" = EXCLUDED."sourcePageId",
  "sourceHash" = EXCLUDED."sourceHash", "sourceTitle" = EXCLUDED."sourceTitle", "sourceDescription" = EXCLUDED."sourceDescription",
  "sourceContent" = EXCLUDED."sourceContent", "decision" = EXCLUDED."decision", "reviewedById" = EXCLUDED."reviewedById",
  "reviewedAt" = EXCLUDED."reviewedAt"`;

/** Record a person's decision, only if the source still has the text they were shown. */
export const reviewTranslation = async (projectId: string, pageId: string, body: ReviewTranslationBody, userId: string) => {
  const { source } = await translationOf(projectId, pageId);
  const written =
    source?.id === body.sourcePageId
      ? await prisma.$executeRaw`
          INSERT INTO "page_translation_review" (${REVIEW_COLUMNS()})
          SELECT ${pageId}, ${sourceColumns()}, ${body.decision}, ${userId}, ${new Date()}::timestamp
          FROM "page" s
          WHERE s."id" = ${source.id} AND s."projectId" = ${projectId} AND ${sourceFingerprint()} = ${body.expectedSourceHash}
          ON CONFLICT ("pageId") DO UPDATE SET ${OVERWRITE()}`
      : 0;
  if (written === 0) throw conflict('The source page changed. Review its latest changes, then try again.', { reason: 'source_changed' });
  return getPageTranslation(projectId, pageId);
};

/** Record today's source text for every page of a language that has no review,
 *  so later changes are noticed. Nobody is named: nobody reviewed anything.
 *  Existing rows are left alone, so this can't hide an out-of-date page. */
export const startTracking = async (projectId: string, languageId: string) => {
  const language = await assertLanguageInProject(projectId, languageId);
  if (language.isDefault) throw conflict('The default language is the source, so it has no translations to track.', { id: languageId });
  const paired = (await pairedLanguages(projectId)).find((candidate) => candidate.languageId === languageId);
  const pairs = [...(paired?.pairs ?? [])].map(([pageId, source]) => ({ pageId, sourceId: source.id }));
  const count = await prisma.$executeRaw`
    INSERT INTO "page_translation_review" (${REVIEW_COLUMNS()})
    SELECT t."id", ${sourceColumns()}, 'baseline', NULL, ${new Date()}::timestamp
    FROM jsonb_to_recordset(${JSON.stringify(pairs)}::jsonb) AS pair("pageId" text, "sourceId" text)
    JOIN "page" t ON t."id" = pair."pageId" AND t."projectId" = ${projectId}
    JOIN "page" s ON s."id" = pair."sourceId" AND s."projectId" = ${projectId}
    ON CONFLICT ("pageId") DO NOTHING`;
  return { count };
};

type PagePair = { from: string; to: string };

/** Copy reviews onto the pages' counterparts in another version. A review of
 *  the counterpart is replaced by a newer one. Two of the same moment are one
 *  review and its copy: if a link rewrite then changed the text of one, the
 *  right one is the one that matches the counterpart's source page as it is
 *  now. A source that has a counterpart too is followed to it. */
export const copyTranslationReviews = async (tx: Prisma.TransactionClient, projectId: string, pairs: PagePair[]) => {
  if (pairs.length === 0) return;
  await tx.$executeRaw`
    WITH pair AS (SELECT * FROM jsonb_to_recordset(${JSON.stringify(pairs)}::jsonb) AS pair("from" text, "to" text))
    INSERT INTO "page_translation_review" (${REVIEW_COLUMNS()})
    SELECT DISTINCT ON (t."id") t."id", r."projectId", coalesce(source_pair."to", r."sourcePageId"), r."sourceHash", r."sourceTitle",
      r."sourceDescription", r."sourceContent", r."decision", r."reviewedById", r."reviewedAt"
    FROM pair
    JOIN "page_translation_review" r ON r."pageId" = pair."from" AND r."projectId" = ${projectId}
    JOIN "page" t ON t."id" = pair."to" AND t."projectId" = ${projectId}
    LEFT JOIN pair source_pair ON source_pair."from" = r."sourcePageId"
    ORDER BY t."id", r."reviewedAt" DESC
    ON CONFLICT ("pageId") DO UPDATE SET ${OVERWRITE()}
    WHERE EXCLUDED."reviewedAt" > "page_translation_review"."reviewedAt"
      OR (EXCLUDED."reviewedAt" = "page_translation_review"."reviewedAt"
        AND EXCLUDED."sourceHash" <> "page_translation_review"."sourceHash"
        AND EXCLUDED."sourceHash" = (
          SELECT ${sourceFingerprint()} FROM "page" s WHERE s."id" = EXCLUDED."sourcePageId" AND s."projectId" = EXCLUDED."projectId"
        ))`;
};

/** A promote folds version pages into main's: once main's pages have their new
 *  text, bring the version's reviews along, and point the reviews of pages that
 *  moved to main at main's source pages. */
export const foldTranslationReviews = async (tx: Prisma.TransactionClient, projectId: string, pairs: PagePair[]) => {
  if (pairs.length === 0) return;
  await copyTranslationReviews(tx, projectId, pairs);
  await tx.$executeRaw`
    UPDATE "page_translation_review" AS r SET "sourcePageId" = pair."to"
    FROM jsonb_to_recordset(${JSON.stringify(pairs)}::jsonb) AS pair("from" text, "to" text)
    WHERE r."sourcePageId" = pair."from" AND r."projectId" = ${projectId}`;
};
