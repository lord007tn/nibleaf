import { isDeepStrictEqual } from 'node:util';
import { type Prisma, prisma } from '@nibleaf/database';
import type { Locale } from '@nibleaf/i18n/locales';
import { settings_import_mintlify_dashboard as dashboardMessage } from '@nibleaf/i18n/messages/settings_import_mintlify_dashboard';
import { settings_import_mintlify_keptdefault } from '@nibleaf/i18n/messages/settings_import_mintlify_keptdefault';
import { settings_import_mintlify_languages as languagesMessage } from '@nibleaf/i18n/messages/settings_import_mintlify_languages';
import { settings_import_mintlify_redirects as redirectsMessage } from '@nibleaf/i18n/messages/settings_import_mintlify_redirects';
import { settings_import_mintlify_replaced as replacedMessage } from '@nibleaf/i18n/messages/settings_import_mintlify_replaced';
import { settings_import_mintlify_versions as versionsMessage } from '@nibleaf/i18n/messages/settings_import_mintlify_versions';
import { slugify } from '@nibleaf/shared';
import type { MintlifyImportBody, ProjectConfig } from '@nibleaf/validators';
import { badRequest, ImportError } from '@/errors';
import { importDocumentSchema } from '@/validators/importers';
import {
  captureImportDraft,
  createImportReplacementBranch,
  createImportVersionBranch,
  getDefaultBranch,
  mergeBranch,
  promoteImportReplacementBranch,
} from '../branches';
import { draftChanged, importTransactionFailure } from '../import-draft';
import { createImportHistory, importHistoryWarnings } from '../import-overwrite';
import { discardImportStaging } from '../import-staging';
import { createLanguage, updateLanguage } from '../languages';
import { assertProjectInOrg } from '../projects';
import { deriveTitle, MAX_IMPORT_FILES, stableHash } from './content';
import { type ImportDestinations, ImportFinalPaths } from './final-paths';
import { RemoteAssetMigrator } from './ghost-assets';
import { getGitHubDefaultBranch, getGitHubSnapshot, getGitHubTextFile, githubRawUrl } from './github';
import { cleanUpImport } from './import-failure';
import { ignoredMintlifyFiles, MAX_MINTIGNORE_BYTES, mintignoreLimit } from './mintignore';
import { MintlifyAccess } from './mintlify-access';
import { isIgnoredMintlifyImage, resolveMintlifyConfigAsset, rewriteMintlifyAssetReferences } from './mintlify-assets';
import { buildMintlifyRouteMap, mintlifyInternalLinkTargets, normalizedSourcePath, rewriteMintlifyInternalLinks } from './mintlify-links';
import {
  findMintlifyConfigPath,
  hasMintlifyPublicGroup,
  type MintlifyLanguageNavigation,
  mapMintlifyConfig,
  mergeConfigPreservingExisting,
  type NavNode,
  parseMintlifyLanguages,
  parseMintlifyNavigation,
  partitionMintlifyVersions,
} from './mintlify-mapping';
import { normalizeMintlifyMdx } from './mintlify-mdx';
import { resolveMintlifyReferences } from './mintlify-references';
import {
  defaultImportTarget,
  ensureGroupPage,
  type ImportTarget,
  removeImportPlaceholders,
  reserveImportPage,
  writeImportPageContent,
} from './persistence';
import { importLocation, importName, importTitle, repositoryFileDetails, repositoryFileName } from './repository-file';
import { emptySummary, type ImporterSource, type ImportSummary, importResult, startImportProgress } from './types';

/**
 * Mintlify importer: pull a public GitHub docs repo (docs.json 2024+ schema or
 * legacy mint.json) into pages — navigation groups become GROUP pages in nav
 * order, each referenced MDX page is imported as-is (frontmatter stripped into
 * title/description/icon), and the site chrome fills in any EMPTY project
 * config keys (existing settings are never clobbered).
 */
export const mintlifyImporter: ImporterSource<MintlifyImportBody> = {
  id: 'mintlify',

  async run({ organizationId, projectId, userId, locale, input, signal, progress = startImportProgress() }): Promise<ImportSummary> {
    await assertProjectInOrg(organizationId, projectId);
    const [draft, initialLanguages] = await Promise.all([captureImportDraft(projectId), languageSnapshot(prisma, projectId)]);
    // Read settings after the fingerprint: a change during this read or the
    // download must invalidate promotion rather than restore stale settings.
    const project = await assertProjectInOrg(organizationId, projectId);

    progress.stage = 'source';
    const [owner, name] = input.repo.split('/');
    if (!owner || !name) {
      throw badRequest('Use the form owner/repo.');
    }
    const ref = input.branch?.trim() || (await getGitHubDefaultBranch(owner, name));
    const { revision: branch, files: tree } = await getGitHubSnapshot(owner, name, ref);
    const blobs = new Set(tree.filter((item) => item.type === 'blob').map((item) => item.path));
    const textCache = new Map<string, Promise<string | null>>();
    const fetchText = (filePath: string, signal?: AbortSignal) => getGitHubTextFile(owner, name, branch, filePath, undefined, signal);
    const loadText = (filePath: string) => {
      const cached = textCache.get(filePath);
      if (cached) return cached;
      const pending = fetchText(filePath);
      textCache.set(filePath, pending);
      return pending;
    };

    const configPath = findMintlifyConfigPath([...blobs]);
    if (!configPath) {
      throw badRequest('No docs.json or mint.json found — is this a Mintlify docs repository?', { reason: 'mintlify_config_missing' });
    }
    const requiredFile = async (path: string, maxBytes?: number) => {
      const raw = maxBytes ? await getGitHubTextFile(owner, name, branch, path, maxBytes) : await loadText(path);
      if (raw !== null) return raw;
      const configName = repositoryFileName(path, 'the configuration file');
      throw new ImportError({
        code: 'import:incomplete',
        message: `Could not download ${configName} from the repository.`,
        details: repositoryFileDetails(path),
      });
    };
    const baseDir = configPath.slice(0, configPath.lastIndexOf('/') + 1);
    const exclusions = `${baseDir}.mintignore`;
    let ignored = new Set<string>();
    if (blobs.has(exclusions)) {
      const text = await requiredFile(exclusions, MAX_MINTIGNORE_BYTES).catch((error: unknown) => {
        if (error instanceof ImportError && error.code === 'import:limit') throw mintignoreLimit();
        throw error;
      });
      ignored = await ignoredMintlifyFiles(text, blobs, baseDir);
      for (const file of ignored) blobs.delete(file);
    }
    const configName = repositoryFileName(configPath, 'the configuration file');
    const rawConfig = await requiredFile(configPath);
    let parsedConfig: unknown;
    try {
      parsedConfig = JSON.parse(rawConfig);
    } catch (error) {
      throw new ImportError({
        code: 'import:invalid_document',
        message: `Could not parse ${configName} — it is not valid JSON.`,
        details: { reason: 'invalid_json', ...repositoryFileDetails(configPath) },
        cause: error,
      });
    }
    const resolvedConfig = await resolveMintlifyReferences(parsedConfig, configPath, blobs, loadText);
    const checkedConfig = importDocumentSchema.safeParse(resolvedConfig);
    if (!checkedConfig.success) {
      throw new ImportError({ code: 'import:invalid_document', message: `${configName} must contain a JSON object.` });
    }
    const config = checkedConfig.data;
    progress.stage = 'pages';

    const replacementBranch = await createImportReplacementBranch(projectId, 'mintlify', input.replaceExisting !== true);
    const staged = new Map<string, string>();
    const temporaryIds: string[] = [];
    try {
      const summary = emptySummary();
      summary.warnings.push(dashboardMessage({}, { locale }));
      if (Array.isArray(config.redirects) && config.redirects.length) {
        summary.warnings.push(redirectsMessage({ count: config.redirects.length, file: configName }, { locale }));
      }
      const currentTarget = await defaultImportTarget(projectId);
      const defaultLanguage = await prisma.language.findUniqueOrThrow({ where: { id: currentTarget.languageId }, select: { code: true } });
      const languageResult = parseMintlifyLanguages(config);
      const access = new MintlifyAccess(loadText, hasMintlifyPublicGroup(config.navigation));
      const repository = {
        owner,
        name,
        branch,
        ref,
        access,
        ignored,
        sourceUrl: input.sourceUrl,
        defaultLanguageCode: defaultLanguage.code,
        configuredLanguages: languageResult.languages.map(({ code }) => code),
        appOrigins: ['https://nibleaf.com', new URL(process.env.APP_URL ?? 'http://localhost:4310').origin],
      };
      const defaultTarget = { ...currentTarget, branchId: replacementBranch.id };
      const assets = new RemoteAssetMigrator(projectId, 'mintlify');
      const history = createImportHistory(userId);
      const state: ImportState = {
        locale,
        reserve: [],
        pages: 0,
        versions: new Set(),
        staged,
        temporaryIds,
        languages: new Map(),
        existingVersions: new Map(),
        writesMain: false,
        paths: new ImportFinalPaths(),
        routes: new Map(),
        prepare: [],
        write: [],
      };
      summary.warnings.push(...languageResult.warnings);
      let chromeNodes: NavNode[];

      if (languageResult.languages.length > 0) {
        chromeNodes = languageResult.languages.find((language) => language.isDefault)?.nodes ?? languageResult.languages[0]?.nodes ?? [];
        const orderedLanguages = languageResult.languages
          .map((language, position) => ({ language, position }))
          .sort((left, right) => Number(right.language.isDefault) - Number(left.language.isDefault));
        const resolvedLanguages: Array<{ language: MintlifyLanguageNavigation; target: ImportTarget }> = [];
        for (const { language, position } of orderedLanguages) {
          const existing = initialLanguages.byCode.get(language.code.toLowerCase());
          const languageCode = existing?.code ?? language.code;
          state.languages.set(languageCode, { existing, language, position, moves: new Map() });
          const target = { ...defaultTarget, languageId: existing?.id ?? defaultTarget.languageId, languageCode };
          resolvedLanguages.push({ language: { ...language, code: target.languageCode }, target });
        }
        const resolvedNavigation = resolvedLanguages.map(({ language }) => language);
        const current = resolvedNavigation.find((language) => language.isDefault);
        if (current)
          summary.warnings.push(
            languagesMessage({ languages: [...state.languages.keys()].map(importName).join(', '), current: importName(current.code) }, { locale }),
          );
        for (const { language, target } of resolvedLanguages) {
          await importNavigation(
            language.nodes,
            target,
            language.code,
            input.replaceExisting !== true,
            repository,
            baseDir,
            blobs,
            assets,
            summary,
            state,
            resolvedNavigation,
          );
        }
      } else {
        const { nodes, warnings: navWarnings } = parseMintlifyNavigation(config);
        summary.warnings.push(...navWarnings);
        if (nodes.length === 0) {
          throw badRequest(`${configName} has an empty navigation — nothing to import.`, { reason: 'no_pages' });
        }
        chromeNodes = nodes;
        await importNavigation(nodes, defaultTarget, undefined, input.replaceExisting !== true, repository, baseDir, blobs, assets, summary, state);
      }
      // A setting on the last page can change the default for the whole site.
      await access.detectSignIn((path) => pageFile(baseDir, path, blobs), blobs, baseDir, fetchText);
      for (const reserve of state.reserve) await reserve();
      summary.warnings.unshift(...access.warnings());
      await state.paths.resolve();
      for (const prepare of state.prepare) prepare();
      for (const write of state.write) await write();
      if (state.versions.size > 0) {
        summary.warnings.push(versionsMessage({ versions: [...state.versions].map(importTitle).join(', ') }, { locale }));
      }
      summary.assetsImported = assets.migrated;
      summary.assetsSkipped = assets.skipped;
      if (assets.skipped > 0) {
        const reasons = assets.failureReasons();
        summary.warnings.push(
          `${assets.skipped} Mintlify image(s) could not be copied into project storage${reasons ? ` (${reasons})` : ''}. Their source references were preserved.`,
        );
      }

      // Site chrome → project config, but only into keys that are currently empty.
      const rawRepoUrl = (path: string) => githubRawUrl(owner, name, branch, path);
      const { config: patch, warnings: configWarnings } = mapMintlifyConfig(config, chromeNodes, {
        resolveRepoAsset: (path) => resolveMintlifyConfigAsset(path, configPath, blobs, rawRepoUrl),
      });
      summary.warnings.push(...configWarnings);
      let replacementConfig: Prisma.InputJsonValue | undefined;
      if (Object.keys(patch).length > 0) {
        const existing = (project.config as ProjectConfig | null) ?? {};
        const { merged, set, kept } = mergeConfigPreservingExisting(existing, patch);
        if (set.length > 0) {
          replacementConfig = merged as Prisma.InputJsonValue;
          summary.warnings.push(`Applied site settings from ${configName}: ${set.join(', ')}.`);
        }
        if (kept.length > 0) {
          summary.warnings.push(`Kept your existing settings for: ${kept.join(', ')}.`);
        }
      }

      signal?.throwIfAborted();
      progress.stage = 'promote';
      await promoteImportReplacementBranch(
        projectId,
        replacementBranch.id,
        replacementConfig,
        draft,
        input.replaceExisting !== true,
        undefined,
        history,
        staged,
        {
          temporaryIds,
          skipMain: !state.writesMain,
          signal,
          apply: async (tx) => {
            signal?.throwIfAborted();
            await applyLanguages(tx, projectId, state, initialLanguages.defaultLanguage);
            for (const [name, { id, copy, draft }] of state.existingVersions) {
              await mergeBranch(projectId, copy, {}, { expectedDraft: draft, history, into: { tx, id, name } });
            }
          },
        },
      );
      if (history.trashed !== undefined) summary.trashed = history.trashed;
      summary.warnings.push(...importHistoryWarnings(history));
      if (input.replaceExisting && state.writesMain) summary.warnings.push(replacedMessage({}, { locale }));

      return importResult(summary);
    } catch (error) {
      await cleanUpImport({ projectId, importer: 'mintlify', progress }, 1 + staged.size + temporaryIds.length, () =>
        discardImportStaging(projectId, replacementBranch.id, [...staged.values(), ...temporaryIds]),
      );
      return importTransactionFailure(error);
    }
  },
};

const ensureVersionTarget = async (
  target: ImportTarget,
  version: { name: string; isDefault: boolean },
  current: string,
  state: ImportState,
): Promise<ImportTarget> => {
  const { projectId } = target;
  const { name } = version;
  const planned = state.staged.get(name) ?? state.existingVersions.get(name)?.copy;
  if (planned) return { ...target, branchId: planned };
  if (name === current || name === state.defaultName) return target;

  const existing = await prisma.branch.findFirst({ where: { projectId, name, importStagingAt: null }, select: { id: true } });
  if (!existing && version.isDefault && !state.defaultName) {
    state.defaultName = name;
    return target;
  }
  const draft = existing ? await captureImportDraft(projectId, existing.id) : undefined;
  const { id: copy } = await createImportVersionBranch(projectId, target.branchId, 'mintlify', existing?.id);
  if (existing && draft !== undefined) {
    state.temporaryIds.push(copy);
    state.existingVersions.set(name, { id: existing.id, copy, draft });
  } else {
    state.staged.set(name, copy);
  }
  return { ...target, branchId: copy };
};

const importNavigation = async (
  sourceNodes: readonly NavNode[],
  defaultTarget: ImportTarget,
  languageCode: string | undefined,
  includeLinkedPages: boolean,
  repository: RepoRef,
  baseDir: string,
  blobs: ReadonlySet<string>,
  assets: RemoteAssetMigrator,
  summary: ImportSummary,
  state: ImportState,
  languageNavigation: readonly MintlifyLanguageNavigation[] = [],
) => {
  repository.access.navigation(sourceNodes, { hidden: languageNavigation.find((language) => language.code === languageCode)?.enabled === false });
  const { unversioned, versions } = partitionMintlifyVersions(sourceNodes);
  const partitions: Array<{ nodes: NavNode[]; target: ImportTarget }> = [];
  if (versions.length === 0) partitions.push({ nodes: unversioned, target: defaultTarget });
  else {
    // Reserve the site's default name even when a different source version is first.
    if (!state.siteDefault) {
      const { name } = await getDefaultBranch(defaultTarget.projectId);
      state.siteDefault = name;
      if (
        versions.some((version) => version.name === name) ||
        languageNavigation.some(({ nodes }) => partitionMintlifyVersions(nodes).versions.some((version) => version.name === name))
      )
        state.defaultName = name;
    }
    const current = state.siteDefault;
    for (const version of versions.sort((left, right) => Number(right.isDefault) - Number(left.isDefault))) {
      state.versions.add(version.name);
      const target = await ensureVersionTarget(defaultTarget, version, current, state);
      if (version.isDefault && (version.name === current || target.branchId !== defaultTarget.branchId)) {
        summary.warnings.push(
          settings_import_mintlify_keptdefault({ version: importTitle(version.name), current: importTitle(current) }, { locale: state.locale }),
        );
      }
      partitions.push({ nodes: version.isDefault ? [...unversioned, ...version.nodes] : version.nodes, target });
    }
  }
  for (const partition of partitions) {
    if (includeLinkedPages) await addLinkedPages(partition.nodes, languageCode, repository, baseDir, blobs, summary);
    const versionKey = partition.target.branchId;
    if (versionKey === defaultTarget.branchId) state.writesMain = true;
    const pending = languageCode ? state.languages.get(languageCode) : undefined;
    if (pending && !pending.existing) {
      // Pages need a language FK. Isolate each new language/version pair in
      // its own empty branch until both the language and its pages can land.
      const staging = await createImportVersionBranch(defaultTarget.projectId, defaultTarget.branchId, 'mintlify');
      state.temporaryIds.push(staging.id);
      pending.moves.set(staging.id, versionKey);
      partition.target = { ...partition.target, branchId: staging.id };
    }
    const removedPlaceholders = await removeImportPlaceholders(partition.target);
    if (removedPlaceholders > 0) {
      summary.warnings.push(
        `Removed ${removedPlaceholders} untouched starter placeholder page${removedPlaceholders === 1 ? '' : 's'}${languageCode ? ` from ${importName(languageCode)}` : ''}.`,
      );
    }
    const currentRoutes = new Map(buildMintlifyRouteMap(partition.nodes));
    const destinations = state.paths.add(partition.target, currentRoutes);
    let languageRoutes = state.routes.get(versionKey);
    if (!languageRoutes) {
      languageRoutes = new Map();
      state.routes.set(versionKey, languageRoutes);
    }
    languageRoutes.set((languageCode ?? repository.defaultLanguageCode).toLowerCase(), currentRoutes);
    const routeMap = new Map<string, string>();
    state.prepare.push(() => {
      for (const language of languageNavigation) {
        if (language.code.toLowerCase() === languageCode?.toLowerCase()) continue;
        for (const [source, destination] of languageRoutes.get(language.code.toLowerCase()) ?? []) {
          routeMap.set(source, `${destination}?lang=${encodeURIComponent(language.code)}`);
        }
      }
      for (const [source, destination] of currentRoutes) routeMap.set(source, destination);
    });
    state.reserve.push(() =>
      importNodes(
        partition.nodes,
        null,
        repository,
        baseDir,
        blobs,
        partition.target,
        assets,
        routeMap,
        summary,
        state,
        languageCode,
        languageRoutes,
        destinations,
        '',
      ),
    );
  }
};

const languageSnapshot = async (db: Prisma.TransactionClient, projectId: string) => {
  const rows = await db.language.findMany({
    where: { projectId },
    select: {
      id: true,
      code: true,
      isDefault: true,
      updatedAt: true,
      projectTranslations: { where: { projectId }, select: { id: true, updatedAt: true, name: true, description: true } },
    },
  });
  return { defaultLanguage: rows.find((row) => row.isDefault), byCode: new Map(rows.map((row) => [row.code.toLowerCase(), row])) };
};

type LanguageRow = Awaited<ReturnType<typeof languageSnapshot>>['defaultLanguage'];

interface LanguagePlan {
  language: MintlifyLanguageNavigation;
  position: number;
  existing: LanguageRow;
  moves: Map<string, string>;
}

const applyLanguages = async (tx: Prisma.TransactionClient, projectId: string, state: ImportState, previousDefault: LanguageRow) => {
  // A default switch also writes the old default, even if the source omits it.
  const current = await languageSnapshot(tx, projectId);
  if (!isDeepStrictEqual(current.defaultLanguage, previousDefault)) throw draftChanged();
  for (const [code, { existing }] of state.languages) {
    if (!isDeepStrictEqual(current.byCode.get(code.toLowerCase()), existing)) throw draftChanged();
  }
  for (const { existing, language, position, moves } of state.languages.values()) {
    const body = {
      label: language.label,
      direction: language.direction,
      position,
      enabled: language.isDefault || language.enabled,
      ...(language.isDefault ? { isDefault: true } : {}),
    };
    const saved =
      existing ??
      (await createLanguage(projectId, { code: language.code, label: language.label, direction: language.direction, enabled: body.enabled }, tx));
    await updateLanguage(projectId, saved.id, { ...body, config: language.config, translation: language.translation }, tx);
    for (const [id, branchId] of moves) {
      await tx.page.updateMany({ where: { projectId, branchId: id }, data: { languageId: saved.id, branchId } });
      await tx.branch.delete({ where: { projectId, id, importStagingAt: { not: null } } });
    }
  }
};

interface ImportState {
  locale?: Locale;
  languages: Map<string, LanguagePlan>;
  temporaryIds: string[];
  reserve: Array<() => Promise<void>>;
  pages: number;
  versions: Set<string>;
  /** The versions this import adds: the source's name and the staging version that gets it at the end. */
  staged: Map<string, string>;
  /** What the source calls the version that goes to main. */
  defaultName?: string;
  siteDefault?: string;
  writesMain: boolean;
  existingVersions: Map<string, { id: string; copy: string; draft: string }>;
  paths: ImportFinalPaths;
  routes: Map<string, Map<string, ReadonlyMap<string, string>>>;
  prepare: Array<() => void>;
  write: Array<() => Promise<void>>;
}

interface RepoRef {
  ref: string;
  ignored: ReadonlySet<string>;
  configuredLanguages: readonly string[];
  appOrigins: readonly string[];
  defaultLanguageCode: string;
  sourceUrl?: string;
  owner: string;
  name: string;
  branch: string;
  access: MintlifyAccess;
}

const stripLanguagePrefix = (path: string, languageCode: string): string => {
  const prefix = `${languageCode.toLowerCase()}/`;
  return path.toLowerCase().startsWith(prefix) ? path.slice(prefix.length) : path;
};

const pageFile = (baseDir: string, path: string, blobs: ReadonlySet<string>) => {
  const candidates = [`${baseDir}${path}.mdx`, `${baseDir}${path}.md`];
  return candidates.find((candidate) => blobs.has(candidate));
};

const navPagePaths = (nodes: readonly NavNode[]): Set<string> => {
  const paths = new Set<string>();
  const visit = (items: readonly NavNode[]) => {
    for (const node of items) {
      if (node.kind === 'page') paths.add(node.path.replace(/^\/+|\/+$/g, '').replace(/\.(?:md|mdx)$/i, ''));
      else visit(node.children);
    }
  };
  visit(nodes);
  return paths;
};

const addLinkedPages = async (
  nodes: NavNode[],
  languageCode: string | undefined,
  repo: RepoRef,
  baseDir: string,
  blobs: ReadonlySet<string>,
  summary: ImportSummary,
): Promise<void> => {
  const linkedPages = await discoverLinkedPages(nodes, repo, baseDir, blobs, languageCode);
  if (linkedPages.length === 0) return;
  const children: NavNode[] = linkedPages.map((path) => ({ kind: 'page', path }));
  repo.access.navigation(children);
  nodes.push({
    kind: 'group',
    title: siteT(languageCode)('importAdditionalPages'),
    origin: 'group',
    children,
  });
  summary.warnings.push(
    `Imported ${linkedPages.length} linked page${linkedPages.length === 1 ? ' that was' : 's that were'} not listed in ${languageCode ? `${importName(languageCode)} ` : ''}Mintlify navigation.`,
  );
};

/** Mintlify allows linked pages to remain outside navigation. Follow internal
 * links recursively and add only real repo pages, keeping partials/assets out. */
const discoverLinkedPages = async (
  nodes: readonly NavNode[],
  repo: RepoRef,
  baseDir: string,
  blobs: ReadonlySet<string>,
  languageCode?: string,
): Promise<string[]> => {
  const known = navPagePaths(nodes);
  const queue = [...known];
  const additional: string[] = [];
  const routes = buildMintlifyRouteMap(nodes);
  const currentLanguage = languageCode ?? repo.defaultLanguageCode;
  for (let index = 0; index < queue.length && known.size < MAX_IMPORT_FILES; index++) {
    const sourcePath = queue[index];
    if (!sourcePath) continue;
    const filePath = pageFile(baseDir, sourcePath, blobs);
    if (!filePath) continue;
    const page = await repo.access.page(filePath);
    if (!page) continue;
    const { body } = page;
    for (const target of mintlifyInternalLinkTargets(
      body,
      sourcePath,
      repo.sourceUrl,
      repo.appOrigins,
      currentLanguage,
      repo.configuredLanguages,
      routes,
    )) {
      if (known.has(target)) continue;
      const targetFile = pageFile(baseDir, target, blobs);
      if (!targetFile) continue;
      const targetLanguage = (await repo.access.page(targetFile))?.meta.lang;
      // A translation link is not an instruction to copy that page into this
      // language. Explicit navigation remains authoritative in importNodes.
      if (targetLanguage && targetLanguage.toLowerCase() !== currentLanguage.toLowerCase()) continue;
      known.add(target);
      additional.push(target);
      queue.push(target);
    }
  }
  return additional;
};

/** Depth-first import of the nav tree; the array index is the sibling position. */
const importNodes = async (
  nodes: NavNode[],
  parentId: string | null,
  repo: RepoRef,
  baseDir: string,
  blobs: ReadonlySet<string>,
  target: ImportTarget,
  assets: RemoteAssetMigrator,
  routeMap: ReadonlyMap<string, string>,
  summary: ImportSummary,
  state: ImportState,
  languageCode: string | undefined,
  languageRoutes: ReadonlyMap<string, ReadonlyMap<string, string>>,
  destinations: ImportDestinations,
  parentRoute: string,
): Promise<void> => {
  // Slug ledger (slug → nav path) for THIS parent's children; a fresh map per
  // invocation gives per-parent scoping through the recursion. Two sibling nav
  // paths sharing a basename (sdk/overview vs api/overview) would otherwise
  // upsert into one page — the later one deterministically takes its full-path
  // slug instead, so re-imports land on the same pages every time.
  const usedSlugs = new Map<string, string>();
  for (const [position, node] of nodes.entries()) {
    // The cap bounds every CREATED node — groups included — so a hostile or
    // enormous nav tree can't fan out unbounded GROUP rows either.
    if (state.pages >= MAX_IMPORT_FILES) {
      throw new ImportError({
        code: 'import:limit',
        message: `Mintlify import exceeds ${MAX_IMPORT_FILES} navigation entries; the draft was preserved.`,
        details: { limit: MAX_IMPORT_FILES },
      });
    }

    if (node.kind === 'group') {
      let groupSlug = slugify(node.slug ?? node.title);
      if (!groupSlug) {
        groupSlug = `group-${stableHash(node.title)}`;
        summary.warnings.push(`Group "${importTitle(node.title)}" has no Latin characters to build a slug from — imported as "${groupSlug}".`);
      }
      state.pages++;
      const groupId = await ensureGroupPage(target, {
        parentId,
        title: node.title.slice(0, 200),
        slug: groupSlug,
        ...(node.icon ? { icon: node.icon.slice(0, 64) } : {}),
        position,
      });
      const groupRoute = `${parentRoute}/${groupSlug}`;
      destinations.groups.set(groupRoute.slice(1), groupId);
      await importNodes(
        node.children,
        groupId,
        repo,
        baseDir,
        blobs,
        target,
        assets,
        routeMap,
        summary,
        state,
        languageCode,
        languageRoutes,
        destinations,
        groupRoute,
      );
      continue;
    }

    const filePath = pageFile(baseDir, node.path, blobs);
    if (!filePath) {
      throw new ImportError({
        code: 'import:incomplete',
        message: 'A Mintlify navigation page is missing; the draft was preserved. Check the navigation path and try again.',
        details: { ...repositoryFileDetails(node.path), ...(pageFile(baseDir, node.path, repo.ignored) ? { sourceFile: '.mintignore' } : {}) },
      });
    }
    const page = await repo.access.page(filePath);
    if (!page) {
      throw new ImportError({
        code: 'import:incomplete',
        message: 'A Mintlify page could not be downloaded; the draft was preserved. Try again.',
        details: repositoryFileDetails(filePath),
      });
    }
    state.pages++;

    // MDX imports as-is (the editor/renderer handles Mintlify-style components);
    // only the frontmatter is stripped into title/description/icon.
    const { meta, body, data, unreadable } = page;
    if (languageCode && meta.lang && meta.lang.toLowerCase() !== languageCode.toLowerCase()) {
      summary.warnings.push(
        `Page "${importName(node.path)}" declares lang "${importName(meta.lang)}" but is navigated under "${importName(languageCode)}".`,
      );
    }
    const fileBase = node.path.split('/').filter(Boolean).pop() ?? 'page';
    let slug = slugify(fileBase);
    if (!slug) {
      slug = `page-${stableHash(node.path)}`;
      summary.warnings.push(`Page "${importName(node.path)}" has no Latin characters to build a slug from — imported as "${importName(slug)}".`);
    }
    const claimedBy = usedSlugs.get(slug);
    if (claimedBy !== undefined && claimedBy !== node.path) {
      const fullPathSlug = slugify(node.path.split('/').filter(Boolean).join('-')) || `page-${stableHash(node.path)}`;
      summary.warnings.push(
        `Pages "${importName(claimedBy)}" and "${importName(node.path)}" share the slug "${importName(slug)}" — "${importName(node.path)}" was imported as "${importName(fullPathSlug)}".`,
      );
      slug = fullPathSlug;
    }
    usedSlugs.set(slug, node.path);
    const { outcome, id } = await reserveImportPage(target, {
      ...repo.access.fields(node.path, filePath, data),
      parentId,
      slug,
      title: (node.title ?? deriveTitle(meta, body, fileBase)).slice(0, 200),
      ...(meta.description ? { description: meta.description.slice(0, 500) } : {}),
      ...(node.icon || meta.icon ? { icon: (node.icon ?? meta.icon)?.slice(0, 64) } : {}),
      ...(node.tag || meta.tag
        ? {
            config: {
              tag: (node.tag ?? meta.tag)?.slice(0, 20),
              tags: [(node.tag ?? meta.tag)?.slice(0, 40)].filter((tag): tag is string => Boolean(tag)),
            },
          }
        : {}),
      ...(languageCode
        ? {
            translationKey: (meta.translation_key || stripLanguagePrefix(node.path, languageCode)).slice(0, 120),
          }
        : {}),
      position,
    });
    destinations.documents.set(normalizedSourcePath(node.path), id);
    state.write.push(async () => {
      if (unreadable !== undefined) return writeImportPageContent(target, id, unreadable);
      const linkedBody = rewriteMintlifyInternalLinks(body, node.path, routeMap, {
        languageCode: languageCode ?? repo.defaultLanguageCode,
        languageRoutes,
        sourceUrl: repo.sourceUrl,
        appOrigins: repo.appOrigins,
        onUnresolved: (reference) => {
          summary.fidelityIssues ??= [];
          summary.fidelityIssues.push({ kind: 'link', page: node.path, reference });
        },
      });
      const assetReferences = rewriteMintlifyAssetReferences(
        linkedBody,
        filePath,
        blobs,
        (path) => githubRawUrl(repo.owner, repo.name, repo.branch, path),
        baseDir,
      );
      if (assetReferences.missing.length > 0) {
        summary.warnings.push(
          `Page "${importName(node.path)}" references ${assetReferences.missing.length} image${assetReferences.missing.length === 1 ? '' : 's'} not found in the repository: ${assetReferences.missing.slice(0, 3).map(importLocation).join(', ')}.`,
        );
      }
      const content = normalizeMintlifyMdx(
        await assets.rewrite(assetReferences.content, (source) => !isIgnoredMintlifyImage(source, repo)),
        (reference) => {
          summary.fidelityIssues ??= [];
          summary.fidelityIssues.push({ kind: 'embed', page: node.path, reference });
        },
      );
      await writeImportPageContent(target, id, content);
    });
    summary[outcome === 'imported' ? 'imported' : 'updated']++;
  }
};

import { siteT } from '@nibleaf/i18n/site';
