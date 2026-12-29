import { createHash } from 'node:crypto';
import type { Prisma } from '@nibleaf/database';
import { AppError, conflict } from '@/errors';
import { isDatabaseBusy, isDatabaseTimeout, isWriteConflict } from '@/lib/sql-state';

/**
 * What a person can leave on a page that the database deletes with it. A page
 * with any of these is never "just the starter", whatever its text says.
 * Subpages go with their page too; callers check those on their own. Save dates
 * and the Git file a page came from also go, but they describe only the page.
 */
export const HAS_ATTACHMENTS = {
  OR: [
    { comments: { some: {} } },
    { audienceGrants: { some: {} } },
    { translationReview: { isNot: null } },
    // Somebody edited the page, even if its text is back to what it was.
    { revisions: { some: {} } },
  ],
} satisfies Prisma.PageWhereInput;

export const draftChanged = () => conflict('The draft changed during import. Your edits were preserved; retry the import.');

/** Someone asked to work in a version that an unfinished import is filling. */
export const versionImporting = () =>
  new AppError({
    code: 'branch:importing',
    message: 'This version belongs to an import that is still running. When the import finishes, reload and try again.',
  });

/** The import cannot finish now, and changed nothing. */
export const importStopped = () => new AppError({ code: 'import:busy', message: 'The import could not complete. Try again shortly.' });

/** Answers a transaction that failed because of another write, or ran out of
 *  time, with what the person can do, keeping the error as the cause. Anything
 *  else is thrown as it is. */
export const importTransactionFailure = (error: unknown): never => {
  if (error instanceof AppError) throw error;
  if (isWriteConflict(error)) throw Object.assign(draftChanged(), { cause: error });
  if (isDatabaseBusy(error)) throw new AppError({ code: 'import:busy', message: 'The server is busy. Try again shortly.', cause: error });
  if (isDatabaseTimeout(error)) {
    throw new AppError({ code: 'import:timed_out', message: 'The import timed out. Try again, or import less content at a time.', cause: error });
  }
  throw error;
};

const HALF = 32;
const half = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, HALF);

/**
 * The draft an import starts from, as one 64-character value in two halves: the
 * pages and settings, then what hangs off the pages. An import that keeps the
 * draft compares only the first half, because a new comment stays with its page;
 * one that replaces it compares both.
 *
 * Comments never change except for being resolved, so their ids are enough. An
 * audience's grants are created again on every save of it, so they count by page
 * and audience. Page history needs no entry: it is only written together with its
 * page, whose `updatedAt` is in the first half.
 */
export const draftFingerprint = async (db: Prisma.TransactionClient, projectId: string, branchId: string): Promise<string> => {
  const pages = await db.page.findMany({
    where: { projectId, branchId },
    orderBy: { id: 'asc' },
    select: { id: true, branchId: true, languageId: true, parentId: true, path: true, slug: true, kind: true, position: true, updatedAt: true },
  });
  const project = await db.project.findUniqueOrThrow({ where: { id: projectId }, select: { config: true } });
  const onDraft = { projectId, page: { branchId } };
  const comments = await db.comment.findMany({ where: onDraft, orderBy: { id: 'asc' }, select: { id: true } });
  const grants = await db.audienceGrant.findMany({
    where: onDraft,
    orderBy: [{ pageId: 'asc' }, { audienceId: 'asc' }],
    select: { pageId: true, audienceId: true },
  });
  const reviews = await db.pageTranslationReview.findMany({
    where: onDraft,
    orderBy: { pageId: 'asc' },
    select: { pageId: true, reviewedAt: true },
  });
  return half({ pages, config: project.config }) + half({ comments, grants, reviews });
};

/** Whether an import may still go ahead on a draft it saw earlier. */
export const isSameDraft = (seen: string, now: string, replacesDraft: boolean): boolean =>
  replacesDraft ? seen === now : seen.slice(0, HALF) === now.slice(0, HALF);
