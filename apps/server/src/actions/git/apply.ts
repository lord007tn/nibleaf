import { Prisma } from '@nibleaf/database';
import { importedPageIcon } from '@nibleaf/shared/page-icons';
import { oversizedPageContent } from '@nibleaf/shared/page-limits';
import { themeContentLocation } from '@nibleaf/shared/theme-repository';
import { joinPath, slugifyUnicode } from '@nibleaf/shared/utils';
import { HAS_ATTACHMENTS } from '../import-draft';
import { createImportHistory, type ImportHistory, saveOverwrittenPage } from '../import-overwrite';
import { deriveTitle, humanize, serializeGitPage } from '../importers/content';
import { isExactStarterPage, referencedStarters } from '../importers/starter-page';
import { deletePage, lockProjectTree } from '../page-trash';
import { type GitOverwrite, saveGitHistory } from './apply-batches';
import { GitSyncError } from './failure';
import { readGitFile, type Visibility, visibilityFields } from './visibility';

/**
 * Applies a reconciled Git result to Nibleaf pages inside ONE caller-owned
 * transaction, so a sync either lands completely (pages + file ledger) or not
 * at all.
 *
 * Locking follows the shared page-write protocol: the project row first
 * (`FOR NO KEY UPDATE`), then every page row the apply touches — including the
 * whole subtree under a deletion — in ascending id order.
 *
 * A page Git deleted goes to Trash, as when a person deletes it.
 *
 * A deletion never takes pages with it that must stay: when Git deletes a
 * page's own file but keeps files under it (or a page under it changed since
 * the merge read), the page becomes a folder group in place, so its sub-pages
 * keep their paths and their own ledger rows. Page moves and
 * creations take the same project lock, so the page tree cannot change under
 * the apply, and the apply cannot deadlock with them.
 *
 * Every write to a page the merge read is conditional on the revision it
 * observed: `updatedAt` AND the protected fields themselves, so even two saves
 * inside one millisecond cannot slip through. A miss rolls the whole apply
 * back with a {@link GitApplyConflictError} instead of overwriting the newer
 * edit.
 */

/** The page state the merge read. Writes are conditional on all of it. */
export type ObservedPage = {
  id: string;
  parentId: string | null;
  kind: 'PAGE' | 'GROUP';
  updatedAt: Date;
  title: string;
  content: string;
  description: string | null;
  icon: string | null;
  hidden: boolean;
  config: Prisma.JsonValue;
  translationKey?: string | null;
};

/** One page change computed by reconciliation. */
export type GitContentChange =
  | { type: 'delete'; path: string; pageId: string }
  | { type: 'move'; path: string; from: string; pageId: string; title: string; flags?: Visibility }
  | { type: 'write'; path: string; pageId: string | null; content: string; flags?: Visibility; settingsOnly?: boolean };

export interface GitApplyContext {
  projectId: string;
  contentPath: string;
  branch: { id: string; name: string };
  language: { id: string; code: string };
  snapshot: Parameters<typeof themeContentLocation>[1];
  /** Every page (any kind) of the authoring branch/language, as the merge read it. */
  observed: ReadonlyMap<string, ObservedPage>;
  /** Keeps the text the sync writes over in each page's history. */
  history?: ImportHistory;
  /** Only a pull of the site's own base branch may replace an untouched starter. */
  pullConnectionId?: string;
  /** Repository folder (relative to this scope) to the page of its tracked index file. */
  indexPages?: ReadonlyMap<string, string>;
}

/** The folders and the page name a repository file stands for: an index file is its folder's page. */
const fileAddress = (relative: string): { folders: string[]; name: string } => {
  const folders = relative.split('/').filter(Boolean);
  const fileName = folders.pop() ?? 'index';
  return { folders, name: /^(index|readme)$/i.test(fileName) ? (folders.pop() ?? 'index') : fileName };
};

/** The page a new repository file becomes. */
const projectFile = (
  { meta, body, flags }: ReturnType<typeof readGitFile>,
  relative: string,
  existingIcon?: string | null,
  inherited?: Visibility,
) => ({
  ...visibilityFields({ hidden: flags.hidden || inherited?.hidden, noindex: flags.noindex || inherited?.noindex }),
  title: deriveTitle(meta, body, fileAddress(relative).name),
  content: body,
  description: meta.description?.slice(0, 500) ?? null,
  icon: importedPageIcon(meta.icon?.slice(0, 64), existingIcon) ?? null,
});

export const newPage = (raw: string, relative: string, existingIcon?: string | null, inherited?: Visibility) =>
  projectFile(readGitFile(raw), relative, existingIcon, inherited);

/** Older connections only agreed on the text. Visibility was never compared. */
export const readsAsText = (raw: string, relative: string, page: Pick<ObservedPage, 'title' | 'content' | 'description' | 'icon'>): boolean =>
  serializeGitPage({ ...newPage(raw, relative, page.icon), hidden: false, config: null }) ===
  serializeGitPage({ ...page, hidden: false, config: null });

/** A page address without the `-2` a taken one gets: what a page and the file it came from have in common. */
export const addressKey = (path: string): string => path.replace(/-\d+(?=\/|$)/g, '');

/** What a folder or file is called in an address when its own name has no letter or number, such as an emoji. */
const UNNAMED = { group: 'group', page: 'page' } as const;

/** The address a file's page gets when no other page has it. */
export const importAddress = (relative: string): string => {
  const { folders, name } = fileAddress(relative);
  return [...folders.map((folder) => slugifyUnicode(folder) || UNNAMED.group), slugifyUnicode(name) || UNNAMED.page].join('/');
};

/** Whether `path` is `address` with the number a taken address gets, in any of its parts. */
export const isNumberedAddress = (
  path: string,
  address: string,
  source?: { occupied: ReadonlyMap<string, Pick<ObservedPage, 'kind' | 'title'>>; relative: string },
): boolean => {
  const [parts, wanted] = [path.split('/'), address.split('/')];
  return (
    parts.length === wanted.length &&
    parts.every((part, index) => {
      if (part === wanted[index]) return true;
      const prefix = `${wanted[index]}-`;
      if (!part.startsWith(prefix) || !/^\d+$/.test(part.slice(prefix.length))) return false;
      if (!source) return true;
      if (!source.occupied.has([...parts.slice(0, index), wanted[index]].join('/'))) return false;
      if (index === parts.length - 1) return true;
      // A writer's numbered folder can also have a sibling at the original
      // address. Imported groups keep the title of the unnumbered segment.
      const group = source.occupied.get(parts.slice(0, index + 1).join('/'));
      const segment = fileAddress(source.relative).folders[index];
      return segment !== undefined && group?.kind === 'GROUP' && group.title === humanize(segment);
    })
  );
};

/** Raised when pages changed after the merge read them; re-reconciling decides
 * whether each really conflicts. Nothing was written. */
export class GitApplyConflictError extends Error {
  constructor(readonly paths: string[]) {
    super(`These pages changed while Git sync was running: ${paths.join(', ')}. Nothing was applied.`);
    this.name = 'GitApplyConflictError';
  }
}

/** Raised when a repository file would write a page body over
 * MAX_PAGE_CONTENT_BYTES (measured after decoding and frontmatter removal),
 * creating it or growing the stored body. Nothing was written. */
export class GitContentTooLargeError extends GitSyncError {
  constructor(paths: string[]) {
    super('git:page-limit', paths);
    this.name = 'GitContentTooLargeError';
  }
}

/** Lock-protocol rule 1: never `FOR UPDATE`, which would block every insert
 * with a foreign key to the project. */
const lockProject = (tx: Prisma.TransactionClient, projectId: string) =>
  tx.$queryRaw`SELECT 1 FROM "project" WHERE "id" = ${projectId} FOR NO KEY UPDATE`;

/** Lock-protocol rule 3: page rows after the project row, ascending id. */
const lockPages = async (tx: Prisma.TransactionClient, ids: string[]) => {
  if (ids.length === 0) return;
  const sorted = [...new Set(ids)].sort();
  await tx.$queryRaw`SELECT "id" FROM "page" WHERE "id" IN (${Prisma.join(sorted)}) ORDER BY "id" FOR NO KEY UPDATE`;
};

const revisionFields = { updatedAt: true, hidden: true, title: true, content: true, description: true, icon: true } as const;

const configSidebarTitle = (config: unknown): string | null => {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return null;
  const value = (config as Record<string, unknown>).sidebarTitle;
  return typeof value === 'string' && value.trim() ? value : null;
};
type Revision = Pick<ObservedPage, 'updatedAt' | 'hidden' | 'config' | 'title' | 'content' | 'description' | 'icon'>;
const revisionWhere = (page: Revision) => ({
  updatedAt: page.updatedAt,
  hidden: page.hidden,
  title: page.title,
  content: page.content,
  description: page.description,
  icon: page.icon,
});
const sameRevision = (a: Revision, b: Revision) =>
  a.updatedAt.getTime() === b.updatedAt.getTime() &&
  a.hidden === b.hidden &&
  JSON.stringify(a.config) === JSON.stringify(b.config) &&
  a.title === b.title &&
  a.content === b.content &&
  a.description === b.description &&
  a.icon === b.icon;

/** A pulled file's page fields. Only icons the reader draws are written, or the
 *  icon the page already had (an older value round-trips unchanged). */
const pageData = (raw: string, relative: string, existingIcon?: string | null) => {
  const parsed = readGitFile(raw);
  if (parsed.flags.unreadable) return { content: parsed.body };
  const { title, content, description, icon } = projectFile(parsed, relative, existingIcon);
  return { title, content, description, icon };
};

type TreeRow = { id: string; parentId: string | null; kind: 'PAGE' | 'GROUP'; slug: string; path: string; title: string; position: number };

// Called under the project lock. Only an initial import of new files can
// displace a signup introduction. Never remove it for a skipped file.
const releaseStarterAddresses = async (tx: Prisma.TransactionClient, context: GitApplyContext, tree: TreeRow[], changes: GitContentChange[]) => {
  const { pullConnectionId: connectionId, projectId, observed } = context;
  if (!connectionId || !tree.length || changes.some((change) => change.pageId)) return tree;
  const candidates = tree.filter((row) => {
    const before = observed.get(row.id);
    return (
      row.kind === 'PAGE' &&
      !row.parentId &&
      row.position === 0 &&
      before &&
      before.translationKey === null &&
      isExactStarterPage({ ...before, slug: row.slug, translationKey: before.translationKey })
    );
  });
  if (!candidates.length) return tree;

  const folders = new Set<string>();
  for (const change of changes) {
    if (change.type !== 'write') continue;
    const location = themeContentLocation(change.path, context.snapshot, context.contentPath);
    if (!location?.relative.includes('/')) continue;
    const segment = location.relative.split('/')[0];
    if (!segment || context.indexPages?.has(segment)) continue;
    const slug = slugifyUnicode(segment);
    if (!candidates.some((row) => row.slug === slug) || folders.has(slug)) continue;
    // A previous import may already have allocated a numbered group.
    if (tree.some((row) => row.kind === 'GROUP' && !row.parentId && row.title === humanize(segment))) continue;
    if (oversizedPageContent(readGitFile(change.content).body) === null) folders.add(slug);
  }
  const ids = candidates
    .filter((row) => folders.has(row.slug))
    .map((row) => row.id)
    .sort();
  if (!ids.length || (await tx.gitSyncOperation.findFirst({ where: { connectionId, status: 'SUCCEEDED' }, select: { id: true } }))) return tree;

  // FOR UPDATE blocks new attachments. Re-read after any pending autosave.
  await tx.$queryRaw`SELECT id FROM "page" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
  const tracked = await tx.gitFileState.findMany({ where: { connectionId, pageId: { in: ids } }, select: { pageId: true } });
  const starters = await tx.page.findMany({
    where: { projectId, id: { in: ids }, children: { none: {} }, gitImportSource: null, NOT: HAS_ATTACHMENTS },
  });
  const referenced = await referencedStarters(tx, projectId, ids);
  const remove = starters
    .filter((row) => {
      const before = observed.get(row.id);
      return (
        before && sameRevision(before, row) && isExactStarterPage(row) && !referenced.has(row.id) && !tracked.some((file) => file.pageId === row.id)
      );
    })
    .map((row) => row.id);
  if (!remove.length) return tree;
  await tx.page.deleteMany({ where: { projectId, id: { in: remove } } });
  return tree.filter((row) => !remove.includes(row.id));
};

// A folder's first file claims its position in the sidebar. If it has an
// index, place that page first, even when a child sorts before the index.
const parentsFirst = (changes: GitContentChange[], context: GitApplyContext) => {
  const indexes = new Map<string, GitContentChange>();
  for (const change of changes) {
    if (change.type !== 'write' || change.pageId || !/\/index\.mdx?$/i.test(change.path)) continue;
    if (!themeContentLocation(change.path, context.snapshot, context.contentPath)?.relative.includes('/')) continue;
    const folder = change.path.slice(0, change.path.lastIndexOf('/'));
    if (!indexes.has(folder)) indexes.set(folder, change);
  }
  if (!indexes.size) return changes;
  const ordered = new Set<GitContentChange>();
  for (const change of changes) {
    if (change.type === 'write' && !change.pageId) {
      for (let slash = change.path.indexOf('/'); slash >= 0; slash = change.path.indexOf('/', slash + 1)) {
        const index = indexes.get(change.path.slice(0, slash));
        if (index) ordered.add(index);
      }
    }
    ordered.add(change);
  }
  return [...ordered];
};

/**
 * Creates pages for repository files Nibleaf has no page for yet. The sibling
 * index is read once under the project lock (nothing else can create pages
 * while it is held), so each new page is a single insert. A new file always
 * gets a NEW page with a sibling-unique slug: it never adopts an existing page
 * by slug, so two files whose names normalize alike cannot overwrite each other.
 */
class PageCreator {
  readonly placeholders = new Set<string>();
  private readonly bySlug = new Map<string, Set<string>>();
  private readonly maxPosition = new Map<string, number>();
  private readonly groups: TreeRow[];
  private readonly indexes = new Map<string, { id: string; path: string }>();
  private readonly newPages = new Map<string, { id: string; path: string; moved: boolean }>();
  private readonly scope: { projectId: string; branchId: string; languageId: string };

  constructor(
    private readonly tx: Prisma.TransactionClient,
    private readonly context: GitApplyContext,
    rows: TreeRow[],
  ) {
    this.scope = { projectId: context.projectId, branchId: context.branch.id, languageId: context.language.id };
    this.groups = rows.filter((row) => row.kind === 'GROUP');
    for (const row of rows) this.remember(row.parentId, row.slug, row.position);
    if (context.indexPages?.size) {
      const byId = new Map(rows.map((row) => [row.id, row]));
      for (const [folder, id] of context.indexPages) {
        const row = byId.get(id);
        // An older sync may already have split the children into a numbered group.
        if (row?.kind === 'PAGE' && !this.findGroup(row.parentId, folder.split('/').at(-1) ?? '').existing) this.indexes.set(folder, row);
      }
    }
  }

  private key(parentId: string | null) {
    return parentId ?? '';
  }

  private remember(parentId: string | null, slug: string, position: number) {
    const key = this.key(parentId);
    const slugs = this.bySlug.get(key) ?? new Set<string>();
    slugs.add(slug);
    this.bySlug.set(key, slugs);
    this.maxPosition.set(key, Math.max(this.maxPosition.get(key) ?? -1, position));
  }

  /** A page this apply turned into a folder: new files under it join it
   * instead of creating a look-alike `-2` folder. */
  adoptGroup(row: TreeRow) {
    this.groups.push({ ...row, kind: 'GROUP' });
  }

  /** Pages this apply deleted free their slugs and stop being folders. */
  forget(rows: TreeRow[]) {
    const gone = new Set(rows.map((row) => row.id));
    for (const row of rows) this.bySlug.get(this.key(row.parentId))?.delete(row.slug);
    for (let index = this.groups.length - 1; index >= 0; index -= 1) {
      if (gone.has((this.groups[index] as TreeRow).id)) this.groups.splice(index, 1);
    }
  }

  private uniqueSlug(parentId: string | null, desired: string, fallback: string) {
    const base = slugifyUnicode(desired) || fallback;
    const taken = this.bySlug.get(this.key(parentId));
    for (let suffix = 1; ; suffix += 1) {
      const slug = suffix === 1 ? base : `${base}-${suffix}`;
      if (!taken?.has(slug)) return slug;
    }
  }

  private async insert(parent: { id: string | null; path: string | null }, kind: 'PAGE' | 'GROUP', title: string, slug: string, extra = {}) {
    const position = (this.maxPosition.get(this.key(parent.id)) ?? -1) + 1;
    const row = await this.tx.page.create({
      data: { ...this.scope, parentId: parent.id, kind, title, slug, path: joinPath(parent.path, slug), position, content: '', ...extra },
      select: { id: true, parentId: true, kind: true, slug: true, path: true, title: true, position: true },
    });
    this.remember(row.parentId, row.slug, row.position);
    return row;
  }

  /** Use the same lookup for planning a destination and for creating it. */
  private findGroup(parentId: string | null, segment: string) {
    const title = humanize(segment);
    const slug = slugifyUnicode(segment) || UNNAMED.group;
    const siblings = this.groups.filter((row) => row.parentId === parentId);
    const existing = siblings.find((row) => row.slug === slug) ?? siblings.find((row) => row.title === title);
    return { existing, slug, title };
  }

  private async group(parent: { id: string | null; path: string | null }, segment: string) {
    const { existing, slug, title } = this.findGroup(parent.id, segment);
    if (existing) return existing;
    const created = await this.insert(parent, 'GROUP', title, this.uniqueSlug(parent.id, slug, UNNAMED.group));
    this.groups.push(created);
    return created;
  }

  private location(path: string) {
    const { branch, language } = this.context;
    // Repository layout v2: the default language/version lives at the content
    // root, other languages under `<lang>/`, other versions under `versions/<slug>/`.
    const location = themeContentLocation(path, this.context.snapshot, this.context.contentPath);
    if (!location || location.versionId !== branch.id || location.languageCode !== language.code) {
      throw new GitSyncError('git:folder', [path, branch.name, language.code]);
    }
    return location;
  }

  private async destination(path: string, moving = false) {
    const location = this.location(path);
    const { folders, name } = fileAddress(location.relative);
    let parent: { id: string | null; path: string | null } = { id: null, path: null };
    let folder = '';
    for (const segment of folders) {
      folder = joinPath(folder, segment);
      // When a section moves together, the page just placed at its root is the parent.
      const root = this.newPages.get(joinPath(parent.path, slugifyUnicode(segment) || UNNAMED.group));
      parent = this.indexes.get(folder) ?? (root && (moving || root.moved) ? root : await this.group(parent, segment));
    }
    return { parent, slug: this.uniqueSlug(parent.id, name, UNNAMED.page), location };
  }

  async create(path: string, raw: string, flags?: Visibility): Promise<string> {
    const { parent, slug, location } = await this.destination(path);
    const { title, ...fields } = newPage(raw, location.relative, undefined, flags);
    const created = await this.insert(parent, 'PAGE', title, slug, fields);
    if (/\/index$/i.test(location.relative) && !this.findGroup(parent.id, fileAddress(location.relative).name).existing) {
      const folder = location.relative.slice(0, -'/index'.length);
      if (!this.indexes.has(folder)) this.indexes.set(folder, created);
    }
    this.newPages.set(created.path, { id: created.id, path: created.path, moved: false });
    return created.id;
  }

  async detach(row: TreeRow, page: ObservedPage) {
    // A file move does not move the files below it. Leave their folder at the old address.
    this.forget([row]);
    const { projectId, branchId, languageId } = this.scope;
    if (row.parentId) {
      await this.tx
        .$executeRaw`UPDATE "page" SET "parentId" = NULL WHERE id = ${row.id} AND "projectId" = ${projectId} AND "branchId" = ${branchId} AND "languageId" = ${languageId}`;
    }
    const child = await this.tx.page.findFirst({ where: { ...this.scope, parentId: row.id }, select: { id: true } });
    if (child) {
      const sidebarTitle = configSidebarTitle(page.config);
      const group = await this.insert(
        { id: row.parentId, path: row.parentId ? row.path.slice(0, -row.slug.length - 1) : null },
        'GROUP',
        row.title,
        row.slug,
        {
          hidden: page.hidden,
          position: row.position,
          ...(sidebarTitle && { config: { sidebarTitle } }),
        },
      );
      this.adoptGroup(group);
      this.placeholders.add(group.id);
      // The children keep their slugs, positions and folders under the replacement parent.
      this.bySlug.set(group.id, this.bySlug.get(row.id) ?? new Set());
      this.bySlug.delete(row.id);
      this.maxPosition.set(group.id, this.maxPosition.get(row.id) ?? -1);
      this.maxPosition.delete(row.id);
      for (const folder of this.groups) if (folder.parentId === row.id) folder.parentId = group.id;
      // These rows are locked. Keep their revisions intact for edits in this same apply.
      await this.tx
        .$executeRaw`UPDATE "page" SET "parentId" = ${group.id} WHERE "parentId" = ${row.id} AND "projectId" = ${projectId} AND "branchId" = ${branchId} AND "languageId" = ${languageId}`;
    }
  }

  async releaseEmptyFolders(changes: readonly GitContentChange[] = []) {
    // A folder with an incoming child still owns its visibility, label and position.
    const needed = new Set<string>();
    for (const change of changes) {
      if (change.type === 'delete' || (change.type === 'write' && change.pageId && this.context.observed.has(change.pageId))) continue;
      let parentId: string | null = null;
      for (const segment of fileAddress(this.location(change.path).relative).folders) {
        const { existing } = this.findGroup(parentId, segment);
        if (!existing) break;
        needed.add(existing.id);
        parentId = existing.id;
      }
    }
    // Detach created these deepest first, so an emptied parent can go next.
    for (const id of this.placeholders) {
      if (needed.has(id)) continue;
      this.placeholders.delete(id);
      const folder = this.groups.find((group) => group.id === id);
      if (!folder) continue;
      const removed = await this.tx.page.deleteMany({ where: { ...this.scope, id, kind: 'GROUP', children: { none: {} } } });
      if (removed.count) this.forget([folder]);
    }
  }

  async move(page: ObservedPage, change: Extract<GitContentChange, { type: 'move' }>, history: ImportHistory) {
    const { path, title, flags } = change;
    const { parent, slug } = await this.destination(path, true);
    const position = (this.maxPosition.get(this.key(parent.id)) ?? -1) + 1;
    const where = { ...this.scope, id: page.id };
    if (title !== page.title) await saveOverwrittenPage(this.tx, history, await this.tx.page.findUniqueOrThrow({ where }), { title });
    await this.tx.page.update({
      where,
      data: {
        title,
        parentId: parent.id,
        slug,
        path: joinPath(parent.path, slug),
        position,
        ...visibilityFields({ ...flags, hidden: page.hidden || flags?.hidden }, page.config),
      },
    });
    this.remember(parent.id, slug, position);
    const address = joinPath(parent.path, slug);
    this.newPages.set(address, { id: page.id, path: address, moved: true });
    const source = { ...this.scope, pageId: page.id, path: change.from };
    const occupied = await this.tx.pageGitImportSource.findFirst({ where: { ...this.scope, path }, select: { pageId: true } });
    if (occupied && occupied.pageId !== page.id) await this.tx.pageGitImportSource.deleteMany({ where: source });
    else await this.tx.pageGitImportSource.updateMany({ where: source, data: { path } });
  }
}

/**
 * Apply every change, or throw. Returns the page id each changed path now maps
 * to (null when it no longer maps to a page). Conflicts are collected across
 * all changes and raised together, so one retry surfaces every affected page.
 * A new file over the page size limit gets no page and is not in the result:
 * one file must not keep the rest of a repository out.
 */
export const applyGitContentChanges = async (
  tx: Prisma.TransactionClient,
  context: GitApplyContext,
  changes: GitContentChange[],
): Promise<Map<string, string | null>> => {
  const pageIds = new Map<string, string | null>();
  if (changes.length === 0) return pageIds;
  const { projectId, observed, history = createImportHistory() } = context;

  // Rules 2 and 6: any applied change takes the project lock first.
  await lockProject(tx, projectId);
  const moves = changes.filter((change) => change.type === 'move');
  const deletions = changes.flatMap((change) => (change.type === 'delete' ? [change.pageId] : []));
  if (deletions.length || moves.length) await lockProjectTree(tx, projectId);
  const readTree = () =>
    tx.page.findMany({
      where: { projectId, branchId: context.branch.id, languageId: context.language.id },
      select: { id: true, parentId: true, kind: true, slug: true, path: true, title: true, position: true },
    });
  let tree = await releaseStarterAddresses(tx, context, await readTree(), changes);
  const creator = new PageCreator(tx, context, tree);
  if (moves.length) {
    // Detach from the leaves up before calculating Trash subtrees. A moving child
    // neither travels to Trash with its parent nor keeps an empty folder alive.
    const rows = new Map(tree.map((row) => [row.id, row]));
    const depth = (id: string) => rows.get(id)?.path.length ?? 0;
    moves.sort((a, b) => depth(b.pageId) - depth(a.pageId));
    for (const move of moves) {
      const row = rows.get(move.pageId);
      const page = observed.get(move.pageId);
      if (!page || row?.kind !== 'PAGE') throw new GitApplyConflictError([move.from]);
      await creator.detach(row, page);
    }
    if (deletions.length) tree = await readTree();
  }
  const children = new Map<string, string[]>();
  for (const row of tree) {
    if (!row.parentId) continue;
    children.set(row.parentId, [...(children.get(row.parentId) ?? []), row.id]);
  }
  const descendantsOf = (id: string): string[] => {
    const found: string[] = [];
    const stack = [...(children.get(id) ?? [])];
    while (stack.length > 0) {
      const next = stack.pop() as string;
      found.push(next);
      stack.push(...(children.get(next) ?? []));
    }
    return found;
  };

  const subtrees = new Map(deletions.map((id) => [id, descendantsOf(id)]));
  const touched = [...changes.flatMap((change) => (change.pageId ? [change.pageId] : [])), ...[...subtrees.values()].flat()];
  // Rule 3: page rows after the project row, in id order. Once held, a write
  // that started earlier has committed and the reads below see it.
  if (!deletions.length && !moves.length) await lockPages(tx, touched);
  const current = new Map(
    (
      await tx.page.findMany({
        where: { id: { in: [...new Set(touched)] }, projectId },
        select: { id: true, kind: true, config: true, branchId: true, languageId: true, ...revisionFields },
      })
    ).map((row) => [row.id, row]),
  );
  const deleting = new Set(deletions);
  const treeById = new Map(tree.map((row) => [row.id, row]));
  const conflicts: string[] = [];
  const tooLarge: Array<{ path: string; isNew: boolean }> = [];
  /** A descendant that must outlive the deletion of `id`'s page. */
  const mustStay = (id: string) => {
    const now = current.get(id);
    if (!now || creator.placeholders.has(id)) return false;
    const before = observed.get(id);
    // Git still has this page's file, or someone changed it after the merge
    // read (its own revision-checked deletion, if any, then reports that).
    return (now.kind === 'PAGE' && !deleting.has(id)) || !(before && sameRevision(before, now));
  };

  // A new comment or grant takes KEY SHARE on its page. Block that before Trash reads attachments.
  const victims = new Set<string>();
  for (const [id, subtree] of subtrees) {
    if (!observed.has(id) || subtree.some(mustStay)) continue;
    victims.add(id);
    for (const child of subtree) victims.add(child);
  }
  if (victims.size) {
    await tx.$queryRaw`SELECT id FROM "page" WHERE "projectId" = ${projectId} AND id IN (${Prisma.join([...victims].sort())}) ORDER BY id FOR UPDATE`;
  }

  // Deletions and folder conversions first, so files created below see the
  // tree as it will be (a converted page is their folder, a deleted slug is free).
  const ordered = [
    ...changes.filter((change) => change.type === 'delete'),
    ...parentsFirst(
      changes.filter((change) => change.type !== 'delete'),
      context,
    ),
  ];
  const overwrites: GitOverwrite[] = [];
  for (const [index, change] of ordered.entries()) {
    // Bound retained page text, and settle earlier writes before a rename can snapshot the same page.
    if (overwrites.length >= 32 || (overwrites.length && change.type === 'move')) {
      await saveGitHistory(tx, history, overwrites);
      overwrites.length = 0;
    }
    if (deletions.length && index === deletions.length && creator.placeholders.size) await creator.releaseEmptyFolders(changes);
    const before = change.pageId ? observed.get(change.pageId) : undefined;
    const now = change.pageId ? current.get(change.pageId) : undefined;
    if (change.type === 'move') {
      if (!before || !now || !sameRevision(before, now)) {
        conflicts.push(change.from);
        continue;
      }
      await creator.move(before, change, history);
      pageIds.set(change.from, null);
      pageIds.set(change.path, change.pageId);
      continue;
    }
    if (before && now && !sameRevision(before, now)) {
      conflicts.push(change.path);
      continue;
    }
    if (change.type === 'delete') {
      pageIds.set(change.path, null);
      const seen = observed.get(change.pageId);
      // Never delete a page the merge did not read: it is not part of this
      // sync's content, so only the link to it is dropped.
      if (!seen) continue;
      if (!current.has(change.pageId)) continue; // Already gone (or removed with its parent above).
      const subtree = subtrees.get(change.pageId) ?? [];
      const where = { id: change.pageId, projectId, kind: 'PAGE' as const, ...revisionWhere(seen) };
      if (subtree.some(mustStay)) {
        // Keep the sub-pages where they are: the page's own content goes, and it
        // stays as their folder. No sub-page moves, so no repository path changes.
        // Page-only settings go (SEO, layout, table of contents); a custom
        // sidebar label still names the folder. Visibility is kept, so the
        // sub-pages' visibility does not change.
        const sidebarTitle = configSidebarTitle(current.get(change.pageId)?.config);
        const cleared = await tx.page.findFirst({ where: { id: change.pageId, projectId } });
        const config = sidebarTitle ? { sidebarTitle } : null;
        if (cleared) await saveOverwrittenPage(tx, history, cleared, { content: '', description: null, icon: null, config });
        const kept = await tx.page.updateMany({
          where,
          data: { kind: 'GROUP', content: '', description: null, icon: null, config: config ?? Prisma.DbNull },
        });
        if (kept.count === 0) {
          conflicts.push(change.path);
          continue;
        }
        // A folder is no imported file's page any more.
        await tx.pageGitImportSource.deleteMany({ where: { pageId: change.pageId } });
        const row = treeById.get(change.pageId);
        if (row) creator.adoptGroup(row);
        continue;
      }
      // Rows are locked, so a difference means the page changed after the merge read it.
      const now = current.get(change.pageId);
      if (now?.kind !== 'PAGE' || !sameRevision(seen, now)) conflicts.push(change.path);
      else {
        await deletePage(projectId, change.pageId, history.userId, { within: tx });
        for (const id of [change.pageId, ...subtree]) current.delete(id);
        creator.forget([change.pageId, ...subtree].flatMap((id) => treeById.get(id) ?? []));
      }
      continue;
    }
    const seen = change.pageId ? observed.get(change.pageId) : undefined;
    // The decoded page body is held to the shared page rule: a blob within the
    // source-size limit can still decode larger (invalid UTF-8 becomes U+FFFD).
    // Updates compare with the stored body read under the page lock.
    const body = change.settingsOnly && seen ? seen.content : readGitFile(change.content).body;
    const stored = change.pageId && seen ? current.get(change.pageId) : undefined;
    if (oversizedPageContent(body, stored?.content) !== null) {
      tooLarge.push({ path: change.path, isNew: !seen });
      continue;
    }
    if (change.pageId && seen) {
      const data = {
        ...(!change.settingsOnly &&
          pageData(change.content, themeContentLocation(change.path, context.snapshot, context.contentPath)?.relative ?? change.path, seen.icon)),
        ...visibilityFields({ ...(change.flags ?? readGitFile(change.content).flags), ...(seen.hidden && { hidden: true }) }, seen.config),
      };
      const overwritten = await tx.page.findFirst({ where: { id: change.pageId, projectId } });
      if (overwritten) {
        if (ordered.length === 1) await saveOverwrittenPage(tx, history, overwritten, data);
        else overwrites.push({ page: overwritten, next: data, createdAt: new Date() });
      }
      const updated = await tx.page.updateMany({ where: { id: change.pageId, projectId, ...revisionWhere(seen) }, data });
      // A miss means the page was saved or deleted after the merge read it.
      if (updated.count === 0) conflicts.push(change.path);
      pageIds.set(change.path, change.pageId);
      continue;
    }
    const unseen = change.pageId ? current.get(change.pageId) : undefined;
    if (unseen && unseen.branchId === context.branch.id && unseen.languageId === context.language.id) {
      // A page of this branch and language the merge never read: it was
      // created after that read (a writer's new page whose path Git also
      // added). Never write it blind; re-reconciling reads its content.
      conflicts.push(change.path);
      continue;
    }
    // A stale link to a page outside this sync's branch and language is left
    // untouched; the file gets its own page here instead.
    pageIds.set(change.path, await creator.create(change.path, change.content, change.flags));
  }
  await saveGitHistory(tx, history, overwrites);
  if (conflicts.length > 0) throw new GitApplyConflictError(conflicts);
  if (tooLarge.some((file) => !file.isNew)) throw new GitContentTooLargeError(tooLarge.map((file) => file.path));
  // A skipped file may have been the only incoming child of a folder we kept.
  if (tooLarge.length && deletions.length && creator.placeholders.size) await creator.releaseEmptyFolders();
  return pageIds;
};
