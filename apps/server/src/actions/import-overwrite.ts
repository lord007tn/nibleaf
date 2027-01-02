import type { Page, Prisma } from '@nibleaf/database';
import { PAGE_REVISION_MAX_BYTES } from '@nibleaf/shared/page-history';
import { revisionBefore, revisionRow, snapshotPage } from '@/lib/page-history';
import { trashRemovedPages } from './page-trash';

/**
 * What an import owes the pages it writes over. An import that keeps the draft
 * changes pages in place; one that replaces it deletes them and creates others
 * at the same addresses.
 */

/** What one import run leaves in the history of the pages it writes over. */
export interface ImportHistory {
  /** Who runs the import, shown as the author of the entries. */
  userId?: string;
  /** Pages that need no entry (any more): the run created them, or their earlier state is dealt with. */
  settled: Set<string>;
  /** When the run last wrote each page of the site itself. A page changed since then holds someone's edit. */
  written: Map<string, Date>;
  /** Addresses of the pages whose earlier text is over the page history's size limit. */
  tooLarge: string[];
  /** Page count when Trash changed. Zero means only empty groups moved. */
  trashed?: number;
}

export const createImportHistory = (userId?: string): ImportHistory => ({ userId, settled: new Set(), written: new Map(), tooLarge: [] });

type ImportedState = Partial<Pick<Page, 'title' | 'content' | 'description' | 'icon' | 'hidden'>> & { config?: unknown };

/** Put a page in its history before the import's first change to it. The caller
 *  holds the page's row lock. A page over the size limit is still overwritten,
 *  as an editor's save would do, and named in the import's summary. */
export const saveOverwrittenPage = async (tx: Prisma.TransactionClient, history: ImportHistory, page: Page, next: ImportedState) => {
  if (history.settled.has(page.id)) return;
  const outcome = await snapshotPage(
    tx,
    page,
    { ...next, title: next.title ?? page.title, content: next.content ?? page.content },
    history.userId,
    'import',
  );
  if (outcome === 'unchanged') return;
  history.settled.add(page.id);
  if (outcome === 'too-large') history.tooLarge.push(`/${page.path}`);
  return outcome;
};

export const importHistoryWarnings = ({ tooLarge }: ImportHistory): string[] =>
  tooLarge.length === 0
    ? []
    : [
        `The earlier text of ${tooLarge.length === 1 ? 'this page' : 'these pages'} was over the page history limit of ${PAGE_REVISION_MAX_BYTES / 1024} KB, so History does not have it: ${tooLarge.join(', ')}.`,
      ];

type Place = { languageId?: string; path: string };
const address = ({ languageId, path }: Place) => JSON.stringify([languageId, path]);

/** The pages and groups of a replacing import that take an address hidden in the
 *  draft. The import can turn a group into a page or a page into a group, so
 *  their kind doesn't count. A preview passes the pages of one language. */
export const takesHiddenAddress = <T extends Place & { hidden: boolean }>(
  stored: ReadonlyArray<Place & { hidden: boolean }>,
  incoming: readonly T[],
): T[] => {
  const hidden = new Set(stored.filter((page) => page.hidden).map(address));
  return incoming.filter((page) => !page.hidden && hidden.has(address(page)));
};

/** Pages read with their text at once, on each side: a page can be 2 MB. */
const REPLACED_CHUNK = 20;

/**
 * Before a replacing import deletes the draft:
 *  - what takes an address hidden in the draft is hidden too, so replacing never shows a page;
 *  - a page that takes a page's address starts its history with the text that page had;
 *  - a row without a match of the same kind in its language goes to Trash.
 */
export const carryOverToReplacement = async (
  tx: Prisma.TransactionClient,
  projectId: string,
  mainId: string,
  branchId: string,
  history: ImportHistory,
) => {
  const read = (id: string) =>
    tx.page.findMany({
      where: { projectId, branchId: id },
      orderBy: { id: 'asc' },
      select: { id: true, parentId: true, languageId: true, kind: true, path: true, hidden: true },
    });
  const [stored, incoming] = [await read(mainId), await read(branchId)];
  const hide = takesHiddenAddress(stored, incoming).map(({ id }) => id);
  if (hide.length > 0) await tx.page.updateMany({ where: { projectId, branchId, id: { in: hide } }, data: { hidden: true } });

  const nextAt = new Map(incoming.map((page) => [address(page), page]));
  const removed = stored.filter((page) => nextAt.get(address(page))?.kind !== page.kind);
  await trashRemovedPages(tx, projectId, removed, history.userId);
  if (removed.length) history.trashed = removed.filter((page) => page.kind === 'PAGE').length;
  const replaced = stored.flatMap((page) => {
    const next = page.kind === 'PAGE' ? nextAt.get(address(page)) : undefined;
    return next?.kind === 'PAGE' ? [{ from: page.id, to: next.id }] : [];
  });
  const now = new Date();
  for (let start = 0; start < replaced.length; start += REPLACED_CHUNK) {
    const pairs = replaced.slice(start, start + REPLACED_CHUNK);
    const found = await tx.page.findMany({ where: { projectId, id: { in: pairs.flatMap(({ from, to }) => [from, to]) } } });
    const pages = new Map(found.map((page) => [page.id, page]));
    const entries = pairs.flatMap(({ from, to }) => {
      const [page, next] = [pages.get(from), pages.get(to)];
      const revision = page && next && revisionBefore(page, next);
      if (!revision) return [];
      if (revision.tooLarge) history.tooLarge.push(`/${page.path}`);
      return revision.tooLarge ? [] : [revisionRow(next, revision, history.userId, now)];
    });
    if (entries.length > 0) await tx.pageRevision.createMany({ data: entries });
  }
};
