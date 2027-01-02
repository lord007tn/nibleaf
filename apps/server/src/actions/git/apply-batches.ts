import { isDeepStrictEqual } from 'node:util';
import { type GitFileState, type Page, Prisma } from '@nibleaf/database';
import { prunePageHistory, revisionBefore, revisionRow } from '@/lib/page-history';
import type { ImportHistory, saveOverwrittenPage } from '../import-overwrite';

export type GitOverwrite = {
  page: Page;
  next: Parameters<typeof saveOverwrittenPage>[3];
  createdAt: Date;
};

/** The apply holds the page locks. Capture only the first change per page, as for a single overwrite. */
export async function saveGitHistory(tx: Prisma.TransactionClient, history: ImportHistory, changes: GitOverwrite[]) {
  const first = changes[0];
  if (!first) return;
  const pending: { page: Page; revision: NonNullable<ReturnType<typeof revisionBefore>>; createdAt: Date }[] = [];
  for (const { page, next, createdAt } of changes) {
    if (history.settled.has(page.id)) continue;
    const revision = revisionBefore(page, { ...next, title: next.title ?? page.title, content: next.content ?? page.content });
    if (!revision) continue;
    history.settled.add(page.id);
    if (revision.tooLarge) history.tooLarge.push(`/${page.path}`);
    else pending.push({ page, revision, createdAt });
  }
  if (!pending.length) return;
  const { projectId } = first.page;
  type Latest = Pick<Page, 'title' | 'content' | 'description' | 'icon' | 'hidden' | 'config'> & { pageId: string };
  const latest = await tx.$queryRaw<Latest[]>`
    SELECT DISTINCT ON ("pageId") "pageId", title, content, description, icon, hidden, config
    FROM page_revision WHERE "projectId" = ${projectId} AND "pageId" IN (${Prisma.join(pending.map(({ page }) => page.id))})
    ORDER BY "pageId", "createdAt" DESC, id DESC`;
  const previous = new Map(latest.map(({ pageId, ...snapshot }) => [pageId, snapshot]));
  const data = pending.flatMap(({ page, revision, createdAt }) =>
    isDeepStrictEqual(previous.get(page.id), revision.snapshot) ? [] : [revisionRow(page, revision, history.userId, createdAt)],
  );
  if (!data.length) return;
  await tx.pageRevision.createMany({ data });
  await prunePageHistory(tx, projectId, data);
}

export type FileStateUpdate = Pick<
  GitFileState,
  'path' | 'ownership' | 'pageId' | 'pagePathAtAgreement' | 'baseContent' | 'baseExists' | 'baseBlobSha' | 'remoteBlobSha'
>;

const FILE_STATE_BATCH_SIZE = 500;

/** The connection lock is held. A missing row must abort the apply, just as a single update does. */
export async function updateFileStates(tx: Prisma.TransactionClient, connectionId: string, updates: FileStateUpdate[]) {
  for (let start = 0; start < updates.length; start += FILE_STATE_BATCH_SIZE) {
    const batch = updates.slice(start, start + FILE_STATE_BATCH_SIZE);
    if (batch.length === 1 && batch[0]) {
      const { path, ...data } = batch[0];
      await tx.gitFileState.update({ where: { connectionId_path: { connectionId, path } }, data });
      continue;
    }
    const rows = batch.map(
      ({ path, ownership, pageId, pagePathAtAgreement, baseContent, baseExists, baseBlobSha, remoteBlobSha }) =>
        Prisma.sql`(${path}, ${ownership}, ${pageId}, ${pagePathAtAgreement}, ${baseContent}, ${baseExists}::boolean, ${baseBlobSha}, ${remoteBlobSha})`,
    );
    const count = await tx.$executeRaw`
      UPDATE git_file_state AS f
      SET ownership = v.ownership, "pageId" = v.page_id, "pagePathAtAgreement" = v.page_path, "baseContent" = v.content, "baseExists" = v.present,
          "baseBlobSha" = v.base_blob, "remoteBlobSha" = v.remote_blob, "updatedAt" = ${new Date()}
      FROM (VALUES ${Prisma.join(rows)}) AS v(path, ownership, page_id, page_path, content, present, base_blob, remote_blob)
      WHERE f."connectionId" = ${connectionId} AND f.path = v.path`;
    if (count !== batch.length) throw new Error('A Git file state changed during apply.');
  }
}
