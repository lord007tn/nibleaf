import { isDeepStrictEqual } from 'node:util';
import { type Page, Prisma } from '@nibleaf/database';
import { PAGE_HISTORY_IDLE_MS, PAGE_HISTORY_INTERVAL_MS, PAGE_HISTORY_MAX_BYTES, PAGE_REVISION_MAX_BYTES } from '@nibleaf/shared/page-history';
import { exceedsUtf8Bytes } from '@nibleaf/shared/page-limits';
import { badRequest } from '@/errors';

/** Why a page is about to change. A save is throttled; a restore and an import
 *  always leave what they replace in the history. */
type SnapshotTrigger = 'save' | 'restore' | 'import';

/** Caller holds the page row lock. Throttling, insertion, pruning and the page
 * write all commit together, including across tabs and server processes.
 * Before an import, `stored` means the history holds the page as it was. */
export async function snapshotPage(
  tx: Prisma.TransactionClient,
  page: Page,
  next: { title: string; content: string; description?: string | null; icon?: string | null; hidden?: boolean; config?: unknown },
  userId: string | undefined,
  trigger: SnapshotTrigger,
): Promise<'stored' | 'unchanged' | 'throttled' | 'too-large'> {
  if (page.kind !== 'PAGE') return 'unchanged';
  const beforeRestore = trigger === 'restore';
  const settings = { description: page.description, icon: page.icon, hidden: page.hidden, config: page.config };
  const nextSettings = {
    description: next.description === undefined ? page.description : next.description,
    icon: next.icon === undefined ? page.icon : next.icon,
    hidden: next.hidden ?? page.hidden,
    config: next.config === undefined ? page.config : next.config,
  };
  const changed = next.title !== page.title || next.content !== page.content || !isDeepStrictEqual(settings, nextSettings);
  if (!changed) return 'unchanged';
  const now = new Date();
  // Preserve what the author is replacing, including their very first edit.
  const snapshot = page;
  // A restore must remain undoable. Refuse it before any write when its safety
  // copy exceeds the cap; ordinary autosaves still succeed with an explicit note.
  const contentBytes = exceedsUtf8Bytes(snapshot.content, PAGE_REVISION_MAX_BYTES)
    ? PAGE_REVISION_MAX_BYTES + 1
    : Buffer.byteLength(snapshot.title) + Buffer.byteLength(snapshot.content) + Buffer.byteLength(JSON.stringify(settings));
  const tooLarge = contentBytes > PAGE_REVISION_MAX_BYTES;
  if (beforeRestore && tooLarge)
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
  if (tooLarge) return 'too-large';
  if (!due) return 'throttled';
  if (!beforeRestore) {
    const latest = await tx.pageRevision.findFirst({
      where: { projectId: page.projectId, pageId: page.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { title: true, content: true, description: true, icon: true, hidden: true, config: true },
    });
    if (latest && isDeepStrictEqual(latest, { title: snapshot.title, content: snapshot.content, ...settings }))
      return trigger === 'import' ? 'stored' : 'unchanged';
  }
  await tx.pageRevision.create({
    data: {
      projectId: page.projectId,
      pageId: page.id,
      userId: userId ?? null,
      title: snapshot.title,
      content: snapshot.content,
      ...settings,
      config: snapshot.config ?? Prisma.JsonNull,
      contentBytes,
      // The database allows only these two; an import's entry reads as an autosave.
      reason: beforeRestore ? 'before-restore' : 'autosave',
      createdAt: now,
    },
  });
  // An import is not an edit the next import could lose.
  if (userId && trigger !== 'import') {
    await tx.pageRevisionState.upsert({
      where: { pageId_userId: { pageId: page.id, userId } },
      create: { projectId: page.projectId, pageId: page.id, userId, lastSavedAt: now, lastSnapshotAt: now },
      update: { lastSnapshotAt: now, lastSavedAt: now },
    });
  }
  // Retain the newest 50 OR everything less than 30 days old. The hard byte
  // budget and 200-row cap override both. Window sums retain a contiguous newest-first prefix,
  // so even many tiny/empty revisions never cause a JS content scan.
  await tx.$executeRaw`
    WITH ranked AS (
      SELECT id, "createdAt",
        row_number() OVER (ORDER BY "createdAt" DESC, id DESC) AS position,
        sum("contentBytes") OVER (ORDER BY "createdAt" DESC, id DESC ROWS UNBOUNDED PRECEDING) AS bytes
      FROM page_revision WHERE "projectId" = ${page.projectId} AND "pageId" = ${page.id}
    )
    DELETE FROM page_revision WHERE "projectId" = ${page.projectId} AND "pageId" = ${page.id}
      AND id IN (SELECT id FROM ranked WHERE position > 200 OR bytes > ${PAGE_HISTORY_MAX_BYTES}
        OR (position > 50 AND "createdAt" < ${new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)}))
  `;
  return 'stored';
}
