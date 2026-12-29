import { createHash } from 'node:crypto';
import { type Prisma, prisma } from '@nibleaf/database';
import type { ImportRehearsalBlock, ImportRehearsalBlocker, ImportRehearsalSkipped } from '@nibleaf/shared/import-rehearsal';
import { exceedsUtf8Bytes, MAX_PAGE_CONTENT_BYTES } from '@nibleaf/shared/page-limits';
import type { GitbookImportBody, GitbookRehearsalBody, PageConfig, ProjectConfig } from '@nibleaf/validators';
import { AppError, badRequest, ImportError } from '@/errors';
import { captureImportDraft, createImportReplacementBranch, promoteImportReplacementBranch } from '../branches';
import { isSameDraft } from '../import-draft';
import { createImportHistory, importHistoryWarnings } from '../import-overwrite';
import { discardImportStaging } from '../import-staging';
import { assertProjectInOrg } from '../projects';
import { MAX_IMPORT_FILES } from './content';
import { type ImportDestinations, ImportFinalPaths } from './final-paths';
import { RemoteAssetMigrator } from './ghost-assets';
import { encodeMarkdownUrl, resolveGitBookRepoPath, rewriteGitBookImages } from './gitbook-assets';
import { GitBookImportBudget } from './gitbook-budget';
import {
  ensureGitBookReadme,
  findGitBookSpace,
  type GitBookNavNode,
  type GitBookSection,
  type GitBookSpaceConfig,
  inferGitBookNavigation,
  type PlannedGitBookNode,
  parseGitBookConfig,
  parseGitBookSummary,
  planGitBookNavigation,
  planGitBookRedirects,
} from './gitbook-mapping';
import {
  convertGitBookMarkdown,
  expandGitBookIncludes,
  extractGitBookTitle,
  findGitBookSpaceLinks,
  parseGitBookFrontmatter,
} from './gitbook-markdown';
import { getGitHubDefaultBranch, getGitHubSnapshot, getGitHubTextFile, githubRawUrl } from './github';
import { databaseImportStore, type ImportStore } from './import-store';
import { rewriteMintlifyInternalLinks } from './mintlify-links';
import { defaultImportTarget, type ImportTarget } from './persistence';
import { emptySummary, type ImporterSource, type ImportSummary } from './types';

/**
 * GitBook importer: pull a public GitBook Git Sync repository from GitHub.
 * `.gitbook.yaml` locates the space (root, README, SUMMARY.md, redirects);
 * SUMMARY.md sections become virtual nav categories (GitBook sections never
 * change URLs), nested entries become nested pages, GitBook blocks are mapped
 * onto Nibleaf components, reusable content is inlined, and `.gitbook/assets`
 * images are copied into project storage.
 */
export const gitbookImporter: ImporterSource<GitbookImportBody> = {
  id: 'gitbook',

  async run({ organizationId, projectId, userId, input }): Promise<ImportSummary> {
    const budget = new GitBookImportBudget();
    const base = await readImportBase(organizationId, projectId);
    const { expected } = input;
    if (expected && expected.options !== importOptions(input)) {
      throw new AppError({
        code: 'import:rehearsal_outdated',
        message: 'The preview was not made with these import options. Nothing was imported; preview again.',
        details: { reason: 'preview_mismatch' },
      });
    }
    const sameDraft = !expected || isSameDraft(expected.draft, base.draft, input.replaceExisting === true);
    if (expected && (!sameDraft || expected.language !== base.target.languageId)) {
      throw new AppError({
        code: 'import:rehearsal_outdated',
        message: 'The draft changed since the preview. Nothing was imported; preview again.',
      });
    }
    const history = createImportHistory(userId);
    const summary = emptySummary();
    const space = await loadGitBookSpace(input, budget, summary, { revision: expected?.revision });

    const replacementBranch = await createImportReplacementBranch(projectId, 'gitbook', input.replaceExisting !== true);
    try {
      const target = { ...base.target, branchId: replacementBranch.id };
      const assets = new RemoteAssetMigrator(projectId, 'gitbook', undefined, () => budget.check());
      const { routes, pages } = await buildGitBookPages(space, { target, store: databaseImportStore(target), assets, base, input, budget, summary });

      summary.assetsImported = assets.migrated;
      summary.assetsSkipped = assets.skipped;
      if (assets.skipped > 0) {
        const reasons = assets.failureReasons();
        summary.warnings.push(
          `${assets.skipped} GitBook image(s) could not be copied into project storage${reasons ? ` (${reasons})` : ''}. Their source references were preserved.`,
        );
      }

      const redirects = planGitBookRedirects(space.config.redirects, routes, hasRedirects(base.config));
      summary.warnings.push(...redirects.warnings);
      const replacementConfig = redirects.apply ? ({ ...base.config, redirects: redirects.apply } as unknown as Prisma.InputJsonValue) : undefined;

      budget.check();
      await promoteImportReplacementBranch(
        projectId,
        replacementBranch.id,
        replacementConfig,
        base.draft,
        input.replaceExisting !== true,
        pages.map(({ id }) => id),
        history,
      );
      summary.warnings.push(...importHistoryWarnings(history));
      if (input.replaceExisting) {
        summary.warnings.push('Replaced the existing draft navigation only after the complete GitBook import succeeded.');
      }
      return summary;
    } catch (error) {
      await discardImportStaging(projectId, replacementBranch.id);
      throw error;
    }
  },
};

/** The space's folder as the repository names it; empty for the whole repository. */
const requestedFolder = ({ path }: Pick<GitbookImportBody, 'path'>) => path?.trim().replace(/^\/+|\/+$/g, '') ?? '';

/**
 * Everything a person chooses for an import, as one value: a preview returns it
 * and the import refuses any other. It guards against a mix-up, not against the
 * caller, who may import without a preview.
 */
export const importOptions = (input: GitbookRehearsalBody): string => {
  const { repo, branch, sourceUrl, path, replaceExisting, ...rest } = input;
  // A field added later must be added here too.
  rest satisfies Record<string, never>;
  return createHash('sha256')
    .update(JSON.stringify([repo, branch?.trim() || null, sourceUrl ?? null, requestedFolder({ path }), replaceExisting === true]))
    .digest('hex');
};

/** The site as it is before the import: a preview and the import start from the same facts. */
interface GitBookImportBase {
  /** The draft's fingerprint; the import refuses to promote over any other draft. */
  draft: string;
  /** The default version and language, where GitBook pages go. */
  target: ImportTarget;
  languageCode: string;
  config: ProjectConfig;
}

export const readImportBase = async (organizationId: string, projectId: string): Promise<GitBookImportBase> => {
  await assertProjectInOrg(organizationId, projectId);
  const draft = await captureImportDraft(projectId);
  // Read after the fingerprint: a settings change between the two is then refused, not overwritten.
  const project = await assertProjectInOrg(organizationId, projectId);
  const target = await defaultImportTarget(projectId);
  const language = await prisma.language.findUniqueOrThrow({ where: { id: target.languageId }, select: { code: true } });
  return { draft, target, languageCode: language.code, config: (project.config as ProjectConfig | null) ?? {} };
};

export const hasRedirects = (config: ProjectConfig): boolean => (config.redirects?.length ?? 0) > 0;

/** Something the import would stop at. */
type ReportBlocker = (blocker: ImportRehearsalBlocker) => void;

/** One GitBook space, downloaded and planned. Nothing here depends on the site. */
export interface GitBookSpace {
  repo: { owner: string; name: string; ref: string; revision: string };
  config: GitBookSpaceConfig;
  blobs: ReadonlySet<string>;
  loadText(filePath: string): Promise<string>;
  /** Whether a file became a page or reusable content. */
  wasRead(filePath: string): boolean;
  /** Where the browser can read a repository file. */
  rawUrl(filePath: string): string;
  /** False when navigation was inferred: generated titles must not become sidebar labels. */
  labelsFromSummary: boolean;
  nodes: LoadedGitBookNode[];
  /** Source document → the address planned for it. */
  routes: ReadonlyMap<string, string>;
  /** Navigation entries that are not imported, and a settings file that is not followed. */
  skipped: ImportRehearsalSkipped[];
}

/**
 * Download one commit of the repository and plan its navigation: GitHub reads
 * only. A missing or oversized file stops here, unless `blocked` takes note of it
 * (a preview lists them all); it then stays in the plan with no text.
 */
export const loadGitBookSpace = async (
  input: GitbookImportBody,
  budget: GitBookImportBudget,
  summary: ImportSummary,
  { revision: pinned, blocked }: { revision?: string; blocked?: ReportBlocker } = {},
): Promise<GitBookSpace> => {
  const [owner, name] = input.repo.split('/');
  if (!owner || !name) {
    throw badRequest('Use the form owner/repo.');
  }
  const ref = pinned ?? (input.branch?.trim() || (await getGitHubDefaultBranch(owner, name)));
  const { revision, files: tree } = await getGitHubSnapshot(owner, name, ref);
  const paths = tree.filter((item) => item.type === 'blob').map((item) => item.path);
  const blobs = new Set(paths);
  const textCache = new Map<string, Promise<string>>();
  const loadText = (filePath: string) => {
    const cached = textCache.get(filePath);
    if (cached) return cached;
    budget.check();
    const download = getGitHubTextFile(owner, name, revision, filePath).catch((error: unknown) => {
      // The one limit a single download has is its size.
      if (!blocked || !(error instanceof ImportError) || error.code !== 'import:limit') throw error;
      blocked({ kind: 'too_large', path: filePath });
      return '';
    });
    const pending = download.then((content) => {
      if (content === null)
        throw new ImportError({
          code: 'import:incomplete',
          message: 'GitBook source content is missing; the draft was preserved.',
          details: { path: filePath },
        });
      budget.source(content);
      return content;
    });
    textCache.set(filePath, pending);
    return pending;
  };

  const requestedPath = requestedFolder(input);
  const space = findGitBookSpace(paths, requestedPath);
  if (!space) {
    throw badRequest('The folder path must stay inside the repository.');
  }
  const { config, warnings: configWarnings } = parseGitBookConfig(
    space.configPath ? await loadText(space.configPath) : null,
    space.configPath,
    space.directory,
  );
  summary.warnings.push(...configWarnings);
  const skipped: ImportRehearsalSkipped[] =
    space.configPath && configWarnings.length > 0 ? [{ path: space.configPath, reason: 'invalid_settings' }] : [];
  const repoPath = (rootRelative: string) => (config.root ? `${config.root}/${rootRelative}` : rootRelative);
  const rootRelative = new Set(
    paths.flatMap((path) => (!config.root ? [path] : path.startsWith(`${config.root}/`) ? [path.slice(config.root.length + 1)] : [])),
  );

  let sections: GitBookSection[];
  const summaryFile = repoPath(config.summary);
  const rawSummary = blobs.has(summaryFile) ? await loadText(summaryFile) : null;
  if (rawSummary !== null) {
    const parsed = parseGitBookSummary(rawSummary, config.summary);
    summary.warnings.push(...parsed.warnings);
    skipped.push(...parsed.skipped);
    const onMissing = blocked && ((path: string) => blocked({ kind: 'page', path: repoPath(path), from: summaryFile }));
    sections = parsed.sections.map((section) => ({ ...section, nodes: checkMissing(section.nodes, rootRelative, onMissing) }));
  } else {
    sections = inferGitBookNavigation(paths, config.root, config.readme, config.summary);
    if (sections.length > 0) summary.warnings.push(`No ${config.summary} found — navigation was inferred from folders and file names.`);
  }
  sections = ensureGitBookReadme(sections, config.readme, rootRelative.has(config.readme));
  if (sections.length === 0) {
    throw badRequest(
      space.configPath || requestedPath
        ? 'No Markdown pages were found for this GitBook space.'
        : 'No .gitbook.yaml, SUMMARY.md, or Markdown pages found — is this a GitBook Git Sync repository?',
      { reason: 'no_pages' },
    );
  }
  const { nodes: planned, routes: plannedRoutes, warnings: planWarnings } = planGitBookNavigation(sections, config.readme);
  summary.warnings.push(...planWarnings);
  const nodes = await loadNodes(planned, { repoPath, loadText: async (path) => (blobs.has(path) ? loadText(path) : ''), state: { pages: 0 } });
  return {
    repo: { owner, name, ref, revision },
    config,
    blobs,
    loadText,
    wasRead: (filePath) => textCache.has(filePath),
    rawUrl: (filePath) => githubRawUrl(owner, name, revision, filePath),
    labelsFromSummary: rawSummary !== null,
    nodes,
    routes: importedRoutes(plannedRoutes, nodes),
    skipped,
  };
};

/** A page as built, with where it came from. `source` and every `page` below are repository paths. */
export interface BuiltGitBookPages {
  /** Source document → its final address. */
  routes: ReadonlyMap<string, string>;
  pages: Array<{ id: string; source: string; plannedPath: string }>;
  missingImages: Array<{ page: string; reference: string }>;
  links: Array<{ page: string; reference: string }>;
  blocks: ImportRehearsalBlock[];
}

interface BuildOptions {
  target: ImportTarget;
  store: ImportStore;
  assets: RemoteAssetMigrator;
  base: Pick<GitBookImportBase, 'languageCode'>;
  input: Pick<GitbookImportBody, 'sourceUrl'>;
  budget: GitBookImportBudget;
  summary: ImportSummary;
  blocked?: ReportBlocker;
}

/**
 * Convert the space and put its pages in the store: the one path both an import
 * and its preview take. The preview's store and assets write nothing.
 */
export const buildGitBookPages = async (space: GitBookSpace, options: BuildOptions): Promise<BuiltGitBookPages> => {
  const { store, summary, target } = options;
  const removedPlaceholders = await store.removePlaceholders();
  if (removedPlaceholders > 0) {
    summary.warnings.push(`Removed ${removedPlaceholders} untouched starter placeholder page${removedPlaceholders === 1 ? '' : 's'}.`);
  }
  const routes = new Map(space.routes);
  const finalPaths = new ImportFinalPaths(() => store.readPages());
  const destinations = finalPaths.add(target, routes);
  const sourcesByRoute = new Map<string, string[]>();
  for (const [source, route] of routes) {
    const sources = sourcesByRoute.get(route) ?? [];
    sources.push(source);
    sourcesByRoute.set(route, sources);
  }
  const built: BuiltGitBookPages = { routes, pages: [], missingImages: [], links: [], blocks: [] };
  const visibility: ImportContext['visibility'] = { limited: [], underLimited: [], noindex: [] };
  const context: ImportContext = { ...options, space, built, sourcesByRoute, destinations, write: [], routes, visibility };
  await importNodes(space.nodes, null, context);
  summary.warnings.push(...visibilityWarnings(visibility));
  await finalPaths.resolve();
  for (const write of context.write) await write();
  return built;
};

interface ImportContext extends BuildOptions {
  space: GitBookSpace;
  built: BuiltGitBookPages;
  destinations: ImportDestinations;
  sourcesByRoute: ReadonlyMap<string, readonly string[]>;
  write: Array<() => Promise<void>>;
  routes: ReadonlyMap<string, string>;
  /** Pages, by source path, that fewer people may see or find than an ordinary page. */
  visibility: Record<'limited' | 'underLimited' | 'noindex', string[]>;
}

/** One line for each case, however many pages it names. */
const visibilityWarnings = ({ limited, underLimited, noindex }: ImportContext['visibility']): string[] => [
  ...(limited.length > 0
    ? [
        `Imported as hidden, because GitBook shows these pages only to some visitors: ${limited.join(', ')}. Readers can't open them. Before you turn off "Hidden", set who can read them in Settings → Visibility & access, then publish. Until then, links and redirects to them count as broken.`,
      ]
    : []),
  ...(underLimited.length > 0
    ? [`Imported as hidden too, because they are under a page that GitBook shows only to some visitors: ${underLimited.join(', ')}.`]
    : []),
  ...(noindex.length > 0
    ? [
        `Turned on "Hide from search engines", because GitBook keeps these pages out of search: ${noindex.join(', ')}. This also keeps them out of your site's search and AI answers.`,
      ]
    : []),
];

interface LoadContext {
  repoPath(rootRelative: string): string;
  loadText(filePath: string): Promise<string>;
  state: { pages: number };
}

/** A planned node that will be created; pages carry their downloaded source. */
interface LoadedGitBookNode {
  node: PlannedGitBookNode;
  page?: { path: string; filePath: string; raw: string };
  children: LoadedGitBookNode[];
}

/**
 * Download the planned tree in order; incomplete imports never reach promotion.
 */
const loadNodes = async (nodes: readonly PlannedGitBookNode[], context: LoadContext): Promise<LoadedGitBookNode[]> => {
  const { state } = context;
  const loaded: LoadedGitBookNode[] = [];
  for (const node of nodes) {
    // The cap bounds every CREATED node — groups included.
    if (state.pages >= MAX_IMPORT_FILES) {
      throw new ImportError({
        code: 'import:limit',
        message: `GitBook import exceeds the limit of ${MAX_IMPORT_FILES} navigation entries; the draft was preserved.`,
        details: { limit: MAX_IMPORT_FILES },
      });
    }

    if (node.kind === 'group' || !node.path) {
      state.pages++;
      loaded.push({ node, children: await loadNodes(node.children, context) });
      continue;
    }

    const filePath = context.repoPath(node.path);
    const raw = await context.loadText(filePath);
    state.pages++;
    loaded.push({ node, page: { path: node.path, filePath, raw }, children: await loadNodes(node.children, context) });
  }
  return loaded;
};

/** Planned routes narrowed to the pages that will be imported. */
const importedRoutes = (routes: ReadonlyMap<string, string>, nodes: readonly LoadedGitBookNode[]): Map<string, string> => {
  const kept = new Set<string>();
  const visit = (items: readonly LoadedGitBookNode[]) => {
    for (const item of items) {
      kept.add(item.node.route);
      visit(item.children);
    }
  };
  visit(nodes);
  return new Map([...routes].filter(([, route]) => kept.has(route)));
};

/** Refuse incomplete navigation before creating a replacement branch, or name every missing page when asked to. */
const checkMissing = (nodes: readonly GitBookNavNode[], files: ReadonlySet<string>, missing?: (path: string) => void): GitBookNavNode[] =>
  nodes.map((node) => {
    const children = checkMissing(node.children, files, missing);
    if (node.kind === 'page' && !files.has(node.path)) {
      if (!missing) {
        throw new ImportError({
          code: 'import:incomplete',
          message: 'GitBook source content is missing; the draft was preserved.',
          details: { path: node.path },
        });
      }
      missing(node.path);
    }
    return { ...node, children };
  });

/** Depth-first import of the loaded tree; the array index is the sibling position.
 *  `underLimited`: a page above has a condition. GitBook doesn't say whether that
 *  covers the pages under it, and theirs would show its title, so they are hidden too. */
const importNodes = async (
  nodes: readonly LoadedGitBookNode[],
  parentId: string | null,
  context: ImportContext,
  underLimited = false,
): Promise<void> => {
  const { blocked, budget, built, space, store, summary } = context;
  const { blobs } = space;
  const root = space.config.root;
  for (const [position, { node, page, children }] of nodes.entries()) {
    if (!page) {
      const groupId = await store.group({ parentId, title: node.title.slice(0, 200), slug: node.slug, position });
      context.destinations.groups.set(node.route.slice(1), groupId);
      await importNodes(children, groupId, context, underLimited);
      continue;
    }

    const { path, filePath, raw } = page;
    const { meta, body: rawBody } = parseGitBookFrontmatter(raw);
    const limited = underLimited || meta.limited === true;
    if (limited) {
      context.visibility[meta.limited ? 'limited' : 'underLimited'].push(path);
      built.blocks.push({ page: filePath, kind: meta.limited ? 'page_condition' : 'parent_condition' });
    }
    if (meta.noindex) {
      context.visibility.noindex.push(path);
      built.blocks.push({ page: filePath, kind: 'no_index' });
    }
    const { title: heading, body } = extractGitBookTitle(rawBody);
    const resolve = (reference: string, sourceFile: string) => resolveGitBookRepoPath(reference, sourceFile, blobs, root);
    const includeWarnings: string[] = [];
    const includeNotes = {
      missing: blocked && ((reference: string, from: string) => blocked({ kind: 'include', path: reference, from })),
      nested: (name: string) => built.blocks.push({ page: filePath, kind: 'nested_include', name }),
    };
    let expanded = await expandGitBookIncludes(body, filePath, resolve, space.loadText, includeWarnings, [filePath], budget, includeNotes);
    summary.warnings.push(...includeWarnings);

    if (blocked && exceedsUtf8Bytes(expanded, MAX_PAGE_CONTENT_BYTES)) {
      blocked({ kind: 'too_large', path: filePath });
      expanded = '';
    }
    budget.page(expanded, filePath);
    const converted = convertGitBookMarkdown(expanded, {
      resolveFile: (reference) => {
        if (/^https?:\/\//i.test(reference)) return reference;
        const resolved = resolve(reference, filePath);
        return resolved ? encodeMarkdownUrl(space.rawUrl(resolved)) : undefined;
      },
    });
    summary.warnings.push(...converted.warnings.map((warning) => `${path}: ${warning}`));
    built.blocks.push(
      ...converted.changes.map((change) => ({ ...change, page: filePath })),
      ...converted.issues
        .filter(({ kind }) => kind === 'embed')
        .map(({ reference }) => ({ page: filePath, kind: 'embed' as const, name: reference })),
    );
    if (converted.issues.length) {
      summary.fidelityIssues ??= [];
      summary.fidelityIssues.push(...converted.issues.map((issue) => ({ ...issue, page: path })));
    }
    // GitBook's page title is the file's H1; the SUMMARY text (or its explicit
    // link title) is the sidebar label when it differs.
    const title = (heading ?? node.title).slice(0, 200);
    const sidebarTitle = node.label ?? (space.labelsFromSummary && heading && heading !== node.title ? node.title : undefined);
    const config: PageConfig = {
      ...(sidebarTitle ? { sidebarTitle: sidebarTitle.slice(0, 120) } : {}),
      ...(node.category ? { category: node.category, categoryOrder: node.categoryOrder ?? 0 } : {}),
      ...(meta.mode ? { mode: meta.mode } : {}),
      ...(meta.hideToc ? { hideToc: true } : {}),
    };
    const { outcome, id } = await store.reserve({
      parentId,
      slug: node.slug,
      title,
      ...(meta.description ? { description: meta.description.slice(0, 500) } : {}),
      ...(meta.icon ? { icon: meta.icon.slice(0, 64) } : {}),
      ...(Object.keys(config).length > 0 ? { config } : {}),
      // The source can hide a page. It has no way to say "show", so a page hidden in Nibleaf stays hidden.
      // The published site never serves a hidden page (`resolveSitePage`), also not at its own address.
      ...(meta.hidden || limited ? { hidden: true } : {}),
      ...(meta.noindex ? { noindex: true as const } : {}),
      position,
    });
    for (const source of context.sourcesByRoute.get(node.route) ?? []) context.destinations.documents.set(source, id);
    built.pages.push({ id, source: filePath, plannedPath: node.wantedRoute });
    context.write.push(async () => {
      const linked = rewriteMintlifyInternalLinks(converted.content, path, context.routes, {
        languageCode: context.base.languageCode,
        sourceUrl: context.input.sourceUrl,
        appOrigins: ['https://nibleaf.com', new URL(process.env.APP_URL ?? 'http://localhost:4310').origin],
        onUnresolved: (reference) => {
          summary.fidelityIssues ??= [];
          summary.fidelityIssues.push({ kind: 'link', page: path, reference });
          built.links.push({ page: filePath, reference });
        },
      });
      const spaceLinks = findGitBookSpaceLinks(linked);
      if (spaceLinks.length > 0) {
        summary.warnings.push(
          `Page "${path}" links to another GitBook space (${spaceLinks.length} link${spaceLinks.length === 1 ? '' : 's'}) — kept as-is, point ${spaceLinks.length === 1 ? 'it' : 'them'} at the published page: ${spaceLinks.slice(0, 3).join(', ')}.`,
        );
      }
      const images = rewriteGitBookImages(linked, filePath, blobs, root, space.rawUrl);
      built.missingImages.push(...images.missing.map((reference) => ({ page: filePath, reference })));
      if (images.missing.length > 0) {
        summary.warnings.push(
          `Page "${path}" references ${images.missing.length} image${images.missing.length === 1 ? '' : 's'} not found in the repository: ${images.missing.slice(0, 3).join(', ')}.`,
        );
      }
      await store.write(id, await context.assets.rewrite(images.content));
    });
    summary[outcome === 'imported' ? 'imported' : 'updated']++;
    await importNodes(children, id, context, limited);
  }
};
