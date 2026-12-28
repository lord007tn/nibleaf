import type { Prisma } from '@nibleaf/database';

/**
 * What an import owes the pages it writes over. An import that keeps the draft
 * changes pages in place; one that replaces it deletes them and creates others
 * at the same addresses.
 */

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

/** Before a replacing import deletes the draft: a page or group hidden in it is
 *  also hidden in the page that takes its address, so replacing never shows one. */
export const carryOverToReplacement = async (tx: Prisma.TransactionClient, projectId: string, mainId: string, branchId: string) => {
  const replaced = await replacedPages(tx, projectId, mainId, branchId);
  const hide = replaced.filter(({ stored, next }) => stored.hidden && !next.hidden).map(({ next }) => next.id);
  if (hide.length > 0) await tx.page.updateMany({ where: { projectId, branchId, id: { in: hide } }, data: { hidden: true } });
};
