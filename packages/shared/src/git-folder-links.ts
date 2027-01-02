import { publishedVersionSlugs } from './site';
import { themeContentLocation } from './theme-repository';
import { slugifyUnicode } from './utils';

/** Private publish inputs. Only the derived boolean may travel with a page. */
export const folderLinkSources = {
  gitConnection: {
    select: {
      contentPath: true,
      importBranchId: true,
      importLanguageId: true,
      files: {
        where: { ownership: 'SHARED', baseExists: true, pageId: { not: null } },
        select: { path: true, pageId: true, branchId: true, languageId: true },
      },
    },
  },
  gitSettings: { select: { settings: true } },
} as const;

export const folderLinkSource = { gitImportSource: { select: { path: true } } } as const;

interface Project {
  branches: { id: string; name: string; isDefault: boolean }[];
  languages: { id: string; code: string; isDefault: boolean }[];
  gitConnection?: {
    contentPath: string;
    importBranchId: string | null;
    importLanguageId: string | null;
    files: { path: string; pageId: string | null; branchId: string | null; languageId: string | null }[];
  } | null;
  gitSettings?: { settings: unknown } | null;
}
interface Page {
  id: string;
  kind: string;
  path: string;
  branchId: string;
  languageId: string;
  gitImportSource?: { path: string } | null;
}

const scope = (page: Page) => JSON.stringify([page.branchId, page.languageId]);

/** A live sync binding wins over an older one-way import. A tombstone or
 * multiple files claiming the same page cannot establish a directory base. */
export function folderLinkFlags(project: Project, pages: Page[]): (page: Page) => { folderLinks?: boolean } {
  const sync = project.gitConnection;
  if (!sync && !pages.some((page) => page.gitImportSource)) return () => ({});
  const slugs = publishedVersionSlugs(project.branches);
  const versions = project.branches.map((branch) => ({ ...branch, slug: slugs.get(branch.id) ?? branch.id }));
  const context = { project: { versions, languages: project.languages } };
  const branch = sync?.importBranchId ?? versions.find((row) => row.isDefault)?.id;
  const language = project.languages.find((row) => (sync?.importLanguageId ? row.id === sync.importLanguageId : row.isDefault));
  const bindings = new Map<string, string | null>();
  for (const file of sync?.files ?? []) {
    if (!file.pageId) continue;
    const inScope = (!file.branchId || file.branchId === branch) && (!file.languageId || file.languageId === language?.id);
    bindings.set(file.pageId, inScope && !bindings.has(file.pageId) ? file.path : null);
  }
  const settings = project.gitSettings?.settings as { path?: unknown } | undefined;
  const root = typeof settings?.path === 'string' ? settings.path.trim().replaceAll('\\', '/').split('/').filter(Boolean).join('/') : '';
  const prefix = root ? `${root}/` : '';
  const landings = new Set<string>();
  const participating = new Set<string>();
  for (const page of pages) {
    if (page.kind !== 'PAGE') continue;
    const path = bindings.get(page.id);
    if (path !== undefined) {
      if (!sync || !path || !language || page.languageId !== language.id || page.branchId !== branch || !/\/index\.mdx?$/i.test(path)) continue;
      const location = themeContentLocation(path, context, sync.contentPath);
      if (!location || location.versionId !== branch || location.languageCode !== language.code || !location.relative.includes('/')) continue;
    } else {
      const source = page.gitImportSource?.path;
      if (!source?.startsWith(prefix) || !/\/index\.mdx?$/i.test(source.slice(prefix.length))) continue;
    }
    // A numbered sibling or a literal /folder/index page is not the folder.
    const folder = (path ?? page.gitImportSource?.path)?.split('/').at(-2);
    if (!folder || page.path.split('/').at(-1) !== slugifyUnicode(folder)) continue;
    landings.add(page.id);
    participating.add(scope(page));
  }
  return (page: Page) => (page.kind === 'PAGE' && participating.has(scope(page)) ? { folderLinks: landings.has(page.id) } : {});
}
