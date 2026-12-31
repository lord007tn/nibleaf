import { createHash } from 'node:crypto';
import { Prisma, prisma } from '@nibleaf/database';
import { type ObservedPage, readsAsText } from './apply';
import { neverImported } from './reconcile';

type Agreement = {
  path: string;
  ownership: string;
  pageId: string | null;
  baseContent: string | null;
  baseExists: boolean;
  baseBlobSha?: string | null;
  createdAt: Date;
};
type PageText = Pick<ObservedPage, 'title' | 'content' | 'description' | 'icon'>;
/** What Trash holds of a page: its text when it was deleted (`before` null), and its history. */
type TrashedText = PageText & { pageId: string; before: string | null };

export const gitBlobSha = (content: string) =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(content)}\0`)
    .update(content)
    .digest('hex');

/**
 * The files whose recorded agreement can't be trusted. A connection saved
 * before #1105 recorded every file of the repository as agreed, whatever the
 * page at its address said, or without any page. Only those rows carry a blob
 * sha. One is trusted when
 *  - a sync has agreed on another text since (the text is no longer that blob), or
 *  - the page reads as the file, or did at some time after the row was written:
 *    its history or its copy in Trash says so.
 * Otherwise nothing shows that the page ever held the file's text. The caller
 * treats the file as new, which imports it or asks; it is never deleted or
 * written over. That includes a true agreement whose evidence is gone: a page
 * deleted forever, or edited with no history entry of the text before it.
 */
export const untrustedAgreements = async (
  projectId: string,
  states: readonly Agreement[],
  pages: ReadonlyMap<string, ObservedPage>,
  locate: (path: string) => { relative: string } | null,
): Promise<Set<string>> => {
  const untrusted = new Set(states.filter(neverImported).map((state) => state.path));
  const unproven = states.flatMap((state) => {
    const { pageId, baseContent, baseBlobSha } = state;
    if (state.ownership !== 'SHARED' || !state.baseExists || !baseBlobSha || !pageId || baseContent === null) return [];
    // Text that was not valid UTF-8 has another sha than its file.
    if (gitBlobSha(baseContent) !== baseBlobSha && !baseContent.includes('\uFFFD')) return [];
    const location = locate(state.path);
    if (!location) return [];
    const matches = (text: PageText) => readsAsText(baseContent, location.relative, text);
    const page = pages.get(pageId);
    return page && matches(page) ? [] : [{ path: state.path, pageId, since: state.createdAt, matches }];
  });
  if (unproven.length === 0) return untrusted;

  const gone = [...new Set(unproven.flatMap(({ pageId }) => (pages.has(pageId) ? [] : [pageId])))];
  const trashed =
    gone.length === 0
      ? []
      : await prisma.$queryRaw<TrashedText[]>`
          SELECT p->>'id' AS "pageId", NULL AS "before", p->>'title' AS "title", p->>'content' AS "content", p->>'description' AS "description", p->>'icon' AS "icon"
          FROM "page_trash" t, jsonb_array_elements(t."payload"->'pages') p
          WHERE t."projectId" = ${projectId} AND p->>'id' IN (${Prisma.join(gone)})
          UNION ALL
          SELECT r->>'pageId', r->>'createdAt', r->>'title', r->>'content', r->>'description', r->>'icon'
          FROM "page_trash" t, jsonb_array_elements(coalesce(t."payload"->'revisions', '[]'::jsonb)) r
          WHERE t."projectId" = ${projectId} AND r->>'pageId' IN (${Prisma.join(gone)})`;
  // One page at a time: its history can hold megabytes.
  for (const { path, pageId, since, matches } of unproven) {
    const texts: PageText[] = pages.has(pageId)
      ? await prisma.pageRevision.findMany({
          where: { projectId, pageId, createdAt: { gte: since } },
          select: { title: true, content: true, description: true, icon: true },
        })
      : trashed.filter((text) => text.pageId === pageId && (text.before === null || new Date(text.before) >= since));
    if (!texts.some(matches)) untrusted.add(path);
  }
  return untrusted;
};
