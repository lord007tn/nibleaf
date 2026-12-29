import { STARTER_GETTING_STARTED_CONTENT, STARTER_GETTING_STARTED_ICON, STARTER_GETTING_STARTED_TITLE } from '@nibleaf/auth/starter-content';
import { starterWelcome } from '@nibleaf/auth/starter-site';
import { Prisma, prisma } from '@nibleaf/database';
import { INTERFACE_LOCALES } from '@nibleaf/i18n/locales';
import { importedPageIcon } from '@nibleaf/shared/page-icons';
import { exceedsUtf8Bytes, MAX_PAGE_CONTENT_BYTES } from '@nibleaf/shared/page-limits';
import { baselineOf } from '../branch-fork';
import { getDefaultBranch } from '../branches';
import { draftChanged, HAS_ATTACHMENTS } from '../import-draft';
import { type ImportHistory, saveOverwrittenPage } from '../import-overwrite';
import { getDefaultLanguage } from '../languages';
import { assertPageContentFits, createPage } from '../pages';
import { CLEANUP_TRANSACTION, isCleanupLockTimeout, limitCleanupLockWait } from './cleanup-locks';
import { createdPageFields, type ImportedPage, overwrittenPageFields } from './page-fields';

/**
 * Idempotent page-upsert machinery shared by every importer (Git, Mintlify,
 * Ghost, …). Pages are matched by (branch, language, parent, slug) so
 * re-importing updates in place instead of duplicating.
 */

export interface ImportTarget {
  projectId: string;
  branchId: string;
  languageId: string;
  /** Set when these pages are the site's own, not the import branch's copies:
   *  each keeps its earlier state in its history before it is overwritten. */
  history?: ImportHistory;
}

/** The project's default branch + language — where importers without an explicit target write. */
export const defaultImportTarget = async (projectId: string): Promise<ImportTarget> => {
  const [branch, language] = await Promise.all([getDefaultBranch(projectId), getDefaultLanguage(projectId)]);
  return { projectId, branchId: branch.id, languageId: language.id };
};

const normalizeWhitespace = (value: string) => value.replace(/\s+/g, ' ').trim();
// Only the first page of each signup template. Other samples stay in the draft.
const introductions = [
  { slug: 'getting-started', title: STARTER_GETTING_STARTED_TITLE, icon: STARTER_GETTING_STARTED_ICON, content: STARTER_GETTING_STARTED_CONTENT },
  ...INTERFACE_LOCALES.filter(({ code }) => code !== 'en').map(({ code }) => ({ ...starterWelcome(code), icon: null })),
].map((page) => ({ ...page, content: normalizeWhitespace(page.content) }));
const introductionSlugs = [...new Set(introductions.map((page) => page.slug))];

const starterFields = {
  id: true,
  slug: true,
  title: true,
  icon: true,
  description: true,
  hidden: true,
  config: true,
  translationKey: true,
  content: true,
} as const;

type StarterCandidate = {
  slug: string;
  title: string;
  icon: string | null;
  description: string | null;
  hidden: boolean;
  config: unknown;
  translationKey: string | null;
  content: string;
};

/** Whether a root starter page is exactly as Nibleaf created it: every field
 * sign-up sets (title, icon, text) still matches, and every field it leaves
 * empty (description, settings, translation key, hidden) still is.
 * Ignore whitespace changes and keep every other edit, including renames. */
export const isPristineStarterPage = (page: StarterCandidate): boolean => {
  const untouchedSettings = page.description === null && !page.hidden && page.config === null && page.translationKey === null;
  if (!untouchedSettings) return false;
  const content = normalizeWhitespace(page.content);
  return introductions.some(
    (initial) => page.slug === initial.slug && page.title === initial.title && page.icon === initial.icon && content === initial.content,
  );
};

/** The main pages these pages were copied from, by copy id. The import branch is
 * a copy of the draft, and removing a copy removes its original at the merge. */
const originalsOf = async (tx: Prisma.TransactionClient, target: ImportTarget, ids: readonly string[]): Promise<ReadonlyMap<string, string>> => {
  const branch = await tx.branch.findFirst({
    where: { id: target.branchId, projectId: target.projectId },
    select: { forkedAt: true, forkBaseline: true },
  });
  const pages = (branch && baselineOf(branch)?.pages) ?? {};
  return new Map(Object.entries(pages).flatMap(([mainId, { copyId }]) => (ids.includes(copyId) ? [[copyId, mainId] as const] : [])));
};

/**
 * Remove only untouched starter pages before a real import, so the promise
 * that nothing a writer edited is deleted holds.
 *
 * An unlocked read only finds candidates. The deletion then runs in one
 * transaction under the page-write lock protocol: project row first
 * (`FOR NO KEY UPDATE`, which also holds off new child pages), then the
 * candidate rows `FOR UPDATE` in ascending id order, which waits for any
 * autosave in flight. Each candidate is re-read and re-checked there —
 * signature, no child pages, and nothing a person left on it (HAS_ATTACHMENTS)
 * — and only rows that still qualify go.
 *
 * On an import branch the pages are copies, which never carry comments or
 * grants, so the original on main is checked as well. What lands on the original
 * after this is caught when the branch is merged (`mergeBranch`).
 */
export const removeImportPlaceholders = async (target: ImportTarget): Promise<number> => {
  const scope = { projectId: target.projectId, branchId: target.branchId, languageId: target.languageId, parentId: null, kind: 'PAGE' as const };
  const where = { ...scope, slug: { in: introductionSlugs } };
  const candidates = (await prisma.page.findMany({ where, select: starterFields })).filter(isPristineStarterPage).map((page) => page.id);
  if (candidates.length === 0) return 0;
  const ids = [...candidates].sort();
  try {
    return await prisma.$transaction(async (tx) => {
      await limitCleanupLockWait(tx);
      await tx.$queryRaw`SELECT 1 FROM "project" WHERE "id" = ${target.projectId} FOR NO KEY UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "page" WHERE "id" IN (${Prisma.join(ids)}) ORDER BY "id" FOR UPDATE`;
      const originals = await originalsOf(tx, target, ids);
      const attached = new Set(
        (await tx.page.findMany({ where: { id: { in: [...ids, ...originals.values()] }, ...HAS_ATTACHMENTS }, select: { id: true } })).map(
          (page) => page.id,
        ),
      );
      const pristine = (await tx.page.findMany({ where: { ...where, id: { in: ids } }, select: starterFields }))
        .filter((page) => isPristineStarterPage(page) && !attached.has(page.id) && !attached.has(originals.get(page.id) ?? ''))
        .map((page) => page.id);
      if (pristine.length === 0) return 0;
      const parents = new Set(
        (await tx.page.findMany({ where: { parentId: { in: pristine } }, select: { parentId: true } })).map((child) => child.parentId),
      );
      const deletable = pristine.filter((id) => !parents.has(id));
      if (deletable.length === 0) return 0;
      return (await tx.page.deleteMany({ where: { id: { in: deletable } } })).count;
    }, CLEANUP_TRANSACTION);
  } catch (error) {
    // A lock stayed busy for 10 s (a long Git sync holds the project lock):
    // keep the starter page rather than fail the import.
    if (isCleanupLockTimeout(error)) return 0;
    throw error;
  }
};

/**
 * Find-or-create a GROUP page under `parentId`. When the group already exists
 * and a `position` is given, the position is refreshed so re-imports keep the
 * source ordering; otherwise the existing group is left untouched.
 *
 * The exact slug match is authoritative; only when no sibling group carries the
 * slug do we fall back to a title match (needed because, when the desired slug
 * is taken by a non-group sibling, creation suffixes the slug — `guides-2` —
 * and the title is then what keeps re-imports finding that same group). The
 * title fallback is ordered by createdAt, then by place, so repeated imports
 * deterministically pick the same (oldest) group instead of a nondeterministic
 * row. An import preview (./import-store.ts) picks by the same order.
 */
export const ensureGroupPage = async (
  target: ImportTarget,
  group: { parentId: string | null; title: string; slug: string; icon?: string; position?: number },
): Promise<string> => {
  const { projectId, branchId, languageId } = target;
  const scope = { projectId, branchId, languageId, parentId: group.parentId, kind: 'GROUP' as const };
  const existing =
    (await prisma.page.findFirst({ where: { ...scope, slug: group.slug }, select: { id: true } })) ??
    (await prisma.page.findFirst({
      where: { ...scope, title: group.title },
      orderBy: [{ createdAt: 'asc' }, { position: 'asc' }, { slug: 'asc' }],
      select: { id: true },
    }));
  if (existing) {
    if (group.position !== undefined) {
      await prisma.page.update({ where: { id: existing.id }, data: { position: group.position } });
    }
    return existing.id;
  }
  const created = await createImportPage(projectId, {
    title: group.title,
    slug: group.slug,
    kind: 'GROUP',
    parentId: group.parentId,
    languageId,
    branchId,
    // Only icons the reader draws; an unknown one is dropped, never an import failure.
    ...(group.icon !== undefined ? { icon: importedPageIcon(group.icon) } : {}),
    ...(group.position !== undefined ? { position: group.position } : {}),
  });
  return created.id;
};

/** Only an import may add pages to the version it is filling. */
const createImportPage = (projectId: string, body: Parameters<typeof createPage>[1]) => createPage(projectId, body, undefined, { importing: true });

export type UpsertOutcome = 'imported' | 'updated';

/**
 * Upsert one leaf page by (parent, slug). Optional fields are only written when
 * provided, so callers that omit them (e.g. the Git import) keep the stored values.
 */
export const upsertLeafPage = async (target: ImportTarget, page: ImportedPage): Promise<UpsertOutcome> => (await upsertPage(target, page)).outcome;

/** {@link upsertLeafPage} that also returns the row id, for importers whose
 * pages have child pages of their own (GitBook nests pages under pages). */
export const upsertPage = async (target: ImportTarget, page: ImportedPage): Promise<{ outcome: UpsertOutcome; id: string }> =>
  persistPage(target, page);

/** Reserve addresses without replacing an existing body until all destinations are known. */
export const reserveImportPage = async (target: ImportTarget, page: Omit<ImportedPage, 'content'>) => persistPage(target, page);

const persistPage = async (
  target: ImportTarget,
  page: Omit<ImportedPage, 'content'> & { content?: string },
): Promise<{ outcome: UpsertOutcome; id: string }> => {
  const { projectId, branchId, languageId } = target;
  // Scoped to kind PAGE so a leaf import can never overwrite a sibling GROUP
  // row that happens to carry the same slug — the create path below (via
  // uniqueSiblingSlug in createPage) suffixes the slug instead.
  const found = await prisma.page.findFirst({
    where: { projectId, branchId, languageId, parentId: page.parentId, slug: page.slug, kind: 'PAGE' },
    select: { id: true, config: true, icon: true },
  });
  if (found) {
    const data = { ...overwrittenPageFields(page, found), ...(page.content !== undefined ? { content: page.content } : {}) };
    await updateImportPage(target, found.id, data, page.content);
    return { outcome: 'updated', id: found.id };
  }
  const created = await createImportPage(projectId, {
    ...createdPageFields(page),
    slug: page.slug,
    content: page.content,
    parentId: page.parentId,
    languageId,
    branchId,
  });
  // createPage has no visibility input; hidden pages are flagged right after.
  const { updatedAt } = page.hidden ? await prisma.page.update({ where: { id: created.id }, data: { hidden: true } }) : created;
  target.history?.settled.add(created.id);
  target.history?.written.set(created.id, updatedAt);
  return { outcome: 'imported', id: created.id };
};

/** Content writes keep the editor's size rule, including legacy oversized pages. */
export const writeImportPageContent = async (target: ImportTarget, id: string, content: string): Promise<void> => {
  await updateImportPage(target, id, { content }, content);
};

type ImportPageData = Partial<ReturnType<typeof overwrittenPageFields>> & { content?: string };

/** Overwrites a page. One of the site's own keeps its earlier state in its
 *  history first, and is left alone, with the import refused, when someone
 *  changed it since the run last wrote it. Refusing keeps their text on the
 *  page at any size; the history has a limit. */
const updateImportPage = async (target: ImportTarget, id: string, data: ImportPageData, content?: string) => {
  const where = { id, projectId: target.projectId, branchId: target.branchId, languageId: target.languageId };
  const { history } = target;
  const oversized = content !== undefined && exceedsUtf8Bytes(content, MAX_PAGE_CONTENT_BYTES);
  if (!oversized && !history) {
    await prisma.page.update({ where, data });
    return;
  }
  const updatedAt = await prisma.$transaction(async (tx) => {
    const [stored] = await tx.$queryRaw<Array<{ content: string }>>`
      SELECT content FROM "page" WHERE id = ${id} AND "projectId" = ${target.projectId}
      AND "branchId" = ${target.branchId} AND "languageId" = ${target.languageId} FOR NO KEY UPDATE`;
    if (oversized) assertPageContentFits(content, stored?.content);
    if (history) {
      const page = await tx.page.findFirst({ where });
      const written = history.written.get(id);
      if (!page || (written && written.getTime() !== page.updatedAt.getTime())) throw draftChanged();
      await saveOverwrittenPage(tx, history, page, data);
    }
    return (await tx.page.update({ where, data, select: { updatedAt: true } })).updatedAt;
  });
  history?.written.set(id, updatedAt);
};
