import { oversizedPageContent } from '@nibleaf/shared/page-limits';
import { joinPath } from '@nibleaf/shared/utils';
import { nextSiblingSlug } from '@/lib/sibling-slug';
import { readImportedPages } from './final-paths';
import { createdPageFields, type ImportedPage, overwrittenPageFields } from './page-fields';
import {
  ensureGroupPage,
  type ImportTarget,
  isPristineStarterPage,
  removeImportPlaceholders,
  reserveImportPage,
  type UpsertOutcome,
  writeImportPageContent,
} from './persistence';

/** Where an import puts its pages: the import branch, or memory for a preview. */
export interface ImportStore {
  removePlaceholders(): Promise<number>;
  group(group: { parentId: string | null; title: string; slug: string; position: number }): Promise<string>;
  reserve(page: Omit<ImportedPage, 'content'>): Promise<{ outcome: UpsertOutcome; id: string }>;
  readPages(): Promise<Array<{ id: string; path: string; kind: 'PAGE' | 'GROUP' }>>;
  write(id: string, content: string): Promise<void>;
}

export const databaseImportStore = (target: ImportTarget): ImportStore => ({
  removePlaceholders: () => removeImportPlaceholders(target),
  group: (group) => ensureGroupPage(target, group),
  reserve: (page) => reserveImportPage(target, page),
  readPages: () => readImportedPages(target),
  write: (id, content) => writeImportPageContent(target, id, content),
});

/** A page as an import can read or change it. */
export interface RehearsalRow {
  id: string;
  parentId: string | null;
  kind: 'PAGE' | 'GROUP';
  slug: string;
  path: string;
  title: string;
  description: string | null;
  icon: string | null;
  hidden: boolean;
  config: unknown;
  translationKey: string | null;
  position: number;
  content: string;
}

/**
 * The same steps on a copy of the pages in memory: nothing is written. Existing
 * pages keep their ids, so the result can be compared with what is stored.
 * `attached` names the pages with comments, access or history on them.
 * `tooLarge` collects the pages whose text the import would refuse to save.
 */
export const createRehearsalStore = (
  stored: readonly RehearsalRow[],
  attached: ReadonlySet<string> = new Set(),
): ImportStore & { pages: ReadonlyMap<string, RehearsalRow>; tooLarge: ReadonlySet<string> } => {
  const pages = new Map(stored.map((row) => [row.id, { ...row }]));
  const tooLarge = new Set<string>();
  // The import branch copies existing pages in one statement, so they share a creation time; new ones follow in order.
  const created = new Map<string, number>();
  const siblings = (parentId: string | null) => [...pages.values()].filter((row) => row.parentId === parentId);
  const add = async (page: { parentId: string | null; slug: string } & Partial<RehearsalRow> & Pick<RehearsalRow, 'kind' | 'title'>) => {
    const id = `new:${created.size + 1}`;
    created.set(id, created.size + 1);
    const taken = new Set(siblings(page.parentId).map((row) => row.slug));
    const slug = await nextSiblingSlug(page.slug, (candidate) => taken.has(candidate));
    const parent = page.parentId ? pages.get(page.parentId) : undefined;
    pages.set(id, {
      description: null,
      icon: null,
      hidden: false,
      config: null,
      translationKey: null,
      position: 0,
      content: '',
      ...page,
      id,
      slug,
      path: joinPath(parent?.path, slug),
    });
    return id;
  };
  return {
    pages,
    tooLarge,
    async removePlaceholders() {
      const removable = siblings(null).filter(
        (row) => row.kind === 'PAGE' && isPristineStarterPage(row) && !attached.has(row.id) && siblings(row.id).length === 0,
      );
      for (const row of removable) pages.delete(row.id);
      return removable.length;
    },
    async group(group) {
      const groups = siblings(group.parentId).filter((row) => row.kind === 'GROUP');
      const sameTitle = groups
        .filter((row) => row.title === group.title)
        .sort((a, b) => (created.get(a.id) ?? 0) - (created.get(b.id) ?? 0) || a.position - b.position || (a.slug < b.slug ? -1 : 1));
      const existing = groups.find((row) => row.slug === group.slug) ?? sameTitle[0];
      if (!existing) return add({ ...group, kind: 'GROUP' });
      existing.position = group.position;
      return existing.id;
    },
    async reserve(page) {
      const found = siblings(page.parentId).find((row) => row.kind === 'PAGE' && row.slug === page.slug);
      if (found) {
        Object.assign(found, overwrittenPageFields(page, found));
        return { outcome: 'updated', id: found.id };
      }
      const id = await add({ ...createdPageFields(page), kind: 'PAGE', parentId: page.parentId, slug: page.slug, hidden: page.hidden === true });
      return { outcome: 'imported', id };
    },
    readPages: async () => [...pages.values()].map(({ id, path, kind }) => ({ id, path, kind })),
    async write(id, content) {
      const row = pages.get(id);
      if (!row) throw new Error(`An imported page disappeared before its text was written: ${id}.`);
      if (oversizedPageContent(content, row.content) !== null) tooLarge.add(id);
      else row.content = content;
    },
  };
};
