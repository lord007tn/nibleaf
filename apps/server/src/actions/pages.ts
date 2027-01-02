import { createHash } from 'node:crypto';
import { Prisma, prisma } from '@nibleaf/database';
import { DEFAULT_LOCALE, INTERFACE_LOCALES, resolveLocale } from '@nibleaf/i18n/locales';
import { editor_duplicatetitle } from '@nibleaf/i18n/messages/editor_duplicatetitle';
import { editor_newgroup } from '@nibleaf/i18n/messages/editor_newgroup';
import { editor_pagetoolarge } from '@nibleaf/i18n/messages/editor_pagetoolarge';
import { editor_untitled } from '@nibleaf/i18n/messages/editor_untitled';
import { folderLinkFlags, folderLinkSource, folderLinkSources } from '@nibleaf/shared/git-folder-links';
import { pageDescriptionText } from '@nibleaf/shared/markdown-text';
import { isSupportedPageIcon } from '@nibleaf/shared/page-icons';
import { MAX_PAGE_CONTENT_BYTES, oversizedPageContent } from '@nibleaf/shared/page-limits';
import { type PageStructureRow, pageStructureRevisionSource, resolvePageMove } from '@nibleaf/shared/page-moves';
import { interpolateVariablesWithin, variablesFromConfig } from '@nibleaf/shared/site';
import { joinPath, slugifyUnicode } from '@nibleaf/shared/utils';
import type { BulkReorderPagesBody, CreatePageBody, ReorderPagesBody, UpdatePageBody } from '@nibleaf/validators';
import { AppError, badRequest, conflict, notFound } from '@/errors';
import {
  assertAddressLinkRevisions,
  type PagePathChange,
  prepareAddressLinks,
  prepareReorderAddressLinks,
  preservePageAddresses,
} from '@/lib/page-address-changes';
import { snapshotPage } from '@/lib/page-history';
import { nextSiblingSlug } from '@/lib/sibling-slug';
import { assertBranchInProject, getDefaultBranch } from './branches';
import { versionImporting } from './import-draft';
import { assertLanguageInProject, getDefaultLanguage } from './languages';
import { logFirstContentEdit } from './platform-events';

/** Only editor responses need Git link context. A single-page read needs to
 * know whether another page in the same version and language is an index. */
export async function editorFolderLinks(projectId: string, branchId: string, languageId?: string): Promise<ReturnType<typeof folderLinkFlags>> {
  const indexPaths = ['/index.md', '/index.mdx'].map((endsWith) => ({ path: { endsWith, mode: 'insensitive' as const } }));
  const { files, ...connection } = folderLinkSources.gitConnection.select;
  const project = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: {
      gitSettings: folderLinkSources.gitSettings,
      gitConnection: { select: { ...connection, id: true, files: { ...files, where: { ...files.where, OR: indexPaths } } } },
      languages: { select: { id: true, code: true, isDefault: true } },
      branches: {
        where: { importStagingAt: null },
        orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
        select: { id: true, name: true, isDefault: true },
      },
    },
  });
  // Reading a single editor page must not load the entire page tree.
  const sync = project.gitConnection;
  const indexes = sync?.files.flatMap((file) => (file.pageId ? [file.pageId] : [])) ?? [];
  const candidates = await prisma.page.findMany({
    where: {
      projectId,
      branchId,
      languageId,
      kind: 'PAGE',
      OR: [{ id: { in: indexes } }, { gitImportSource: { OR: indexPaths } }],
    },
    select: { id: true, branchId: true, languageId: true, kind: true, path: true, ...folderLinkSource },
  });
  // A flat file can supersede a one-way import or make an index binding ambiguous.
  if (sync && candidates.length) {
    const others = await prisma.gitFileState.findMany({
      where: { ...files.where, connectionId: sync.id, pageId: { in: candidates.map((page) => page.id) }, NOT: { OR: indexPaths } },
      select: files.select,
    });
    sync.files.push(...others);
  }
  return folderLinkFlags(project, candidates);
}

/** Flat list of a project's pages on one branch (the default branch when none is
 *  given), ordered for tree assembly on the client. Scoped to a single language
 *  when `languageId` is given. */
export const listPages = async (projectId: string, languageId?: string, branchId?: string) => {
  const resolvedBranchId = branchId ? (await assertBranchInProject(projectId, branchId)).id : (await getDefaultBranch(projectId)).id;
  if (languageId) {
    await assertLanguageInProject(projectId, languageId);
  }
  return prisma.page.findMany({
    where: { projectId, branchId: resolvedBranchId, ...(languageId ? { languageId } : {}) },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      parentId: true,
      branchId: true,
      languageId: true,
      kind: true,
      title: true,
      slug: true,
      path: true,
      icon: true,
      description: true,
      config: true,
      translationKey: true,
      position: true,
      hidden: true,
      updatedAt: true,
    },
  });
};

/** One page people can work on; a page of a version an import is still filling is refused. */
export const getPage = async (projectId: string, id: string) => {
  const found = await prisma.page.findFirst({ where: { id, projectId }, include: { branch: { select: { importStagingAt: true } } } });
  if (!found) {
    throw notFound('page', { id });
  }
  const { branch, ...page } = found;
  if (branch?.importStagingAt) throw versionImporting();
  return page;
};

/** The same refusals without reading the page. */
export const assertPageOpen = async (projectId: string, id: string) => {
  const page = await prisma.page.findFirst({ where: { id, projectId }, select: { branch: { select: { importStagingAt: true } } } });
  if (!page) throw notFound('page', { id });
  if (page.branch?.importStagingAt) throw versionImporting();
};

/** How much of the body the generated description is built from, before and
 *  after variables. `pageDescriptionText` reads at most the first 4 KB after the
 *  frontmatter, so 8 KB always covers it. */
export const SEARCH_DESCRIPTION_SOURCE_LIMIT = 8192;
const SEARCH_DESCRIPTION_CACHE_LIMIT = 500;
/** Keyed by page, page revision and project revision, so a hit never reads the body. */
const searchDescriptionCache = new Map<string, string>();

/** The body after a leading `---` / `+++` frontmatter block (dropped from
 *  descriptions anyway), so the bounded window starts at the prose. One
 *  forward pass; an unclosed block is kept, as `markdown-text` keeps it. */
const withoutFrontmatter = (content: string): string => {
  const fence = content.startsWith('---') ? '---' : content.startsWith('+++') ? '+++' : null;
  const firstBreak = content.indexOf('\n');
  if (!fence || firstBreak === -1 || content.slice(0, firstBreak).trim() !== fence) return content;
  for (let start = firstBreak + 1; start < content.length; ) {
    const end = content.indexOf('\n', start);
    const line = content.slice(start, end === -1 ? content.length : end);
    if (line.trim() === fence) return end === -1 ? '' : content.slice(end + 1);
    if (end === -1) break;
    start = end + 1;
  }
  return content;
};

/** The description the published site generates from the page's saved content
 *  when the author writes none (no SEO description, no summary), with the
 *  project's `{{ variables }}` resolved as a publish resolves them.
 *
 *  Author content reaches this, so its cost is bounded: only the first
 *  `SEARCH_DESCRIPTION_SOURCE_LIMIT` characters of the body are expanded, the
 *  expansion stops at that length too, and the result is cached per revision.
 *  `revision` is the page revision the text was generated from. */
export const getPageSearchDescription = async (projectId: string, id: string) => {
  const [revisionRow, project] = await Promise.all([
    prisma.page.findFirst({ where: { id, projectId }, select: { updatedAt: true, branch: { select: { importStagingAt: true } } } }),
    prisma.project.findUnique({ where: { id: projectId }, select: { config: true, updatedAt: true } }),
  ]);
  if (!revisionRow) {
    throw notFound('page', { id });
  }
  if (revisionRow.branch?.importStagingAt) throw versionImporting();
  const projectRevision = project?.updatedAt.toISOString() ?? '';
  const cacheKey = (revision: string) => `${projectId}:${id}:${revision}:${projectRevision}`;
  const known = searchDescriptionCache.get(cacheKey(revisionRow.updatedAt.toISOString()));
  if (known !== undefined) {
    return { description: known, revision: revisionRow.updatedAt.toISOString() };
  }
  // The body and its revision come from one read, so the text always matches the revision it's cached under.
  const page = await prisma.page.findFirst({ where: { id, projectId }, select: { content: true, updatedAt: true } });
  if (!page) {
    throw notFound('page', { id });
  }
  const revision = page.updatedAt.toISOString();
  const source = withoutFrontmatter(page.content).slice(0, SEARCH_DESCRIPTION_SOURCE_LIMIT);
  const content = interpolateVariablesWithin(source, variablesFromConfig(project?.config), SEARCH_DESCRIPTION_SOURCE_LIMIT);
  // In full: the editor shows the search-length cut itself, and "Write your own" starts from the whole text.
  const description = pageDescriptionText({ content, description: null });
  searchDescriptionCache.set(cacheKey(revision), description);
  if (searchDescriptionCache.size > SEARCH_DESCRIPTION_CACHE_LIMIT) {
    searchDescriptionCache.delete(searchDescriptionCache.keys().next().value as string);
  }
  return { description, revision };
};

/** A unique slug among a parent's children within one language, deriving from the
 *  title when absent. Scoped to (projectId, languageId, parentId) so two languages
 *  can each have e.g. `/introduction`. */
export const uniqueSiblingSlug = async (
  db: Prisma.TransactionClient,
  projectId: string,
  languageId: string,
  branchId: string,
  parentId: string | null,
  desired: string,
  excludeId?: string,
): Promise<string> =>
  nextSiblingSlug(desired, async (slug) =>
    Boolean(
      await db.page.findFirst({
        where: { projectId, languageId, branchId, parentId, slug, ...(excludeId ? { id: { not: excludeId } } : {}) },
        select: { id: true },
      }),
    ),
  );

const PLACEHOLDER_SLUG_RE = /^(?:untitled|new-group)(?:-\d+)?$/;
/** New pages have an empty title. Also recognize existing localized placeholder
 *  titles when their first real title supplies the address. */
const PLACEHOLDER_TITLES = new Set<string>([
  '',
  ...INTERFACE_LOCALES.flatMap(({ code }) => [editor_untitled(undefined, { locale: code }), editor_newgroup(undefined, { locale: code })]),
]);

type PageTreeNode = { id: string; parentId: string | null; branchId: string; languageId: string };

/** Resolve a parent's path, language, and branch. A child inherits both its
 *  parent's language and branch. */
const parentInfo = async (
  db: Prisma.TransactionClient,
  projectId: string,
  parentId: string | null,
): Promise<{ path: string | null; languageId: string | null; branchId: string | null; importing: boolean }> => {
  if (!parentId) {
    return { path: null, languageId: null, branchId: null, importing: false };
  }
  const parent = await db.page.findFirst({
    where: { id: parentId, projectId },
    select: { path: true, languageId: true, branchId: true, branch: { select: { importStagingAt: true } } },
  });
  if (!parent) {
    throw notFound('page', { id: parentId });
  }
  return { path: parent.path, languageId: parent.languageId, branchId: parent.branchId, importing: Boolean(parent.branch?.importStagingAt) };
};

const assertNoParentCycle = (pages: Map<string, PageTreeNode>, id: string, parentId: string | null): void => {
  let current = parentId;
  const seen = new Set<string>();
  while (current) {
    if (current === id) {
      throw badRequest('A page cannot be moved under itself or one of its descendants.', { id, parentId });
    }
    if (seen.has(current)) {
      throw badRequest('The page tree contains a parent cycle.', { id, parentId: current });
    }
    seen.add(current);
    current = pages.get(current)?.parentId ?? null;
  }
};

const pagePathChanges = <T extends { id: string; parentId: string | null; slug: string; path: string; branchId: string; languageId: string }>(
  pages: T[],
) => {
  const byId = new Map(pages.map((p) => [p.id, p]));
  const pathOf = (id: string, seen = new Set<string>()): string => {
    if (seen.has(id)) {
      return '';
    }
    seen.add(id);
    const node = byId.get(id);
    if (!node) {
      return '';
    }
    return node.parentId ? joinPath(pathOf(node.parentId, seen), node.slug) : node.slug;
  };
  return pages.map((p) => ({ ...p, path: pathOf(p.id), old: p.path })).filter((u) => u.path !== u.old);
};

/** Recompute materialized paths in the same transaction as the tree change. */
export const recomputeProjectPaths = async (projectId: string, tx: Prisma.TransactionClient): Promise<PagePathChange[]> => {
  const pages = await tx.page.findMany({
    where: { projectId },
    select: { id: true, parentId: true, slug: true, path: true, updatedAt: true, branchId: true, languageId: true },
  });
  const updates = pagePathChanges(pages);
  for (const u of updates)
    await tx.page.update({ where: { id: u.id }, data: { path: u.path, updatedAt: new Date(Math.max(Date.now(), u.updatedAt.getTime() + 1)) } });
  return updates;
};

/**
 * Refuse page content over MAX_PAGE_CONTENT_BYTES (413 `page:too_large`). An
 * update passes the stored body: content already over the cap may be saved
 * again as long as it does not grow, so a page stored before the cap existed
 * can always be shrunk. Editor, API and MCP writes all reach it through
 * createPage and updatePage.
 */
export const assertPageContentFits = (content: string | undefined, stored?: string) => {
  if (content === undefined) return;
  const bytes = oversizedPageContent(content, stored);
  if (bytes === null) return;
  throw new AppError({
    code: 'page:too_large',
    message: editor_pagetoolarge(undefined, { locale: 'en' }),
    details: { bytes, limit: MAX_PAGE_CONTENT_BYTES },
  });
};

/** A move or slug change rewrites the paths of the page and its subtree. */
export const STRUCTURAL_UPDATE_TIMEOUT_MS = 30_000;

/** A page may start untitled (the editor shows a placeholder and the tree a
 *  warning), but a group is only a navigation heading: it needs its name. */
/** Page and category icons must be ones the reader draws (the shared list), so
 *  REST, MCP and the dashboard agree. An update may keep the value already
 *  stored, so a page saved before this check is never blocked by its own icon. */
const assertSupportedIcons = (
  next: { icon?: string | null; categoryIcon?: string | null },
  stored: { icon?: string | null; categoryIcon?: string | null } = {},
) => {
  for (const field of ['icon', 'categoryIcon'] as const) {
    const value = next[field];
    if (!value?.trim() || value === stored[field] || isSupportedPageIcon(value)) continue;
    throw badRequest(`"${value}" is not a supported icon name.`, { field, value });
  }
};

const assertGroupTitled = (kind: string, title: string) => {
  if (kind === 'GROUP' && !title.trim()) throw badRequest('A group needs a title.', { field: 'title' });
};

export const createPage = async (
  projectId: string,
  body: CreatePageBody,
  userId?: string,
  /** Set by an import adding pages to the version it is filling. */
  { importing = false, hidden }: { importing?: boolean; hidden?: boolean } = {},
) => {
  assertPageContentFits(body.content);
  assertGroupTitled(body.kind ?? 'PAGE', body.title);
  assertSupportedIcons({ icon: body.icon, categoryIcon: body.config?.categoryIcon });
  const page = await prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "project" WHERE id = ${projectId} FOR NO KEY UPDATE`;
      const parentId = body.parentId ?? null;
      const parent = await parentInfo(tx, projectId, parentId);
      if (parent.importing && !importing) throw versionImporting();
      // A child inherits its parent's branch + language; otherwise use the requested
      // ones or the project's required defaults.
      const branchId =
        parent.branchId ??
        (body.branchId ? (await assertBranchInProject(projectId, body.branchId, tx, { importing })).id : (await getDefaultBranch(projectId, tx)).id);
      const languageId =
        parent.languageId ??
        (body.languageId ? (await assertLanguageInProject(projectId, body.languageId, tx)).id : (await getDefaultLanguage(projectId, tx)).id);
      const slug = await uniqueSiblingSlug(tx, projectId, languageId, branchId, parentId, body.slug || body.title.trim() || 'untitled');
      const maxPosition = await tx.page.aggregate({ where: { projectId, branchId, languageId, parentId }, _max: { position: true } });
      return tx.page.create({
        data: {
          projectId,
          branchId,
          languageId,
          parentId,
          kind: body.kind ?? 'PAGE',
          hidden,
          title: body.title,
          slug,
          path: joinPath(parent.path, slug),
          icon: body.icon ?? null,
          description: body.description ?? null,
          content: body.content ?? '',
          config: body.config ?? undefined,
          translationKey: body.translationKey ?? null,
          position: body.position ?? (maxPosition._max.position ?? -1) + 1,
        },
      });
    },
    { timeout: STRUCTURAL_UPDATE_TIMEOUT_MS },
  );
  if (userId && page.kind === 'PAGE' && page.content.trim()) logFirstContentEdit(userId, projectId);
  return page;
};

/** A duplicate's settings: the original's, minus what names one address. A
 *  copied canonical URL would keep the copy pointing search engines at the
 *  original after the writer rewrites it. */
const duplicatedPageConfig = (config: Prisma.JsonValue | null): Prisma.InputJsonValue | undefined => {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return config ?? undefined;
  const { seo, ...rest } = config as Record<string, Prisma.JsonValue>;
  if (!seo || typeof seo !== 'object' || Array.isArray(seo)) return config as Prisma.InputJsonValue;
  const { canonicalUrl: _canonical, ...keptSeo } = seo as Record<string, Prisma.JsonValue>;
  const next = Object.keys(keptSeo).length > 0 ? { ...rest, seo: keptSeo } : rest;
  return Object.keys(next).length > 0 ? (next as Prisma.InputJsonValue) : undefined;
};

/**
 * Copy one page, or one group without its pages, as a writer's starting point:
 * the same parent, kind, content, icon, description, settings and visibility,
 * placed right after the original, titled "<title> (copy)" in the page's
 * language (the writer's interface language when the page language has no
 * catalog). The address is the original's, made unique among its siblings.
 *
 * Not copied: pages inside it, comments, history, reader access grants, the
 * canonical URL, the Git import source and the translation link (a second variant of one page in
 * one language would break hreflang pairing).
 *
 * Takes the page-move lock order (the project, then every page row by id),
 * because it shifts the siblings after the original. Those shifts are raw
 * position writes, so a sibling's revision stamp stays put and a collaborator
 * editing it never gets a conflict from a duplicate next to it.
 */
export const duplicatePage = async (projectId: string, id: string, interfaceLocale?: string | null) =>
  prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "project" WHERE id = ${projectId} FOR NO KEY UPDATE`;
      await tx.$queryRaw`SELECT 1 FROM "page" WHERE "projectId" = ${projectId} ORDER BY id FOR NO KEY UPDATE`;
      const source = await tx.page.findFirst({
        where: { id, projectId },
        include: { language: { select: { code: true } }, branch: { select: { importStagingAt: true } } },
      });
      if (!source) throw notFound('page', { id });
      if (source.branch?.importStagingAt) throw versionImporting();
      assertPageContentFits(source.content);
      const scope = { projectId, branchId: source.branchId, languageId: source.languageId, parentId: source.parentId };
      const locale = resolveLocale(source.language.code) ?? resolveLocale(interfaceLocale) ?? DEFAULT_LOCALE;
      // Cut to the 200-unit title limit without leaving half of a surrogate pair.
      // An untitled page's copy stays untitled (its address follows its first
      // title like any new page's), never " (copy)".
      const title = source.title.trim()
        ? editor_duplicatetitle({ title: source.title }, { locale })
            .slice(0, 200)
            .replace(/[\uD800-\uDBFF]$/, '')
        : '';
      const slug = await uniqueSiblingSlug(tx, projectId, source.languageId, source.branchId, source.parentId, source.slug);
      const parent = await parentInfo(tx, projectId, source.parentId);
      // Siblings in tree order. The copy takes the next position; later siblings
      // move down only as far as needed to stay after it, in the same order.
      const siblings = await tx.page.findMany({
        where: scope,
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
        select: { id: true, position: true },
      });
      const position = source.position + 1;
      let previous = position;
      for (const sibling of siblings.slice(siblings.findIndex((page) => page.id === source.id) + 1)) {
        const next = Math.max(sibling.position, previous + 1);
        if (next !== sibling.position) await tx.$executeRaw`UPDATE "page" SET position = ${next} WHERE id = ${sibling.id}`;
        previous = next;
      }
      return tx.page.create({
        data: {
          ...scope,
          kind: source.kind,
          title,
          slug,
          path: joinPath(parent.path, slug),
          icon: source.icon,
          description: source.description,
          content: source.content,
          config: duplicatedPageConfig(source.config),
          hidden: source.hidden,
          position,
        },
      });
    },
    { timeout: STRUCTURAL_UPDATE_TIMEOUT_MS },
  );

/** Deep-merge a page-config patch over the stored config: the `seo` object is
 *  merged key-by-key; scalar keys (sidebarTitle/mode/hideToc) replace. Passing
 *  `null` clears the whole config. Mirrors updateProject's section-level merge. */
const mergePageConfig = (existing: unknown, patch: UpdatePageBody['config']): object | null | undefined => {
  if (patch === undefined) {
    return undefined; // not touched
  }
  if (patch === null) {
    return null; // explicit clear
  }
  const base = (existing ?? {}) as Record<string, unknown>;
  const baseSeo = (base.seo ?? {}) as Record<string, unknown>;
  return { ...base, ...patch, ...(patch.seo ? { seo: { ...baseSeo, ...patch.seo } } : {}) };
};

/** Raised when an `expectedUpdatedAt` precondition no longer matches the page. */
const pageRevisionConflict = (id: string) =>
  new AppError({
    code: 'page:revision_conflict',
    message: 'This page changed. Review the saved version and keep your unsaved text.',
    details: { id, reason: 'revision_conflict' },
  });

const isRecordNotFound = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === 'P2025';

interface UpdatePageOptions {
  /** Restore exact recoverable values while retaining the current address. */
  restore?: boolean;
  /** Optimistic-concurrency precondition: apply the update only while the page's
   *  `updatedAt` still equals this value. The final write is conditional on it,
   *  so an edit that lands between the read and the write is never overwritten. */
  expectedUpdatedAt?: Date;
}

/** A page still on its placeholder address and title whose first real title
 *  would become its address. */
const adoptsFirstTitle = (page: { title: string; slug: string }, body: UpdatePageBody) =>
  body.slug === undefined &&
  body.title !== undefined &&
  body.title.trim() !== '' &&
  body.title !== page.title &&
  PLACEHOLDER_SLUG_RE.test(page.slug) &&
  // A blank (whitespace-only) title is as untitled as an empty one.
  PLACEHOLDER_TITLES.has(page.title.trim());

/** Whether readers may already have this page's address: it is in the newest
 *  live snapshot, or a publish is still pending or building (it may be about
 *  to put the page live at its current address). The same "published" the
 *  dashboard uses (pending changes against the newest live version). Read
 *  under the structural lock (project row FOR NO KEY UPDATE). A publish takes
 *  the same row FOR NO KEY UPDATE while it reads the drafts and creates its PENDING row
 *  (createDeployment in ./deployments), so the two never interleave. */
const pageAddressMayBeLive = async (tx: Prisma.TransactionClient, projectId: string, pageId: string): Promise<boolean> => {
  const [row] = await tx.$queryRaw<Array<{ live: boolean }>>`
    SELECT EXISTS (
        SELECT 1 FROM "deployment" WHERE "projectId" = ${projectId} AND status IN ('PENDING', 'BUILDING')
      ) OR EXISTS (
        SELECT 1 FROM (
          SELECT snapshot FROM "deployment" WHERE "projectId" = ${projectId} AND status = 'READY' ORDER BY version DESC LIMIT 1
        ) latest
        WHERE latest.snapshot -> 'pages' @> jsonb_build_array(jsonb_build_object('id', ${pageId}::text))
      ) AS live`;
  return row?.live === true;
};

const pageRouteEdit = (page: { title: string; slug: string; parentId: string | null }, body: UpdatePageBody, mayAdoptTitle = true) => {
  const adoptsTitle = mayAdoptTitle && adoptsFirstTitle(page, body);
  const desired = body.slug || (adoptsTitle ? body.title : page.slug) || page.slug;
  const parentId = body.parentId === undefined ? page.parentId : body.parentId;
  return {
    parentId,
    desiredSlug: desired,
    structural: parentId !== page.parentId || (desired !== page.slug && (slugifyUnicode(desired) || 'page') !== page.slug),
  };
};

// Reclassify if the page changed while waiting for its row lock; release that
// lock before retrying in project -> page order.
class StructuralPageEdit extends Error {}

export const updatePage = async (projectId: string, id: string, body: UpdatePageBody, userId?: string, options?: UpdatePageOptions) => {
  const initial = await getPage(projectId, id);
  const save = async (lockStructure: boolean) => {
    const prepared = lockStructure ? await prepareAddressLinks(projectId, { id, content: body.content }) : new Map();
    return prisma.$transaction(
      async (tx) => {
        if (lockStructure) {
          await tx.$queryRaw`SELECT 1 FROM "project" WHERE id = ${projectId} FOR NO KEY UPDATE`;
          await tx.$queryRaw`SELECT 1 FROM "page" WHERE "projectId" = ${projectId} ORDER BY id FOR NO KEY UPDATE`;
        } else {
          await tx.$queryRaw`SELECT 1 FROM "page" WHERE id = ${id} AND "projectId" = ${projectId} FOR NO KEY UPDATE`;
        }
        if (lockStructure) await assertAddressLinkRevisions(projectId, prepared, tx);
        const page = await tx.page.findFirst({ where: { id, projectId } });
        if (!page) throw notFound('page', { id });
        // Git can turn a page into a group while keeping its earlier revisions.
        if (options?.restore && page.kind === 'GROUP' && body.content) {
          throw new AppError({ code: 'page:group_restore_content', message: 'Page text cannot be restored to a group.' });
        }
        if (body.title !== undefined) assertGroupTitled(page.kind, body.title);
        if (!options?.restore) {
          const storedConfig = (page.config ?? {}) as { categoryIcon?: string };
          assertSupportedIcons(
            { icon: body.icon, categoryIcon: body.config?.categoryIcon },
            { icon: page.icon, categoryIcon: storedConfig.categoryIcon },
          );
        }
        const edit = options?.restore ? {} : body;
        // Only a never-published page's address follows its first real title:
        // a published address is one readers and links already use. Checked
        // under the structural lock; without it, a possible adoption retries there.
        const mayAdoptTitle = lockStructure && adoptsFirstTitle(page, edit) ? !(await pageAddressMayBeLive(tx, projectId, id)) : true;
        const route = pageRouteEdit(page, edit, mayAdoptTitle);
        if (!lockStructure && route.structural) throw new StructuralPageEdit();
        const expectedUpdatedAt = options?.expectedUpdatedAt ?? (body.expectedUpdatedAt ? new Date(body.expectedUpdatedAt) : undefined);
        if (expectedUpdatedAt && page.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
          throw pageRevisionConflict(id);
        }
        // After the revision check, so a stale draft gets the conflict review
        // first. Measured against the locked row, so a concurrent save cannot
        // move the baseline.
        assertPageContentFits(body.content, page.content);
        // The slug/URL is decoupled from the title (Mintlify-style): it only changes
        // when the slug is set explicitly or the page is re-parented (which needs a
        // uniqueness re-check among the new siblings). A title-only edit â€” e.g. every
        // editor autosave keystroke â€” must NOT silently rewrite the slug/path.
        const nextParentId = route.parentId;
        if (nextParentId !== null && nextParentId !== page.parentId) {
          const parent = await parentInfo(tx, projectId, nextParentId);
          if (parent.branchId !== page.branchId || parent.languageId !== page.languageId) {
            throw badRequest('A page can only be moved under a parent in the same branch and language.', { id, parentId: nextParentId });
          }
          const pages = await tx.page.findMany({ where: { projectId }, select: { id: true, parentId: true, branchId: true, languageId: true } });
          assertNoParentCycle(new Map(pages.map((node) => [node.id, node])), id, nextParentId);
        }
        const structural = route.structural;
        const nextSlug = structural
          ? await uniqueSiblingSlug(tx, projectId, page.languageId, page.branchId, nextParentId, route.desiredSlug, id)
          : page.slug;
        const nextConfig = options?.restore ? body.config : mergePageConfig(page.config, body.config);
        const historySnapshot = await snapshotPage(
          tx,
          page,
          {
            title: body.title ?? page.title,
            content: body.content ?? page.content,
            description: body.description === undefined ? page.description : body.description,
            icon: body.icon === undefined ? page.icon : body.icon,
            hidden: body.hidden ?? page.hidden,
            config: nextConfig === undefined ? page.config : nextConfig,
          },
          userId,
          options?.restore ? 'restore' : 'save',
        );
        const updated = await tx.page
          .update({
            // With a precondition the write matches only the revision that was read;
            // a concurrent edit makes it match nothing (P2025) instead of being lost.
            where: expectedUpdatedAt ? { id, updatedAt: expectedUpdatedAt } : { id },
            data: {
              updatedAt: new Date(Math.max(Date.now(), page.updatedAt.getTime() + 1)),
              ...(body.parentId === undefined ? {} : { parentId: body.parentId }),
              ...(body.title === undefined ? {} : { title: body.title }),
              ...(structural ? { slug: nextSlug } : {}),
              ...(body.icon === undefined ? {} : { icon: body.icon }),
              ...(body.description === undefined ? {} : { description: body.description }),
              ...(body.content === undefined ? {} : { content: body.content }),
              ...(body.hidden === undefined ? {} : { hidden: body.hidden }),
              ...(body.translationKey === undefined ? {} : { translationKey: body.translationKey }),
              ...(nextConfig === undefined ? {} : { config: nextConfig ?? Prisma.JsonNull }),
            },
          })
          .catch((error: unknown) => {
            throw expectedUpdatedAt && isRecordNotFound(error) ? pageRevisionConflict(id) : error;
          });
        // A structural change commits with the path recomputation, so a failure
        // never leaves the page or its descendants with stale paths.
        const addressChanges = structural
          ? await preservePageAddresses(projectId, await recomputeProjectPaths(projectId, tx), tx, prepared)
          : { redirectsAdded: 0, linksUpdated: 0, documentsSkipped: 0 };
        const saved = structural ? await tx.page.findFirstOrThrow({ where: { id, projectId } }) : updated;
        return {
          page,
          updated: { ...saved, ...addressChanges, historySnapshot, addressChanged: saved.path !== page.path },
        };
      },
      { timeout: STRUCTURAL_UPDATE_TIMEOUT_MS },
    );
  };
  let result: Awaited<ReturnType<typeof save>>;
  try {
    result = await save(pageRouteEdit(initial, options?.restore ? {} : body).structural);
  } catch (error) {
    if (!(error instanceof StructuralPageEdit)) throw error;
    result = await save(true);
  }
  const { page, updated } = result;
  if (userId && page.kind === 'PAGE' && body.content !== undefined && body.content.trim() !== page.content.trim()) {
    logFirstContentEdit(userId, projectId);
  }
  return updated;
};

type ReorderRow = {
  id: string;
  parentId: string | null;
  branchId: string;
  languageId: string;
  position: number;
  slug: string;
  translationKey: string | null;
};

/** Returned on unfiltered branch-list reads; ignores content-only edits. */
export const pageStructureRevision = (rows: readonly PageStructureRow[]) =>
  createHash('sha256').update(pageStructureRevisionSource(rows)).digest('hex');

/** The languages a reorder moves pages into must belong to this site. */
const assertTargetLanguages = async (tx: Prisma.TransactionClient, projectId: string, body: BulkReorderPagesBody) => {
  // Every given id is checked, including an empty one from a caller that skipped
  // the request schema: it must fail here as "not found", not reach the database.
  const ids = [...new Set(body.items.flatMap((item) => (item.languageId === undefined ? [] : [item.languageId])))];
  if (ids.length === 0) return;
  const found = new Set((await tx.language.findMany({ where: { projectId, id: { in: ids } }, select: { id: true } })).map((language) => language.id));
  const missing = ids.find((id) => !found.has(id));
  if (missing !== undefined) throw notFound('language', { id: missing });
};

/** Give each page that changed language a free address among its new siblings
 *  (`intro` â†’ `intro-2`, the same suffixes page creation uses), and drop a
 *  translation link another page of the target language already holds, so the
 *  move never leaves two variants of one page in one language. */
const settleLanguageMoves = (tree: Map<string, ReorderRow>, before: Map<string, ReorderRow>, order: string[]) => {
  const rows = [...tree.values()];
  const changed = order.filter((id) => tree.get(id)?.languageId !== before.get(id)?.languageId);
  for (const id of changed) {
    const page = tree.get(id);
    if (!page) continue;
    const sameScope = (other: ReorderRow) => other.id !== page.id && other.branchId === page.branchId && other.languageId === page.languageId;
    const taken = new Set(rows.filter((other) => sameScope(other) && other.parentId === page.parentId).map((other) => other.slug));
    if (taken.has(page.slug)) {
      const base = page.slug;
      let suffix = 2;
      while (taken.has(`${base}-${suffix}`)) suffix += 1;
      page.slug = `${base}-${suffix}`;
    }
    if (page.translationKey && rows.some((other) => sameScope(other) && other.translationKey === page.translationKey)) {
      page.translationKey = null;
    }
  }
};

const planReorder = async (projectId: string, request: ReorderPagesBody, tx: Prisma.TransactionClient) => {
  const rows = await tx.page.findMany({
    where: { projectId },
    select: {
      id: true,
      parentId: true,
      branchId: true,
      languageId: true,
      position: true,
      slug: true,
      translationKey: true,
      path: true,
      branch: { select: { importStagingAt: true } },
    },
  });
  const requested = new Set('pageId' in request ? [request.pageId] : request.items.map((item) => item.id));
  if (rows.some((row) => requested.has(row.id) && row.branch?.importStagingAt)) throw versionImporting();
  // The mark moves while an import runs, so it stays out of what a retry compares.
  const pages = rows.map(({ branch: _branch, ...page }) => page);
  const byPage = new Map(pages.map((page) => [page.id, page]));
  let body: BulkReorderPagesBody;
  let moveBranchId: string | undefined;
  if ('pageId' in request) {
    const active = byPage.get(request.pageId);
    if (!active) throw notFound('page', { id: request.pageId });
    moveBranchId = active.branchId;
    if (
      request.expectedStructureRevision &&
      request.expectedStructureRevision !== pageStructureRevision(pages.filter((page) => page.branchId === active.branchId))
    ) {
      throw conflict('The page structure changed. Refresh the tree and try again.', { reason: 'structure_changed' });
    }
    if (request.parentId && !byPage.has(request.parentId)) throw notFound('page', { id: request.parentId });
    assertNoParentCycle(byPage, active.id, request.parentId);
    const parent = request.parentId ? byPage.get(request.parentId) : undefined;
    if (parent && (parent.branchId !== active.branchId || parent.languageId !== (request.languageId ?? active.languageId))) {
      throw badRequest('Pages can only be moved within one branch and under a parent in the destination language.');
    }
    if (request.languageId)
      await assertTargetLanguages(tx, projectId, {
        items: [{ id: active.id, parentId: request.parentId, position: 0, languageId: request.languageId }],
      });
    const items = resolvePageMove(pages, request);
    if (!items) throw conflict('The destination sibling changed. Refresh the tree and try again.', { reason: 'structure_changed' });
    body = { items };
  } else {
    body = request;
    if (request.expectedStructureRevision) {
      const branch = request.items[0] ? byPage.get(request.items[0].id)?.branchId : undefined;
      if (request.expectedStructureRevision !== pageStructureRevision(pages.filter((page) => page.branchId === branch))) {
        throw conflict('The page structure changed. Refresh the tree and try again.', { reason: 'structure_changed' });
      }
    }
  }
  const proposed = new Map<string, BulkReorderPagesBody['items'][number]>();
  for (const item of body.items) {
    if (proposed.has(item.id)) {
      throw badRequest('Each page can only appear once in a reorder request.', { id: item.id });
    }
    if (!byPage.has(item.id)) {
      throw notFound('page', { id: item.id });
    }
    if (item.parentId && !byPage.has(item.parentId)) {
      throw notFound('page', { id: item.parentId });
    }
    proposed.set(item.id, item);
  }
  await assertTargetLanguages(tx, projectId, body);
  const nextTree = new Map(
    pages.map((page) => {
      const item = proposed.get(page.id);
      return [page.id, { ...page, parentId: item ? item.parentId : page.parentId, languageId: item?.languageId ?? page.languageId }];
    }),
  );
  for (const item of body.items) {
    assertNoParentCycle(nextTree, item.id, item.parentId);
  }
  // A page that changes language takes its whole subtree along; a
  // descendant listed with its own language keeps that (and is checked below).
  const children = new Map<string, string[]>();
  for (const page of nextTree.values()) {
    if (!page.parentId) continue;
    children.set(page.parentId, [...(children.get(page.parentId) ?? []), page.id]);
  }
  const moved = new Set(body.items.map((item) => item.id));
  for (const item of body.items) {
    const languageId = nextTree.get(item.id)?.languageId;
    if (!languageId || languageId === byPage.get(item.id)?.languageId) continue;
    const stack = [...(children.get(item.id) ?? [])];
    while (stack.length > 0) {
      const id = stack.pop() as string;
      const page = nextTree.get(id);
      if (!page || proposed.get(id)?.languageId) continue;
      page.languageId = languageId;
      moved.add(id);
      stack.push(...(children.get(id) ?? []));
    }
  }
  for (const id of moved) {
    const page = nextTree.get(id);
    const parent = page?.parentId ? nextTree.get(page.parentId) : undefined;
    if (page && parent && (parent.branchId !== page.branchId || parent.languageId !== page.languageId)) {
      throw badRequest('Pages can only be reordered under parents in the same branch and language.', { id, parentId: parent.id });
    }
  }
  settleLanguageMoves(nextTree, byPage, [...moved]);
  for (const item of body.items) {
    const page = nextTree.get(item.id);
    const before = byPage.get(item.id);
    if (!page || before?.parentId === item.parentId || before?.languageId !== page.languageId) continue;
    const clash = [...nextTree.values()].find(
      (sibling) =>
        sibling.id !== page.id &&
        sibling.branchId === page.branchId &&
        sibling.languageId === page.languageId &&
        sibling.parentId === page.parentId &&
        sibling.slug === page.slug,
    );
    if (clash) {
      throw conflict('A page with this address already exists in that group. Change its address first.', { id: page.id, reason: 'slug_taken' });
    }
  }
  const changes = pagePathChanges([...nextTree.values()]).map((change) => ({ ...change, oldLanguageId: byPage.get(change.id)?.languageId }));
  return { pages, byPage, body, nextTree, moved, proposed, moveBranchId, changes };
};

// Content-only saves do not invalidate a prepared tree. Slugs and stored paths do.
const reorderPlanRevision = (pages: (ReorderRow & { path: string })[]) => JSON.stringify([...pages].sort((a, b) => a.id.localeCompare(b.id)));

const reorderPagesAttempt = async (projectId: string, request: ReorderPagesBody) => {
  const observed = await planReorder(projectId, request, prisma);
  const prepared = observed.changes.length ? await prepareReorderAddressLinks(projectId, observed.changes) : undefined;
  const branchId = await prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "project" WHERE id = ${projectId} FOR NO KEY UPDATE`;
      await tx.$queryRaw`SELECT 1 FROM "page" WHERE "projectId" = ${projectId} ORDER BY id FOR NO KEY UPDATE`;
      const plan = await planReorder(projectId, request, tx);
      if (reorderPlanRevision(plan.pages) !== reorderPlanRevision(observed.pages)) {
        throw new AppError({ code: 'page:address_conflict', details: { reason: 'address_raced' } });
      }
      const { byPage, body, nextTree, moved, proposed, moveBranchId } = plan;
      await prepared?.assertRevisions(tx);
      for (const id of moved) {
        const page = nextTree.get(id);
        const before = byPage.get(id);
        const item = proposed.get(id);
        if (!page || !before) continue;
        await tx.page.updateMany({
          where: { id, projectId },
          data: {
            ...(item ? { parentId: item.parentId, position: item.position } : {}),
            ...(page.languageId === before.languageId ? {} : { languageId: page.languageId }),
            ...(page.slug === before.slug ? {} : { slug: page.slug }),
            ...(page.translationKey === before.translationKey ? {} : { translationKey: page.translationKey }),
          },
        });
      }
      const changes = await recomputeProjectPaths(projectId, tx);
      await preservePageAddresses(
        projectId,
        changes.map((change) => ({ ...change, oldLanguageId: byPage.get(change.id)?.languageId })),
        tx,
        prepared?.documents ?? new Map(),
      );
      return moveBranchId ?? (body.items[0] ? byPage.get(body.items[0].id)?.branchId : undefined);
    },
    { timeout: STRUCTURAL_UPDATE_TIMEOUT_MS },
  );
  // Return the list scoped to the branch the moved pages live on (all items share
  // a branch â€” they were validated against their parents above). Empty items keep
  // the default-branch behavior.
  return listPages(projectId, undefined, branchId);
};

export const reorderPages = async (projectId: string, request: ReorderPagesBody) => {
  for (let attempt = 0; ; attempt++) {
    try {
      return await reorderPagesAttempt(projectId, request);
    } catch (error) {
      // A collaborator may commit while Markdown is being parsed. Retry the
      // request against fresh content. Its structure precondition is checked again.
      if (attempt >= 2 || !(error instanceof AppError) || error.code !== 'page:address_conflict' || error.details?.reason !== 'address_raced')
        throw error;
    }
  }
};
