import { type Branch, Prisma, prisma, removeAbandonedImports } from '@nibleaf/database';
import { createLogger } from '@nibleaf/logger';
import { newId } from '@nibleaf/shared/ids';
import {
  PAGE_HISTORY_MAX_BYTES,
  PAGE_HISTORY_MAX_ENTRIES,
  PAGE_HISTORY_PROTECTED_ENTRIES,
  PAGE_HISTORY_RETENTION_MS,
  PAGE_REVISION_MAX_BYTES,
} from '@nibleaf/shared/page-history';
import { exceedsUtf8Bytes, MAX_PAGE_CONTENT_BYTES, oversizedPageContent } from '@nibleaf/shared/page-limits';
import { joinPath } from '@nibleaf/shared/utils';
import type { CreateBranchBody, MergeBranchBody } from '@nibleaf/validators';
import { AppError, conflict, notFound } from '@/errors';
import { isDatabaseTimeout, isWriteConflict } from '@/lib/sql-state';
import {
  addForkCounterparts,
  analyzePromote,
  baselineOf,
  buildForkBaseline,
  FIELD_SQL,
  inheritForkBaseline,
  type MergePreview,
  type PageFields,
  type PromotePageRow,
  type PromotePlan,
  pageContentHash,
  previewFingerprint,
  recordLanded,
} from './branch-fork';
import { draftChanged, draftFingerprint, HAS_ATTACHMENTS, importTransactionFailure, isSameDraft, versionImporting } from './import-draft';
import { carryOverToReplacement, createImportHistory, type ImportHistory, saveOverwrittenPage } from './import-overwrite';
import { assertImportStaging, joinImportStaging, markImportStaging, settleImportStaging, startImportStaging } from './import-staging';
import { describeError } from './importers/describe-error';
import { trashRemovedPages } from './page-trash';
import { recomputeProjectPaths } from './pages';
import { copyTranslationReviews, foldTranslationReviews } from './translation-reviews';

const log = createLogger({ module: 'branches' });

/** The fork baseline is promote's bookkeeping and can be large; API responses
 *  and ordinary lookups leave it out. Only the promote read loads it. The import
 *  mark is always empty on a version that is returned to anyone. */
const publicBranch = { forkBaseline: true, importStagingAt: true } as const;
type PublicBranch = Omit<Branch, keyof typeof publicBranch>;

/** Every branch of a project, default ('main') first, without the ones an import is still filling. */
export const listBranches = async (projectId: string): Promise<PublicBranch[]> =>
  await prisma.branch.findMany({
    where: { projectId, importStagingAt: null },
    orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    omit: publicBranch,
  });

/** The project's required default branch. Missing data is an invariant error. */
export const getDefaultBranch = async (projectId: string, db: Prisma.TransactionClient = prisma) => {
  const defaults = await db.branch.findMany({ where: { projectId, isDefault: true }, take: 2, omit: publicBranch });
  if (defaults.length !== 1 || !defaults[0]) {
    throw new Error(`Project ${projectId} must have exactly one default branch.`);
  }
  return defaults[0];
};

/** Throw unless the branch exists in the project and people can work in it;
 *  returns it (without the fork baseline). Only an import itself passes
 *  `importing`, to reach the version it is filling. */
export const assertBranchInProject = async (
  projectId: string,
  id: string,
  db: Prisma.TransactionClient = prisma,
  { importing = false }: { importing?: boolean } = {},
): Promise<PublicBranch> => {
  const found = await db.branch.findFirst({ where: { id, projectId }, omit: { forkBaseline: true } });
  if (!found) {
    throw notFound('branch', { id });
  }
  const { importStagingAt, ...branch } = found;
  if (importStagingAt && !importing) throw versionImporting();
  return branch;
};

/** Create an empty, non-default branch used to assemble an authoritative
 * importer replacement away from the editable main tree. It is promoted only
 * after the whole import succeeds; failures can delete it without touching the
 * user's current draft. Until then it is marked as import staging, which keeps it
 * out of every list and publish. The mark goes with the version itself: the
 * promote moves its pages to main and deletes it in one transaction. */
export const createImportReplacementBranch = async (projectId: string, source: string, preserveExisting: boolean) => {
  await removeAbandonedImports(projectId).catch((error: unknown) =>
    log.warn({ projectId, stage: 'abandoned', cause: describeError(error) }, 'abandoned imports will be removed later'),
  );
  const name = stagingName(source);
  const branch = preserveExisting ? await createBranch(projectId, { name }, { importing: true }) : await createEmptyStaging(projectId, name);
  await startImportStaging(projectId, branch.id);
  return branch;
};

const createEmptyStaging = (projectId: string, name: string) =>
  prisma.$transaction(async (tx) => {
    const branch = await tx.branch.create({ data: { projectId, name, isDefault: false }, omit: publicBranch });
    await markImportStaging(tx, branch.id);
    return branch;
  });

const stagingName = (source: string) => `import-${source}-${newId()}`;

/** Stage a new version or a private copy to merge back into an existing one. */
export const createImportVersionBranch = async (projectId: string, replacementId: string, source: string, fromBranchId?: string) => {
  const name = stagingName(source);
  const branch = fromBranchId
    ? await createBranch(projectId, { name, fromBranchId }, { importing: true })
    : await createEmptyStaging(projectId, name);
  await joinImportStaging(replacementId, branch.id);
  return branch;
};

/** The versions an import adds beside main become ordinary ones, by the source's name. */
const releaseImportVersions = async (tx: Prisma.TransactionClient, projectId: string, versions: ReadonlyMap<string, string>) => {
  for (const [name, id] of versions) {
    // Somebody made a version with this name since the import looked.
    if (await tx.branch.findFirst({ where: { projectId, name }, select: { id: true } })) throw draftChanged();
    const { count } = await tx.branch.updateMany({
      where: { id, projectId, importStagingAt: { not: null } },
      data: { name, importStagingAt: null },
    });
    if (count !== 1) throw draftChanged();
  }
};

/** After main's pages are replaced (a replacing import; a promote merges in
 *  place and keeps main's page ids, so it doesn't call this), every other
 *  version's baseline names main page ids that no longer exist. Forget them in
 *  the same transaction, so those versions get `branch:baseline_missing`
 *  instead of a list of every page as deleted. `exceptId` is the version being
 *  consumed, which is deleted anyway. */
const forgetOtherForkPoints = (tx: Prisma.TransactionClient, projectId: string, exceptId: string) =>
  tx.branch.updateMany({ where: { projectId, isDefault: false, id: { not: exceptId } }, data: { forkedAt: null, forkBaseline: Prisma.DbNull } });

const importTransactionOptions = { isolationLevel: 'Serializable', timeout: 30_000 } as const;

export const captureImportDraft = async (projectId: string, versionId?: string) => {
  const id = versionId ?? (await getDefaultBranch(projectId)).id;
  return prisma.$transaction((tx) => draftFingerprint(tx, projectId, id), importTransactionOptions).catch(importTransactionFailure);
};

export interface ImportChanges {
  temporaryIds: readonly string[];
  skipMain?: boolean;
  apply(tx: Prisma.TransactionClient): Promise<void>;
  signal?: AbortSignal;
}

/** Atomically replace main with a completed import branch and, when supplied,
 * apply the imported project chrome in the same commit.
 *
 * Nothing left on a page meanwhile is deleted unseen. The transaction is
 * Serializable: what was committed before its snapshot is compared with
 * `expectedDraft`, and what commits after it (a comment only locks its page FOR
 * KEY SHARE, so the delete waits for it) makes PostgreSQL's cascading delete fail
 * with 40001, which is answered as a changed draft. What comes later still finds
 * no page and is refused to its writer. */
export const promoteImportReplacementBranch = async (
  projectId: string,
  id: string,
  projectConfig?: Prisma.InputJsonValue,
  expectedDraft?: string,
  preserveExisting = false,
  /** Pages of the import branch the source wrote, also where that changed nothing. */
  importedIds: readonly string[] = [],
  history: ImportHistory = createImportHistory(),
  /** Staging versions that become ordinary ones with this promote: their final name and id. */
  versions: ReadonlyMap<string, string> = new Map(),
  changes?: ImportChanges,
) => {
  await settleImportStaging(projectId, id);
  if (preserveExisting) return mergeBranch(projectId, id, {}, { expectedDraft, projectConfig, importedIds, history, versions, changes });
  const branch = await assertBranchInProject(projectId, id, prisma, { importing: true });
  if (branch.isDefault) throw conflict('The default branch cannot be promoted as an import replacement.');
  const main = await getDefaultBranch(projectId);
  await prisma
    .$transaction(async (tx) => {
      // Replacing main's pages is a structural page write: project lock first.
      await lockProject(tx, projectId);
      if (!changes?.skipMain) await tx.$queryRaw`SELECT id FROM git_connection WHERE "projectId" = ${projectId} FOR NO KEY UPDATE`;
      await assertImportStaging(tx, projectId, [branch.id, ...versions.values(), ...(changes?.temporaryIds ?? [])]);
      if (expectedDraft !== undefined && !isSameDraft(expectedDraft, await draftFingerprint(tx, projectId, main.id), true)) throw draftChanged();
      await changes?.apply(tx);
      if (!changes?.skipMain) {
        await carryOverToReplacement(tx, projectId, main.id, branch.id, history);
        // Nobody deleted these pages from the repository: Git sync forgets what it agreed about them, and compares their files afresh.
        await tx.$executeRaw`
        WITH forgotten AS (
          DELETE FROM "git_file_state" s USING "git_connection" c, "page" p
          WHERE s."connectionId" = c."id" AND c."projectId" = ${projectId} AND p."id" = s."pageId" AND p."branchId" = ${main.id}
          RETURNING s."connectionId", s.path
        )
        DELETE FROM "git_branch_agreement" a USING forgotten f
        WHERE a."connectionId" = f."connectionId" AND a.path = f.path`;
        await tx.page.deleteMany({ where: { projectId, branchId: main.id } });
        await tx.page.updateMany({ where: { projectId, branchId: branch.id }, data: { branchId: main.id } });
        await forgetOtherForkPoints(tx, projectId, branch.id);
      }
      await tx.branch.delete({ where: { id: branch.id }, select: { id: true } });
      await releaseImportVersions(tx, projectId, versions);
      if (projectConfig !== undefined) {
        await tx.project.update({ where: { id: projectId }, data: { config: projectConfig } });
      }
      changes?.signal?.throwIfAborted();
    }, importTransactionOptions)
    .catch(importTransactionFailure);
  return main;
};

/** The shared page-write project lock (see the page-write lock protocol): a
 *  structural page change takes it first, before any page row lock. NO KEY
 *  UPDATE, never FOR UPDATE, so inserts that reference the project (analytics,
 *  sessions, comments, deployments) are not blocked. */
const lockProject = (tx: Prisma.TransactionClient, projectId: string) =>
  tx.$queryRaw(Prisma.sql`SELECT 1 FROM "project" WHERE "id" = ${projectId} FOR NO KEY UPDATE`);

/** Create a branch by forking another branch's pages (the default by default).
 *  Pages are deep-copied with fresh ids and remapped parent links, so the new
 *  branch is an independent, editable copy across every language.
 *
 *  Every fork records a baseline (see ./branch-fork) so a later promote can
 *  merge three-way. A fork of main records main's pages; a fork of another
 *  version inherits that version's fork time and baseline, remapped onto the
 *  new copies, plus entries for the pages that version created. The source's
 *  pages, their hashes and their per-field values are read in ONE statement
 *  under the project lock, before any copy is written, so a save can't land
 *  between what is copied and what the baseline says was copied. A source
 *  without a baseline gives none, and promoting the new version is refused. */
export const createBranch = async (projectId: string, body: CreateBranchBody, { importing = false }: { importing?: boolean } = {}) => {
  const name = body.name.trim();
  const clash = await prisma.branch.findFirst({ where: { projectId, name }, select: { id: true } });
  if (clash) {
    throw conflict('A branch with that name already exists.', { name });
  }
  const source = body.fromBranchId ? await assertBranchInProject(projectId, body.fromBranchId) : await getDefaultBranch(projectId);

  return prisma.$transaction(
    async (tx) => {
      // Creating the copies is a structural page write: project lock first. It
      // also keeps the baseline consistent with structural changes on main.
      await lockProject(tx, projectId);
      // The source may have been promoted (and removed) since it was looked up.
      const from = await tx.branch.findFirst({
        where: { id: source.id, projectId },
        select: { isDefault: true, createdAt: true, forkedAt: true, forkBaseline: true },
      });
      if (!from) throw notFound('branch', { id: source.id });
      const forkedAt = from.isDefault ? new Date() : (from.forkedAt ?? from.createdAt);
      const sourcePages = await tx.$queryRaw<SourcePageRow[]>(
        Prisma.sql`SELECT "id", "parentId", "languageId", "path", "content", "config", "position", "updatedAt", ${FIELD_SQL()}, ${pageContentHash()} AS "hash"
          FROM "page" WHERE "projectId" = ${projectId} AND "branchId" = ${source.id} ORDER BY "position" ASC, "id" ASC`,
      );
      // old page id → new page id, so parentId links can be remapped onto the copies.
      const idMap = new Map<string, string>();
      for (const p of sourcePages) {
        idMap.set(p.id, newId());
      }
      const copyIdOf = (pageId: string) => idMap.get(pageId) ?? newId();
      const branch = await tx.branch.create({ data: { projectId, name, isDefault: false, forkedAt }, omit: publicBranch });
      if (importing) await markImportStaging(tx, branch.id);
      if (sourcePages.length > 0) {
        await tx.page.createMany({
          data: sourcePages.map((p) => ({
            id: copyIdOf(p.id),
            projectId,
            branchId: branch.id,
            languageId: p.languageId,
            parentId: p.parentId ? (idMap.get(p.parentId) ?? null) : null,
            kind: p.kind,
            title: p.title,
            slug: p.slug,
            path: p.path,
            icon: p.icon,
            description: p.description,
            content: p.content,
            config: p.config === null ? undefined : (p.config as Prisma.InputJsonValue),
            translationKey: p.translationKey,
            position: p.position,
            hidden: p.hidden,
          })),
        });
        // Git import identities follow the copies, so a copy that is later
        // promoted keeps updating from the same repository files.
        const languageByPage = new Map(sourcePages.map((p) => [p.id, p.languageId]));
        const sources = await tx.pageGitImportSource.findMany({
          where: { pageId: { in: sourcePages.map((p) => p.id) } },
          select: { pageId: true, path: true, branchId: true },
        });
        // One path per language in the copy: a row whose stored scope went stale
        // (its page was moved here) yields to the row already scoped here.
        const copies = new Map<string, { pageId: string; languageId: string; path: string; inScope: boolean }>();
        for (const s of sources) {
          const languageId = languageByPage.get(s.pageId) as string;
          const key = JSON.stringify([languageId, s.path]);
          const inScope = s.branchId === source.id;
          if (!copies.has(key) || (inScope && !copies.get(key)?.inScope)) copies.set(key, { pageId: s.pageId, languageId, path: s.path, inScope });
        }
        if (copies.size > 0) {
          await tx.pageGitImportSource.createMany({
            data: [...copies.values()].map((s) => ({
              pageId: idMap.get(s.pageId) as string,
              projectId,
              branchId: branch.id,
              languageId: s.languageId,
              path: s.path,
            })),
          });
        }
      }
      // The copies have the same text, so their translations are as reviewed as the originals'.
      await copyTranslationReviews(
        tx,
        projectId,
        [...idMap].map(([from, to]) => ({ from, to })),
      );
      // Only the copies are hashed now; the source's hashes came with its read.
      const copies = await tx.$queryRaw<{ id: string; hash: string; configHash: string }[]>(
        Prisma.sql`SELECT "id", ${pageContentHash()} AS "hash", md5(coalesce("config"::text, '')) AS "configHash"
          FROM "page" WHERE "projectId" = ${projectId} AND "branchId" = ${branch.id}`,
      );
      const copyById = new Map(copies.map((c) => [c.id, c]));
      const copyOf = (sourcePageId: string) => {
        const copyId = idMap.get(sourcePageId);
        return copyId ? copyById.get(copyId) : undefined;
      };
      let forkBaseline: Prisma.InputJsonObject | undefined;
      if (from.isDefault || importing) {
        forkBaseline = buildForkBaseline(sourcePages, (mainPageId) => copyOf(mainPageId) ?? { id: copyIdOf(mainPageId), hash: '', configHash: '' });
      } else {
        const inherited = baselineOf(from);
        if (inherited) {
          forkBaseline = inheritForkBaseline(inherited, sourcePages, copyOf);
          // The source learns the new copies of its own pages, so promoting
          // the two in either order folds instead of duplicating.
          await tx.branch.update({
            where: { id: source.id },
            data: { forkBaseline: addForkCounterparts(inherited, sourcePages, copyOf) },
            select: { id: true },
          });
        }
      }
      if (forkBaseline) await tx.branch.update({ where: { id: branch.id }, data: { forkBaseline }, select: { id: true } });
      return branch;
    },
    { timeout: 30_000 },
  );
};

type SourcePageRow = PageFields & {
  id: string;
  parentId: string | null;
  languageId: string;
  path: string;
  content: string;
  config: Prisma.JsonValue | null;
  position: number;
  updatedAt: Date;
  hash: string;
};

type PromoteRow = PromotePageRow & { branchId: string };

const IN_CHUNK = 1000;
const chunks = <T>(items: T[]) => Array.from({ length: Math.ceil(items.length / IN_CHUNK) }, (_, i) => items.slice(i * IN_CHUNK, (i + 1) * IN_CHUNK));

const baselineMissing = async (db: Prisma.TransactionClient, projectId: string, mainId: string, since: Date) =>
  new AppError({
    code: 'branch:baseline_missing',
    message: 'This version was created before Nibleaf could check main for changes, or copied from a version that was.',
    details: {
      since: since.toISOString(),
      // A hint only: it cannot see deletions and never allows the promote.
      mainPagesEditedOrCreatedSince: await db.page.count({
        where: { projectId, branchId: mainId, OR: [{ updatedAt: { gt: since } }, { createdAt: { gt: since } }] },
      }),
    },
  });

/** Read the version, main and the fork point for a promote, and analyze them.
 *  With `lock` (inside the promote transaction) it follows the page-write lock
 *  protocol: the project row (FOR NO KEY UPDATE), then the version row, then
 *  the page rows of BOTH branches in one ascending-id pass (FOR NO KEY UPDATE).
 *  That same locking query is the read, so no save on either side can land
 *  between it and the writes that follow; a save already in flight is waited
 *  for, then seen. The version row is locked FOR UPDATE: the protocol bans that
 *  only on project rows, and here it blocks any page insert into the version
 *  (its foreign key needs a KEY SHARE lock) until the promote ends.
 *
 *  Main-side page creates are held off by the project lock `createPage` takes
 *  (#301). As a backstop for any writer that skips it, `mergeBranch` also
 *  re-reads main's addresses after locking and refuses if a new page would
 *  collide.
 *
 *  Without `lock` it is a plain read (the preview). A version without a
 *  baseline returns no plan: promote refuses it. */
const readPromoteState = async (db: Prisma.TransactionClient, projectId: string, branchId: string, mainId: string, lock: boolean) => {
  if (lock) {
    await lockProject(db, projectId);
    const locked = await db.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT "id" FROM "branch" WHERE "id" = ${branchId} AND "projectId" = ${projectId} FOR UPDATE`,
    );
    if (locked.length === 0) throw notFound('branch', { id: branchId });
  }
  const branch = await db.branch.findFirst({ where: { id: branchId, projectId }, select: { createdAt: true, forkedAt: true, forkBaseline: true } });
  if (!branch) throw notFound('branch', { id: branchId });
  const baseline = baselineOf(branch);
  if (!baseline) return { branch, analysis: null };
  const rows = await db.$queryRaw<PromoteRow[]>(
    Prisma.sql`SELECT "id", "branchId", "parentId", "path", "languageId", "position", "updatedAt", ${FIELD_SQL()}, ${pageContentHash()} AS "hash"
      FROM "page" WHERE "projectId" = ${projectId} AND "branchId" IN (${mainId}, ${branchId})
      ORDER BY "id" ASC ${lock ? Prisma.sql`FOR NO KEY UPDATE` : Prisma.empty}`,
  );
  const languages = await db.language.findMany({ where: { projectId }, select: { id: true, code: true } });
  const mainPages = rows.filter((r) => r.branchId === mainId);
  const versionPages = rows.filter((r) => r.branchId === branchId);
  const languageCodes = new Map(languages.map((l) => [l.id, l.code]));
  const result = analyzePromote(mainPages, versionPages, baseline, languageCodes);
  return { branch, analysis: result ? { rows, languageCodes, ...result } : null };
};

const assertPromotable = async (projectId: string, id: string, options?: { importing: boolean }) => {
  const branch = await assertBranchInProject(projectId, id, prisma, options);
  if (branch.isDefault) {
    throw conflict('The default branch cannot be merged into itself.');
  }
  return { branch, main: await getDefaultBranch(projectId) };
};

/** What changed on main since this version was created (a plain read; promote
 *  repeats it under its locks). Without a baseline the list is empty and
 *  `baselineComplete` is false: promote will refuse. */
export const getMergePreview = async (projectId: string, id: string): Promise<MergePreview> => {
  const { branch, main } = await assertPromotable(projectId, id);
  const { analysis } = await readPromoteState(prisma, projectId, branch.id, main.id, false);
  return analysis?.preview ?? { changedOnMainSinceFork: [], baselineComplete: false, fingerprint: previewFingerprint([]) };
};

/** A conditional write found its row changed or gone. Nothing is committed. */
const promoteRaced = () => conflict('Pages changed while promoting. Nothing was changed; try again.', { reason: 'promote_raced' });

/** Lock the rows promote will delete FOR UPDATE, in ascending id order. That
 *  blocks anything that would hang off them meanwhile (a comment, a grant, a
 *  child page: their foreign keys need KEY SHARE), so nothing is acknowledged
 *  and then cascade-deleted. */
const lockForDelete = async (tx: Prisma.TransactionClient, projectId: string, sortedIds: string[]) => {
  for (const chunk of chunks(sortedIds)) {
    await tx.$queryRaw(
      Prisma.sql`SELECT "id" FROM "page" WHERE "projectId" = ${projectId} AND "id" IN (${Prisma.join(chunk)}) ORDER BY "id" ASC FOR UPDATE`,
    );
  }
};

/** Delete locked rows by id, then check none is left. Cascades between chunks
 *  are expected (a parent's chunk takes its children with it), so per-chunk
 *  counts are not compared. */
const deleteLocked = async (tx: Prisma.TransactionClient, projectId: string, ids: string[]) => {
  for (const chunk of chunks(ids)) await tx.page.deleteMany({ where: { projectId, id: { in: chunk } } });
  for (const chunk of chunks(ids)) {
    if ((await tx.page.count({ where: { id: { in: chunk } } })) > 0) throw promoteRaced();
  }
};

/** Pages that moved onto main take their Git import identity with them: the
 *  row is re-scoped to main so it never names the deleted version. A row whose
 *  file main already holds (same language and path) is left as it is, since
 *  the unique key allows one per branch; Git import lets such a stale row yield
 *  to main's own. Rows already scoped to main are untouched. */
const rescopeImportIdentities = async (tx: Prisma.TransactionClient, projectId: string, mainId: string, movedIds: string[]) => {
  const key = (s: { languageId: string; path: string }) => JSON.stringify([s.languageId, s.path]);
  const stale: { pageId: string; languageId: string; path: string }[] = [];
  for (const chunk of chunks(movedIds)) {
    const rows = await tx.pageGitImportSource.findMany({
      where: { projectId, pageId: { in: chunk }, branchId: { not: mainId } },
      select: { pageId: true, languageId: true, path: true },
    });
    stale.push(...rows);
  }
  if (stale.length === 0) return;
  const held = new Set<string>();
  for (const chunk of chunks(stale)) {
    const rows = await tx.pageGitImportSource.findMany({
      where: { projectId, branchId: mainId, OR: chunk.map((s) => ({ languageId: s.languageId, path: s.path })) },
      select: { languageId: true, path: true },
    });
    for (const r of rows) held.add(key(r));
  }
  // One row per file: the lowest page id wins, the rest stay as they are.
  const rescoped: string[] = [];
  for (const s of [...stale].sort((a, b) => a.pageId.localeCompare(b.pageId, 'en'))) {
    if (held.has(key(s))) continue;
    held.add(key(s));
    rescoped.push(s.pageId);
  }
  for (const chunk of chunks(rescoped)) {
    await tx.pageGitImportSource.updateMany({ where: { projectId, pageId: { in: chunk } }, data: { branchId: mainId } });
  }
};

/** The main snapshot has already been written. Fill only the space left after
 * main's own history, without loading bodies or pruning a main revision. */
const carryRecovery = async (
  tx: Prisma.TransactionClient,
  projectId: string,
  versionId: string,
  mainId: string,
  plan: PromotePlan,
  priorHistory: ReadonlySet<string>,
  userId?: string,
) => {
  // An unchanged copy whose main page was removed might still have earlier
  // edits. Keep it recoverable without bringing the page back into the tree.
  const orphaned: { id: string; parentId: string | null }[] = [];
  for (const chunk of chunks(plan.dropVersionIds)) {
    orphaned.push(
      ...(await tx.page.findMany({
        where: { projectId, branchId: versionId, id: { in: chunk }, revisions: { some: { projectId } } },
        select: { id: true, parentId: true },
      })),
    );
  }
  await trashRemovedPages(tx, projectId, orphaned, userId, { splitOversized: true });

  // A first save can immediately add a maximum-size snapshot. Keep that slot
  // free in the protected window and byte budget wherever main had history.
  const cutoff = new Date(Date.now() - PAGE_HISTORY_RETENTION_MS);
  let trimmed = 0;
  for (const chunk of chunks(plan.consumed)) {
    const pairs = Prisma.join(chunk.map(({ copyId, mainId }) => Prisma.sql`(${copyId}, ${mainId}, ${priorHistory.has(mainId)}::boolean)`));
    const [result] = await tx.$queryRaw<{ trimmed: number }[]>(Prisma.sql`
      WITH pairs(copy, target, has_prior) AS (VALUES ${pairs}),
      existing AS (
        SELECT p.copy, p.target, p.has_prior, count(r.id) AS entries, coalesce(sum(r."contentBytes"), 0) AS bytes
        FROM pairs p LEFT JOIN page_revision r ON r."pageId" = p.target AND r."projectId" = ${projectId}
        GROUP BY p.copy, p.target, p.has_prior
      ), ranked AS (
        SELECT r.id, e.target,
          e.entries + row_number() OVER newest <=
            CASE WHEN e.has_prior THEN ${PAGE_HISTORY_PROTECTED_ENTRIES - 1}::int ELSE ${PAGE_HISTORY_MAX_ENTRIES} END AND
          e.bytes + sum(r."contentBytes") OVER newest <=
            CASE WHEN e.has_prior THEN ${PAGE_HISTORY_MAX_BYTES - PAGE_REVISION_MAX_BYTES}::int ELSE ${PAGE_HISTORY_MAX_BYTES} END AND
          (e.entries + row_number() OVER newest <= ${PAGE_HISTORY_PROTECTED_ENTRIES} OR r."createdAt" >= ${cutoff}) AS fits
        FROM existing e JOIN page_revision r ON r."pageId" = e.copy AND r."projectId" = ${projectId}
        WINDOW newest AS (PARTITION BY e.copy ORDER BY r."createdAt" DESC, r.id DESC ROWS UNBOUNDED PRECEDING)
      ), moved AS (
        UPDATE page_revision r SET "pageId" = ranked.target FROM ranked WHERE r.id = ranked.id AND ranked.fits
      )
      SELECT count(DISTINCT target)::int AS trimmed FROM ranked WHERE NOT fits
    `);
    trimmed += result?.trimmed ?? 0;
    // A copied parent might now have a different address. Prefer its stable
    // main identity over the path fallback used by Trash restore.
    await tx.$executeRaw(Prisma.sql`
      UPDATE page_trash t SET "parentId" = p.target FROM (VALUES ${pairs}) AS p(copy, target, has_prior)
      WHERE t."projectId" = ${projectId} AND t."branchId" = ${versionId} AND t."parentId" = p.copy
    `);
  }
  await tx.pageTrash.updateMany({ where: { projectId, branchId: versionId }, data: { branchId: mainId } });
  return trimmed;
};

/** A page's save dates (`PageRevisionState`) say which of its edits the next
 *  import would overwrite, so an edit made in a version takes its date along to
 *  the main page. The cleared snapshot date makes the next save there store the
 *  promoted text in the page history first. */
const carrySaveDates = async (tx: Prisma.TransactionClient, projectId: string, mainOf: ReadonlyMap<string, string>) => {
  for (const chunk of chunks([...mainOf.keys()])) {
    const saves = await tx.pageRevisionState.findMany({
      where: { projectId, pageId: { in: chunk } },
      select: { pageId: true, userId: true, lastSavedAt: true },
    });
    for (const { pageId: copyId, userId, lastSavedAt } of saves) {
      const pageId = mainOf.get(copyId);
      if (!pageId) continue;
      const where = { pageId_userId: { pageId, userId } };
      const held = await tx.pageRevisionState.findUnique({ where, select: { lastSavedAt: true } });
      const latest = held && held.lastSavedAt > lastSavedAt ? held.lastSavedAt : lastSavedAt;
      await tx.pageRevisionState.upsert({
        where,
        create: { projectId, pageId, userId, lastSavedAt: latest },
        update: { lastSavedAt: latest, lastSnapshotAt: null },
      });
    }
  }
};

/** Promote copies version bodies over main pages. Each copied body is held to
 *  the shared page rule against the main page's stored body: a page over
 *  MAX_PAGE_CONTENT_BYTES may not grow. Main's rows are already locked by the
 *  promote read, and only bodies over the cap are compared. A refusal is a 413
 *  `page:too_large` listing the pages; nothing is promoted. */
const assertPromotedContentFits = async (
  tx: Prisma.TransactionClient,
  projectId: string,
  mainId: string,
  updates: ReadonlyArray<{ id: string; contentFrom?: string }>,
  sources: ReadonlyMap<string, { content: string }>,
  rows: ReadonlyArray<{ id: string; path: string }>,
) => {
  const overCap = updates.flatMap((update) => {
    const next = update.contentFrom ? sources.get(update.contentFrom)?.content : undefined;
    return next !== undefined && exceedsUtf8Bytes(next, MAX_PAGE_CONTENT_BYTES) ? [{ id: update.id, next }] : [];
  });
  if (overCap.length === 0) return;
  const stored = new Map<string, string>();
  for (const chunk of chunks(overCap.map((update) => update.id))) {
    for (const page of await tx.page.findMany({ where: { id: { in: chunk }, projectId, branchId: mainId }, select: { id: true, content: true } })) {
      stored.set(page.id, page.content);
    }
  }
  const paths = new Map(rows.map((row) => [row.id, row.path]));
  const refused = overCap.flatMap(({ id, next }) => {
    const bytes = oversizedPageContent(next, stored.get(id));
    return bytes === null ? [] : [{ id, path: paths.get(id) ?? '', bytes }];
  });
  if (refused.length === 0) return;
  throw new AppError({
    code: 'page:too_large',
    message: `These pages are larger than the ${MAX_PAGE_CONTENT_BYTES / (1024 * 1024)} MiB page limit: ${refused.map((page) => page.path).join(', ')}. Split them into smaller pages in the version, then promote again. Nothing was changed.`,
    details: { bytes: Math.max(...refused.map((page) => page.bytes)), limit: MAX_PAGE_CONTENT_BYTES, pages: refused },
  });
};

/** Named versions join the transaction that also promotes the default version. */
const runMerge = (
  tx: Prisma.TransactionClient | undefined,
  merge: (client: Prisma.TransactionClient) => Promise<void>,
  options: { timeout: number; isolationLevel?: 'Serializable' },
) => (tx ? merge(tx) : prisma.$transaction(merge, options));

/** Promote a version into the default branch ('main').
 *   - No baseline: 409 `branch:baseline_missing`, nothing changed.
 *   - A plan that would put pages inside each other: 409
 *     `branch:promote_blocked`, confirmed or not.
 *   - Pages changed on main since the fork: 409 `branch:main_changed` with the
 *     preview, unless `confirmPreview` equals the fingerprint of the preview
 *     computed here, under the locks. A preview that changed since the writer
 *     reviewed it answers 409 again, with the fresh one.
 *  Then main's pages are merged in place from the version, field by field
 *  (their ids stay stable), new version pages move in, and the version is
 *  removed; see ./branch-fork for the rules. The check and every write share
 *  one locked transaction, every update is conditional on the row it read,
 *  and every row it deletes is locked FOR UPDATE first. Only rows from the
 *  locked read are ever deleted, so a page created meanwhile is kept (or, if
 *  it would collide with an incoming page, the promote is refused). */
export const mergeBranch = async (
  projectId: string,
  id: string,
  body: MergeBranchBody = {},
  context:
    | { userId?: string }
    | {
        expectedDraft?: string;
        projectConfig?: Prisma.InputJsonValue;
        importedIds?: readonly string[];
        history: ImportHistory;
        versions?: ReadonlyMap<string, string>;
        changes?: ImportChanges;
        into?: { tx: Prisma.TransactionClient; id: string; name: string };
      } = {},
) => {
  const importGuard = 'history' in context ? context : undefined;
  const history = 'history' in context ? context.history : createImportHistory(context.userId);
  const missedText = new Map<string, string[]>();
  let trimmedHistoryPages = 0;
  const into = importGuard?.into;
  const { branch, main } = into
    ? {
        branch: await assertBranchInProject(projectId, id, into.tx, { importing: true }),
        main: await assertBranchInProject(projectId, into.id, into.tx),
      }
    : await assertPromotable(projectId, id, { importing: importGuard !== undefined });
  if (into && (main.isDefault || main.name !== into.name)) throw draftChanged();
  try {
    await runMerge(
      into?.tx,
      async (tx) => {
        if (importGuard) {
          await lockProject(tx, projectId);
          await assertImportStaging(tx, projectId, [
            branch.id,
            ...(importGuard.versions?.values() ?? []),
            ...(importGuard.changes?.temporaryIds ?? []),
          ]);
          await importGuard.changes?.apply(tx);
        }
        const state = await readPromoteState(tx, projectId, branch.id, main.id, true);
        const expectedDraft = importGuard?.expectedDraft;
        if (expectedDraft !== undefined && !isSameDraft(expectedDraft, await draftFingerprint(tx, projectId, main.id), false)) throw draftChanged();
        if (!state.analysis) throw await baselineMissing(tx, projectId, main.id, state.branch.forkedAt ?? state.branch.createdAt);
        const { rows, preview, plan, languageCodes } = state.analysis;
        if (plan.blocked) {
          throw new AppError({
            code: 'branch:promote_blocked',
            message: 'Promoting would put pages inside each other. Move one of them in the version, then promote again.',
            details: { ...preview, reason: 'cycle' },
          });
        }
        if (preview.changedOnMainSinceFork.length > 0 && body.confirmPreview !== preview.fingerprint) {
          throw new AppError({
            code: 'branch:main_changed',
            message: 'Pages on main changed since this version was created. Review them before promoting.',
            details: { ...preview },
          });
        }
        const seen = new Map(rows.map((r) => [r.id, r.updatedAt]));
        const row = (rowId: string) => ({ id: rowId, updatedAt: seen.get(rowId) ?? new Date(0) });
        const one = (count: number) => {
          if (count !== 1) throw promoteRaced();
        };

        const consumedIds = plan.consumed.map((c) => c.copyId);
        const toDelete = [...consumedIds, ...plan.dropVersionIds, ...plan.deleteMainIds].sort();
        await lockForDelete(tx, projectId, toDelete);
        const known = new Set(rows.map((r) => r.id));
        // A page that appeared under a row we delete, after our read, would be
        // cascade-deleted with it. Now that those rows are locked none can
        // appear; refuse if one already did.
        for (const chunk of chunks(toDelete)) {
          const children = await tx.page.findMany({ where: { parentId: { in: chunk } }, select: { id: true } });
          if (children.some((c) => !known.has(c.id))) throw promoteRaced();
        }
        // An import only removes starter pages with nothing on them. If one got a
        // comment or anything else since it was set aside, refuse: the next import
        // keeps it. One committed after this transaction's snapshot isn't seen
        // here; the Serializable cascade below fails on it instead.
        if (importGuard) {
          for (const chunk of chunks(plan.deleteMainIds)) {
            if ((await tx.page.count({ where: { id: { in: chunk }, ...HAS_ATTACHMENTS } })) > 0) throw draftChanged();
          }
        }
        // A main page created after the read, at the address the promote gives
        // a version page, would end up a duplicate. The late page's own address
        // is where it lands after the promote: under its parent's final path.
        // (createPage's project lock, from #301, rules late pages out; this is
        // the backstop for any writer that skips it.)
        const incoming = new Set(plan.incoming.map((a) => `${a.languageId}\u0000${a.path}`));
        if (incoming.size > 0) {
          const mainNow = await tx.page.findMany({
            where: { projectId, branchId: main.id },
            select: { id: true, languageId: true, path: true, slug: true, parentId: true },
          });
          const landsAt = (p: { path: string; slug: string; parentId: string | null }) =>
            p.parentId ? joinPath(plan.finalPaths.get(p.parentId) ?? p.path.slice(0, -p.slug.length - 1), p.slug) : p.slug;
          if (mainNow.some((p) => !known.has(p.id) && incoming.has(`${p.languageId}\u0000${landsAt(p)}`))) throw promoteRaced();
        }

        const sourceIds = [...new Set(plan.mainUpdates.flatMap((u) => [u.contentFrom, u.configFrom].filter((x): x is string => Boolean(x))))];
        const sources = new Map<string, { id: string; content: string; config: Prisma.JsonValue }>();
        for (const chunk of chunks(sourceIds)) {
          const found = await tx.page.findMany({
            where: { id: { in: chunk }, projectId, branchId: branch.id },
            select: { id: true, content: true, config: true },
          });
          for (const p of found) sources.set(p.id, p);
        }
        await assertPromotedContentFits(tx, projectId, main.id, plan.mainUpdates, sources, rows);
        // Check before snapshotting: the promotion snapshot may be skipped or deduplicated.
        const priorHistory = new Set<string>();
        if (!importGuard) {
          for (const chunk of chunks(plan.consumed.map(({ mainId }) => mainId))) {
            const existing = await tx.pageRevision.groupBy({ by: ['pageId'], where: { projectId, pageId: { in: chunk } } });
            for (const { pageId } of existing) priorHistory.add(pageId);
          }
        }
        for (const update of plan.mainUpdates) {
          const content = update.contentFrom ? sources.get(update.contentFrom) : undefined;
          const config = update.configFrom ? sources.get(update.configFrom) : undefined;
          if ((update.contentFrom && !content) || (update.configFrom && !config)) throw promoteRaced();
          const data = {
            ...update.data,
            ...(content ? { content: content.content } : {}),
            ...(config ? { config: config.config ?? Prisma.DbNull } : {}),
          };
          const changesHistory = content || config || 'title' in data || 'description' in data || 'icon' in data || 'hidden' in data;
          if (importGuard || changesHistory) {
            const page = await tx.page.findFirst({ where: { ...row(update.id), projectId, branchId: main.id } });
            if (!page) throw promoteRaced();
            const saved = await saveOverwrittenPage(tx, history, page, { ...update.data, content: content?.content, config: config?.config });
            // The warning names replaced bodies at the addresses writers can open after promotion.
            if (!importGuard && saved === 'too-large' && content && content.content !== page.content) {
              const path = `/${plan.finalPaths.get(page.id) ?? page.path}`;
              const codes = missedText.get(path) ?? [];
              codes.push(languageCodes.get(page.languageId) ?? page.languageId);
              missedText.set(path, codes);
            }
          }
          one((await tx.page.updateMany({ where: { ...row(update.id), projectId, branchId: main.id }, data })).count);
        }
        for (const move of plan.moves) {
          one(
            (await tx.page.updateMany({ where: { ...row(move.id), projectId, branchId: branch.id }, data: { branchId: main.id, ...move.data } }))
              .count,
          );
        }
        // Comments and reader grants on a consumed copy follow it to the main
        // page. A dropped copy (deleted on main and untouched in the version)
        // still goes away with the version.
        if (consumedIds.length > 0) {
          const mainOf = new Map(plan.consumed.map((c) => [c.copyId, c.mainId]));
          for (const chunk of chunks(consumedIds)) {
            const commented = await tx.comment.groupBy({ by: ['pageId'], where: { pageId: { in: chunk } } });
            for (const { pageId } of commented) {
              const target = pageId ? mainOf.get(pageId) : undefined;
              if (pageId && target) await tx.comment.updateMany({ where: { pageId }, data: { pageId: target } });
            }
            const grants = await tx.audienceGrant.findMany({
              where: { pageId: { in: chunk } },
              select: { id: true, audienceId: true, pageId: true },
            });
            for (const grant of grants) {
              const target = grant.pageId ? mainOf.get(grant.pageId) : undefined;
              if (!target) continue;
              const scopeKey = `PAGE:${target}`;
              const existing = await tx.audienceGrant.findUnique({
                where: { audienceId_scopeKey: { audienceId: grant.audienceId, scopeKey } },
                select: { id: true },
              });
              // The main page already grants this audience: the copy's grant is a duplicate.
              if (existing) await tx.audienceGrant.delete({ where: { id: grant.id } });
              else await tx.audienceGrant.update({ where: { id: grant.id }, data: { pageId: target, scopeKey } });
            }
          }
        }
        const updated = new Set(plan.mainUpdates.map((u) => u.id));
        if (importGuard) {
          // The import has replaced the edits made so far, or the source has
          // them too: only a later save is an edit the next import can lose.
          const imported = new Set(importGuard.importedIds);
          const written = plan.consumed.filter((c) => updated.has(c.mainId) || imported.has(c.copyId)).map((c) => c.mainId);
          for (const chunk of chunks(written)) await tx.pageRevisionState.deleteMany({ where: { projectId, pageId: { in: chunk } } });
        } else {
          await carrySaveDates(tx, projectId, new Map(plan.consumed.filter((c) => updated.has(c.mainId)).map((c) => [c.copyId, c.mainId])));
          // A recent writer on main may never have saved the version. Their
          // first edit must preserve the promoted state too.
          for (const chunk of chunks([...history.settled])) {
            await tx.pageRevisionState.updateMany({ where: { projectId, pageId: { in: chunk } }, data: { lastSnapshotAt: null } });
          }
        }
        // Translation reviews made in the version follow its pages too.
        await foldTranslationReviews(
          tx,
          projectId,
          plan.consumed.map((c) => ({ from: c.copyId, to: c.mainId })),
        );
        // Surviving children have moved. Only the removed main rows belong in Trash.
        if (!importGuard && plan.deleteMainIds.length) {
          const removed = new Set(plan.deleteMainIds);
          const pages = rows.filter((page) => page.branchId === main.id && removed.has(page.id));
          if (pages.length !== removed.size) throw promoteRaced();
          await trashRemovedPages(tx, projectId, pages, history.userId);
        }
        if (!importGuard) trimmedHistoryPages = await carryRecovery(tx, projectId, branch.id, main.id, plan, priorHistory, history.userId);
        await deleteLocked(tx, projectId, toDelete);
        await rescopeImportIdentities(
          tx,
          projectId,
          main.id,
          plan.moves.map((m) => m.id),
        );
        // Every version page was moved, folded or dropped; anything left would
        // be lost with the version.
        if ((await tx.page.count({ where: { projectId, branchId: branch.id } })) > 0) throw promoteRaced();
        await tx.branch.delete({ where: { id: branch.id }, select: { id: true } });
        if (importGuard?.versions) await releaseImportVersions(tx, projectId, importGuard.versions);
        // Pages that landed on main under a new id: other versions note it, so
        // they fold into them (or, if main deletes them later, keep them
        // deleted) instead of bringing them back as new pages.
        if (!into && plan.landed.length > 0) {
          const others = await tx.branch.findMany({
            where: { projectId, isDefault: false },
            select: { id: true, createdAt: true, forkedAt: true, forkBaseline: true },
          });
          for (const other of others) {
            const otherBaseline = baselineOf(other);
            const next = otherBaseline ? recordLanded(otherBaseline, plan.landed) : null;
            if (next) await tx.branch.update({ where: { id: other.id }, data: { forkBaseline: next }, select: { id: true } });
          }
        }
        if (!into) await recomputeProjectPaths(projectId, tx);
        if (importGuard?.projectConfig !== undefined) {
          await tx.project.update({ where: { id: projectId }, data: { config: importGuard.projectConfig } });
        }
        importGuard?.changes?.signal?.throwIfAborted();
      },
      { timeout: 60_000, ...(importGuard ? { isolationLevel: 'Serializable' as const } : {}) },
    );
  } catch (error) {
    if (importGuard) return importTransactionFailure(error);
    if (isWriteConflict(error)) throw promoteRaced();
    if (isDatabaseTimeout(error)) {
      throw new AppError({ code: 'branch:promote_timed_out', message: 'Promotion timed out. Nothing changed. Try again.', cause: error });
    }
    throw error;
  }
  const result = trimmedHistoryPages ? { ...main, trimmedHistoryPages } : main;
  if (missedText.size > 0) {
    const withoutHistory = [...missedText].flatMap(([path, codes]) => (codes.length === 1 ? [path] : codes.map((code) => `${path} (${code})`)));
    log.warn(
      { projectId, branchId: id, pagesOverHistoryLimit: withoutHistory.slice(0, 20) },
      'Previous text exceeded the History limit during promotion',
    );
    return { ...result, withoutHistory };
  }
  return result;
};

/** Delete a non-default branch (its pages cascade away). */
export const deleteBranch = async (projectId: string, id: string) => {
  const branch = await assertBranchInProject(projectId, id);
  if (branch.isDefault) {
    throw conflict('You cannot delete the default branch.');
  }
  await prisma.branch.delete({ where: { id }, select: { id: true } });
  return { id };
};
