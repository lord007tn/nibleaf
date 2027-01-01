import { isDeepStrictEqual } from 'node:util';
import { prisma } from '@nibleaf/database';
import {
  IMPORT_REHEARSAL_LIST_LIMIT,
  type ImportRehearsal,
  type ImportRehearsalBlock,
  type ImportRehearsalBlocker,
  type ImportRehearsalList,
  type ImportRehearsalPageChange,
} from '@nibleaf/shared/import-rehearsal';
import { readerHeadings } from '@nibleaf/shared/reader-headings';
import { readerRenderMode } from '@nibleaf/shared/reader-render-mode';
import { isPageTranslation } from '@nibleaf/shared/site';
import type { GitbookRehearsalBody } from '@nibleaf/validators';
import { HAS_ATTACHMENTS } from '../import-draft';
import { takesHiddenAddress } from '../import-overwrite';
import { RehearsalAssetMigrator, remoteImageSources } from './ghost-assets';
import { buildGitBookPages, type GitBookSpace, hasRedirects, importOptions, loadGitBookSpace, namedFile, readImportBase } from './gitbook';
import { GitBookImportBudget } from './gitbook-budget';
import { gitBookMarkdownFiles, planGitBookRedirects } from './gitbook-mapping';
import { safeDecodeUri } from './gitbook-markdown';
import { decodeImportEntities } from './import-fidelity';
import { protectImportCode } from './import-markdown-code';
import { htmlImageReferences, markdownLinkDefinitions, markdownReferences, replaceImportReferences } from './import-references';
import { createRehearsalStore, type RehearsalRow } from './import-store';
import { importLocation, importName, importRelativePath, importTitle } from './repository-file';
import { emptySummary } from './types';

const blockName = (kind: ImportRehearsalBlock['kind'], name: string) => {
  if (kind === 'embed') return importLocation(name);
  if (kind === 'openapi' || kind === 'unsupported') return importTitle(name);
  return namedFile(name);
};

const PRIORITY_BLOCKS: ReadonlyArray<ImportRehearsalBlock['kind']> = [
  'page_condition',
  'unreadable_settings',
  'parent_condition',
  'limited_include',
  'condition',
  'unreadable_condition',
  'unclosed',
  'unmatched',
  'no_index',
  'metadata',
  'images',
  'variables',
];

/** Text with every image address blanked: a new commit gives a repository image a new address even when the file is the same. */
const withoutImageAddresses = (content: string): string => {
  const code = protectImportCode(content);
  const blank = (source: string, references: ReturnType<typeof markdownReferences>) => replaceImportReferences(source, references, () => '-');
  const markdown = blank(
    code.content,
    markdownReferences(code.content).filter((reference) => reference.image),
  );
  return code.restore(blank(markdown, htmlImageReferences(markdown)));
};

const changesBetween = (before: RehearsalRow, after: RehearsalRow): ImportRehearsalPageChange[] => {
  const details = ({ description, icon, hidden, config }: RehearsalRow) => ({
    description,
    icon,
    hidden,
    // As it is stored: JSON has no undefined, and no settings is null.
    config: JSON.parse(JSON.stringify(config ?? null)) as unknown,
  });
  const changes: ImportRehearsalPageChange[] = [];
  if (before.title !== after.title) changes.push('title');
  if (before.content !== after.content) {
    changes.push(withoutImageAddresses(before.content) === withoutImageAddresses(after.content) ? 'images' : 'text');
  }
  if (!isDeepStrictEqual(details(before), details(after))) changes.push('details');
  if (before.position !== after.position) changes.push('order');
  return changes;
};

const internalLinks = (content: string): string[] => {
  const prose = protectImportCode(content).content;
  return [
    ...markdownReferences(prose)
      .filter((reference) => !reference.image)
      .map((reference) => reference.value),
    ...markdownLinkDefinitions(prose).flatMap(({ destination }) => (destination ? [destination.value] : [])),
    ...[...prose.matchAll(/\bhref\s*=\s*["']([^"']+)["']/gi)].map((match) => decodeImportEntities(match[1] ?? '')),
  ].filter((value) => value.startsWith('#') || /^\/(?!\/)/.test(value));
};

/** Heading ids of a page as the reader gives them; null when they can't all be known. */
const headingIds = (content: string): ReadonlySet<string> | null => {
  const { budget } = readerRenderMode(content);
  // A block over the reader's budget shows as plain text, and an authored id can be a link target too.
  if (budget.whole || budget.regions.length > 0 || /\bid\s*=/i.test(content)) return null;
  return new Set(readerHeadings(content).map((heading) => heading.id));
};

/** Links to a heading that its page won't have, within the imported pages. */
const brokenAnchors = async (pages: ReadonlyArray<{ source: string; row: RehearsalRow }>, budget: GitBookImportBudget) => {
  const byPath = new Map(pages.map(({ row }) => [row.path, row]));
  const headings = new Map<string, ReadonlySet<string> | null>();
  const broken: ImportRehearsal['anchors'] = [];
  for (const { source, row } of pages) {
    for (const link of new Set(internalLinks(row.content))) {
      const url = URL.canParse(link, 'https://import.invalid') ? new URL(link, 'https://import.invalid') : null;
      const fragment = safeDecodeUri(url?.hash.slice(1) ?? '');
      // `?lang=` asks for another language's page.
      if (!url || !fragment || url.searchParams.has('lang')) continue;
      const target = link.startsWith('#') ? row : byPath.get(safeDecodeUri(url.pathname).replace(/^\/+|\/+$/g, ''));
      if (!target) continue;
      let ids = headings.get(target.id);
      if (ids === undefined) {
        budget.check();
        // Parsing a page is synchronous: let other requests in between pages.
        await new Promise((resolve) => setImmediate(resolve));
        ids = headingIds(target.content);
        headings.set(target.id, ids);
      }
      if (ids && !ids.has(fragment)) {
        broken.push({
          page: importName(source),
          target: importName(target.path),
          fragment: /^[\p{L}\p{Nd}_-]{1,80}$/u.test(fragment) ? fragment : '…',
        });
      }
    }
  }
  return broken;
};

/** Everything on the site an import would touch, read after the draft's fingerprint. */
const readSite = async (projectId: string, branchId: string, languageId: string) => {
  const [rows, others, languages, saves, attached] = await Promise.all([
    prisma.page.findMany({
      where: { projectId, branchId, languageId },
      select: {
        id: true,
        parentId: true,
        kind: true,
        slug: true,
        path: true,
        title: true,
        description: true,
        icon: true,
        hidden: true,
        config: true,
        translationKey: true,
        position: true,
        content: true,
      },
    }),
    prisma.page.findMany({
      where: { projectId, branchId, languageId: { not: languageId }, kind: 'PAGE' },
      select: { id: true, languageId: true, path: true, title: true, translationKey: true },
      orderBy: { path: 'asc' },
    }),
    prisma.language.findMany({ where: { projectId }, select: { id: true, code: true, enabled: true }, orderBy: { createdAt: 'asc' } }),
    prisma.pageRevisionState.findMany({ where: { projectId, page: { branchId } }, select: { pageId: true, lastSavedAt: true } }),
    prisma.page.findMany({ where: { projectId, branchId, languageId, parentId: null, ...HAS_ATTACHMENTS }, select: { id: true } }),
  ]);
  const editedAt = new Map<string, Date>();
  for (const { pageId, lastSavedAt } of saves) {
    const known = editedAt.get(pageId);
    if (!known || known < lastSavedAt) editedAt.set(pageId, lastSavedAt);
  }
  return { rows, others, languages, attached: new Set(attached.map(({ id }) => id)), editedAt: (id: string) => editedAt.get(id)?.toISOString() };
};

const unlistedFiles = (space: GitBookSpace): string[] => {
  if (!space.labelsFromSummary) return [];
  const { root, summary } = space.config;
  const inSpace = (path: string) => (root ? `${root}/${path}` : path);
  return gitBookMarkdownFiles([...space.blobs], root, summary)
    .map(inSpace)
    .filter((path) => !space.wasRead(path));
};

/**
 * What a GitBook import would do to the site now. It downloads the repository
 * and converts it exactly as the import does (`buildGitBookPages`), into memory
 * instead of the import branch, then compares the result with the draft. It
 * writes nothing and never requests an image.
 */
export const rehearseGitBookImport = async ({
  organizationId,
  projectId,
  input,
}: {
  organizationId: string;
  projectId: string;
  input: GitbookRehearsalBody;
}): Promise<ImportRehearsal> => {
  const budget = new GitBookImportBudget();
  const base = await readImportBase(organizationId, projectId);
  const site = await readSite(projectId, base.target.branchId, base.target.languageId);
  const replaceExisting = input.replaceExisting === true;
  const blockers = new Map<string, ImportRehearsalBlocker>();
  const blocked = (blocker: ImportRehearsalBlocker) => {
    blockers.set(JSON.stringify(blocker), blocker);
  };
  const summary = emptySummary();
  const space = await loadGitBookSpace(input, budget, summary, { blocked });
  // A replacing import starts from an empty branch; any other one from a copy of the draft.
  const store = createRehearsalStore(replaceExisting ? [] : site.rows, site.attached);
  const assets = new RehearsalAssetMigrator(projectId, 'gitbook', undefined, () => budget.check());
  const built = await buildGitBookPages(space, { target: base.target, store, assets, base, input, budget, summary, blocked });
  if (replaceExisting) {
    // As the import does when it replaces the draft (`carryOverToReplacement`).
    for (const row of takesHiddenAddress(site.rows, [...store.pages.values()])) row.hidden = true;
  }
  for (const { id, source } of built.pages) if (store.tooLarge.has(id)) blocked({ kind: 'too_large', path: source });

  const unavailable = new Set([...blockers.values()].filter(({ kind }) => kind !== 'include').map(({ path }) => path));
  const imported = built.pages.flatMap((page) => {
    const row = store.pages.get(page.id);
    return row && !unavailable.has(page.source) ? [{ ...page, row }] : [];
  });
  const readable = imported.filter(({ unreadable }) => !unreadable);
  const key = replaceExisting ? (row: RehearsalRow) => row.path : (row: RehearsalRow) => row.id;
  const before = new Map(site.rows.filter((row) => row.kind === 'PAGE').map((row) => [key(row), row]));
  const pages = imported.map(({ source, plannedPath, row }): ImportRehearsal['pages'][number] => {
    const stored = before.get(key(row));
    const changes = stored ? changesBetween(stored, row) : [];
    const editedAt = stored && changes.some((change) => change !== 'order') ? site.editedAt(stored.id) : undefined;
    return {
      source: importName(source),
      title: importTitle(row.title),
      plannedPath: importLocation(plannedPath),
      path: importLocation(`/${row.path}`),
      status: !stored ? 'new' : changes.length > 0 ? 'changed' : 'identical',
      ...(changes.length > 0 ? { changes } : {}),
      ...(editedAt ? { editedAt } : {}),
    };
  });

  const kept = new Set([...store.pages.values()].filter((row) => row.kind === 'PAGE').map(key));
  const languageCode = new Map(site.languages.map((language) => [language.id, language.code]));
  // Replacing deletes the draft in every language, not only the one the pages go into.
  const removed = [...[...before.values()].filter((row) => !kept.has(key(row))), ...(replaceExisting ? site.others : [])];
  const attached = new Map(
    (
      await prisma.page.findMany({
        where: { projectId, id: { in: removed.map(({ id }) => id) } },
        select: { id: true, _count: { select: { comments: true, audienceGrants: true } } },
      })
    ).map(({ id, _count }) => [id, _count]),
  );

  const others = replaceExisting ? [] : site.others;
  const pagesIn = (languageId: string) => others.filter((page) => page.languageId === languageId);
  const translations = site.languages
    .filter((language) => language.enabled && language.id !== base.target.languageId)
    .map((language) => ({ code: language.code, pages: pagesIn(language.id) }));

  const repositoryFiles = space.rawUrl('');
  const truncated: Partial<Record<ImportRehearsalList, number>> = {};
  const capped = <T>(name: ImportRehearsalList, list: T[]): T[] => {
    if (list.length > IMPORT_REHEARSAL_LIST_LIMIT) truncated[name] = list.length;
    return list.slice(0, IMPORT_REHEARSAL_LIST_LIMIT);
  };
  // Keep visibility decisions and grouped omission counts even when individual changes are capped.
  const rank = (kind: ImportRehearsalBlock['kind']) => PRIORITY_BLOCKS.indexOf(kind);
  const priority = built.blocks.filter(({ kind }) => rank(kind) >= 0).sort((a, b) => rank(a.kind) - rank(b.kind));
  const ordinary = built.blocks.filter(({ kind }) => rank(kind) < 0);
  const blocks = [...priority, ...ordinary.slice(0, Math.max(0, IMPORT_REHEARSAL_LIST_LIMIT - priority.length))];
  if (blocks.length < built.blocks.length) truncated.blocks = built.blocks.length;
  const report: ImportRehearsal = {
    version: 1,
    provider: 'gitbook',
    createdAt: new Date().toISOString(),
    source: {
      repo: input.repo,
      ref: importTitle(space.repo.ref),
      revision: space.repo.revision,
      ...(space.config.root ? { folder: importName(space.config.root) } : {}),
      ...(input.sourceUrl ? { siteUrl: importLocation(input.sourceUrl) } : {}),
    },
    target: { language: base.languageCode, replaceExisting },
    guard: { revision: space.repo.revision, draft: base.draft, language: base.target.languageId, options: importOptions(input) },
    importable: blockers.size === 0,
    // Check only the final report: deduplication and page matching need the complete original paths.
    blockers: capped('blockers', [...blockers.values()]).map(({ kind, path, from }) => ({
      kind,
      path: kind === 'include' ? (importRelativePath(path) ?? '{% include %}') : importName(path),
      ...(from === undefined ? {} : { from: importName(from) }),
    })),
    pages,
    removed: capped(
      'removed',
      removed.map((page) => {
        const editedAt = site.editedAt(page.id);
        const language = 'languageId' in page && page.languageId !== base.target.languageId ? languageCode.get(page.languageId) : undefined;
        return {
          title: page.title,
          path: importLocation(`/${page.path}`),
          ...(language ? { language } : {}),
          comments: attached.get(page.id)?.comments ?? 0,
          audienceGrants: attached.get(page.id)?.audienceGrants ?? 0,
          ...(editedAt ? { editedAt } : {}),
        };
      }),
    ),
    redirects: capped('redirects', planGitBookRedirects(space.config.redirects, built.routes, hasRedirects(base.config), built.hidden).rules).map(
      ({ from, to, ...rule }) => ({ ...rule, from: importLocation(from), to: importLocation(to) }),
    ),
    images: capped('images', [
      ...built.missingImages.map((image) => ({ ...image, status: 'missing' as const })),
      ...readable.flatMap(({ source, row }) =>
        remoteImageSources(row.content)
          .filter((reference) => assets.uncopied.has(reference) && !reference.startsWith(repositoryFiles))
          .map((reference) => ({ page: source, reference, status: 'external' as const })),
      ),
    ]).map(({ page, reference, status }) => ({ page: importName(page), reference: importLocation(reference), status })),
    links: capped('links', built.links).map(({ page, reference, hidden }) => ({
      page: importName(page),
      reference: importLocation(reference),
      ...(hidden === undefined ? {} : { hidden: namedFile(hidden) }),
    })),
    anchors: capped('anchors', await brokenAnchors(readable, budget)),
    blocks: blocks.map(({ page, name, ...block }) => ({
      ...block,
      page: namedFile(page),
      ...(name === undefined ? {} : { name: blockName(block.kind, name) }),
    })),
    skipped: capped('skipped', [...space.skipped, ...unlistedFiles(space).map((path) => ({ path, reason: 'not_in_summary' as const }))]).map(
      ({ path, reason }) => ({
        path: reason === 'external' || reason === 'section_link' || reason === 'not_markdown' ? importLocation(path) : importName(path),
        reason,
      }),
    ),
    untranslated: capped(
      'untranslated',
      imported.flatMap(({ row }) => {
        const languages = translations.filter(({ pages: candidates }) => !candidates.some((page) => isPageTranslation(row, page)));
        return languages.length > 0 ? [{ path: importLocation(`/${row.path}`), languages: languages.map(({ code }) => code) }] : [];
      }),
    ),
  };
  if (Object.keys(truncated).length > 0) report.truncated = truncated;
  return report;
};
