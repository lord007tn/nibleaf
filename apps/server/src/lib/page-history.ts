import { isDeepStrictEqual } from 'node:util';
import { type Page, Prisma } from '@nibleaf/database';
import {
  PAGE_HISTORY_IDLE_MS,
  PAGE_HISTORY_INTERVAL_MS,
  PAGE_HISTORY_MAX_BYTES,
  PAGE_HISTORY_MAX_ENTRIES,
  PAGE_HISTORY_PROTECTED_ENTRIES,
  PAGE_HISTORY_RETENTION_MS,
  PAGE_REVISION_MAX_BYTES,
} from '@nibleaf/shared/page-history';
import { exceedsUtf8Bytes } from '@nibleaf/shared/page-limits';
import { badRequest } from '@/errors';

/** Why a page is about to change. A save is throttled; a restore and an import
 *  always leave what they replace in the history. */
type SnapshotTrigger = 'save' | 'restore' | 'import';

type PageState = { title: string; content: string; description?: string | null; icon?: string | null; hidden?: boolean; config?: unknown };

/** The history entry that keeps `page` as it is before `next` replaces it;
 *  null when nothing changes. An entry over the size limit can't be stored. */
export const revisionBefore = (page: Page, next: PageState) => {
  const settings = { description: page.description, icon: page.icon, hidden: page.hidden, config: page.config };
  const nextSettings = {
    description: next.description === undefined ? page.description : next.description,
    icon: next.icon === undefined ? page.icon : next.icon,
    hidden: next.hidden ?? page.hidden,
    config: next.config === undefined ? page.config : next.config,
  };
  const changed = next.title !== page.title || next.content !== page.content || !isDeepStrictEqual(settings, nextSettings);
  if (!changed) return null;
  const contentBytes = exceedsUtf8Bytes(page.content, PAGE_REVISION_MAX_BYTES)
    ? PAGE_REVISION_MAX_BYTES + 1
    : Buffer.byteLength(page.title) + Buffer.byteLength(page.content) + Buffer.byteLength(JSON.stringify(settings));
  return { snapshot: { title: page.title, content: page.content, ...settings }, contentBytes, tooLarge: contentBytes > PAGE_REVISION_MAX_BYTES };
};

/** The row that stores an entry on a page: the page itself, or the one that takes its place. */
export const revisionRow = (
  page: { id: string; projectId: string },
  { snapshot, contentBytes }: NonNullable<ReturnType<typeof revisionBefore>>,
  userId: string | undefined,
  createdAt: Date,
  // The database allows only these two; an import's entry reads as an autosave.
  reason: 'autosave' | 'before-restore' = 'autosave',
) => ({
  projectId: page.projectId,
  pageId: page.id,
  userId: userId ?? null,
  ...snapshot,
  config: snapshot.config ?? Prisma.JsonNull,
  contentBytes,
  reason,
  createdAt,
});

/** Caller holds the page row lock. Throttling, insertion, pruning and the page
 * write all commit together, including across tabs and server processes.
 * Before an import, `stored` means the history holds the page as it was. */
export async function snapshotPage(
  tx: Prisma.TransactionClient,
  page: Page,
  next: PageState,
  userId: string | undefined,
  trigger: SnapshotTrigger,
): Promise<'stored' | 'unchanged' | 'throttled' | 'too-large'> {
  // Preserve what the author is replacing, including their very first edit.
  const revision = revisionBefore(page, next);
  if (!revision) return 'unchanged';
  const beforeRestore = trigger === 'restore';
  const now = new Date();
  // A restore must remain undoable. Refuse it before any write when its safety
  // copy exceeds the cap; ordinary autosaves still succeed with an explicit note.
  if (beforeRestore && revision.tooLarge)
    throw badRequest('The current draft is too large to back up before restoring.', { reason: 'history_snapshot_too_large' });
  let due = trigger !== 'save';
  if (userId && trigger === 'save') {
    const state = await tx.pageRevisionState.findUnique({ where: { pageId_userId: { pageId: page.id, userId } } });
    due =
      !state ||
      now.getTime() - state.lastSavedAt.getTime() >= PAGE_HISTORY_IDLE_MS ||
      !state.lastSnapshotAt ||
      now.getTime() - state.lastSnapshotAt.getTime() >= PAGE_HISTORY_INTERVAL_MS;
    await tx.pageRevisionState.upsert({
      where: { pageId_userId: { pageId: page.id, userId } },
      create: { projectId: page.projectId, pageId: page.id, userId, lastSavedAt: now },
      update: { lastSavedAt: now },
    });
  }
  // Unattributed internal updates do not create an unthrottled history stream.
  if (revision.tooLarge) return 'too-large';
  if (!due) return 'throttled';
  if (!beforeRestore) {
    const latest = await tx.pageRevision.findFirst({
      where: { projectId: page.projectId, pageId: page.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { title: true, content: true, description: true, icon: true, hidden: true, config: true },
    });
    if (latest && isDeepStrictEqual(latest, revision.snapshot)) return trigger === 'import' ? 'stored' : 'unchanged';
  }
  await tx.pageRevision.create({ data: revisionRow(page, revision, userId, now, beforeRestore ? 'before-restore' : 'autosave') });
  // An import is not an edit the next import could lose.
  if (userId && trigger !== 'import') {
    await tx.pageRevisionState.upsert({
      where: { pageId_userId: { pageId: page.id, userId } },
      create: { projectId: page.projectId, pageId: page.id, userId, lastSavedAt: now, lastSnapshotAt: now },
      update: { lastSnapshotAt: now, lastSavedAt: now },
    });
  }
  await prunePageHistory(tx, page.projectId, [{ pageId: page.id, createdAt: now }]);
  return 'stored';
}

/** One cutoff per locked page that actually received a new revision. */
export async function prunePageHistory(tx: Prisma.TransactionClient, projectId: string, entries: { pageId: string; createdAt: Date }[]) {
  if (!entries.length) return;
  // Joining a page twice would count each revision twice against the retention limits.
  const latest = new Map<string, Date>();
  for (const { pageId, createdAt } of entries) {
    const previous = latest.get(pageId);
    if (!previous || createdAt > previous) latest.set(pageId, createdAt);
  }
  const cutoffs = Array.from(
    latest,
    ([pageId, createdAt]) => Prisma.sql`(${pageId}, ${new Date(createdAt.getTime() - PAGE_HISTORY_RETENTION_MS)}::timestamp)`,
  );
  // Scope both index scans to these pages, including the outer DELETE.
  const pages = Prisma.join([...latest.keys()]);
  // Retain the newest 50 OR everything less than 30 days old. The hard byte
  // budget and 200-row cap override both. Window sums retain a contiguous newest-first prefix,
  // so even many tiny/empty revisions never cause a JS content scan.
  await tx.$executeRaw`
    WITH ranked AS (
      SELECT id, "createdAt", cutoff,
        row_number() OVER per_page AS position,
        sum("contentBytes") OVER per_page AS bytes
      FROM page_revision JOIN (VALUES ${Prisma.join(cutoffs)}) AS pages(page_id, cutoff) ON "pageId" = page_id
      WHERE "projectId" = ${projectId} AND "pageId" IN (${pages})
      WINDOW per_page AS (PARTITION BY "pageId" ORDER BY "createdAt" DESC, id DESC ROWS UNBOUNDED PRECEDING)
    )
    DELETE FROM page_revision WHERE "projectId" = ${projectId} AND "pageId" IN (${pages})
      AND id IN (SELECT id FROM ranked WHERE position > ${PAGE_HISTORY_MAX_ENTRIES} OR bytes > ${PAGE_HISTORY_MAX_BYTES}
        OR (position > ${PAGE_HISTORY_PROTECTED_ENTRIES} AND "createdAt" < cutoff))
  `;
}
