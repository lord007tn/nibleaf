import type { Page, Prisma } from '@nibleaf/database';
import { PAGE_REVISION_MAX_BYTES } from '@nibleaf/shared/page-history';
import { snapshotPage } from '@/lib/page-history';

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
}

export const createImportHistory = (userId?: string): ImportHistory => ({ userId, settled: new Set(), written: new Map(), tooLarge: [] });

type ImportedState = Partial<Pick<Page, 'title' | 'content' | 'description' | 'icon' | 'hidden'>> & { config?: unknown };

/** Put a page in its history before the import's first change to it. The caller
 *  holds the page's row lock. A page over the size limit is still overwritten,
 *  as an editor's save would do, and named in the import's summary. */
export const saveOverwrittenPage = async (tx: Prisma.TransactionClient, history: ImportHistory, page: Page, next: ImportedState): Promise<void> => {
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
};

export const importHistoryWarnings = ({ tooLarge }: ImportHistory): string[] =>
  tooLarge.length === 0
    ? []
    : [
        `The earlier text of ${tooLarge.length === 1 ? 'this page' : 'these pages'} was over the page history limit of ${PAGE_REVISION_MAX_BYTES / 1024} KB, so History does not have it: ${tooLarge.join(', ')}.`,
      ];

/** Pages of the draft with the page that takes their address in a replacing import. */
const replacedPages = async (tx: Prisma.TransactionClient, projectId: string, mainId: string, branchId: string) => {
  const read = (id: string) =>
    tx.page.findMany({
      where: { projectId, branchId: id },
      orderBy: { id: 'asc' },
      select: { id: true, languageId: true, kind: true, path: true, hidden: true },
    });
  const place = (page: { languageId: string; kind: string; path: string }) => JSON.stringify([page.languageId, page.kind, page.path]);
  const incoming = new Map((await read(branchId)).map((page) => [place(page), page]));
  return (await read(mainId)).flatMap((stored) => {
    const next = incoming.get(place(stored));
    return next ? [{ stored, next }] : [];
  });
};

/**
 * Before a replacing import deletes the draft, for each page that another takes
 * the address of:
 *  - a page or group hidden in the draft stays hidden, so replacing never shows one;
 *  - the text it had becomes the first entry in the new page's history.
 */
export const carryOverToReplacement = async (
  tx: Prisma.TransactionClient,
  projectId: string,
  mainId: string,
  branchId: string,
  history: ImportHistory,
) => {
  const replaced = await replacedPages(tx, projectId, mainId, branchId);
  const hide = replaced.filter(({ stored, next }) => stored.hidden && !next.hidden).map(({ next }) => next.id);
  if (hide.length > 0) await tx.page.updateMany({ where: { projectId, branchId, id: { in: hide } }, data: { hidden: true } });
  // One at a time: a page can be 2 MB.
  for (const { stored, next } of replaced) {
    if (stored.kind !== 'PAGE') continue;
    const page = await tx.page.findUniqueOrThrow({ where: { id: stored.id } });
    await saveOverwrittenPage(tx, history, { ...page, id: next.id }, await tx.page.findUniqueOrThrow({ where: { id: next.id } }));
  }
};
