import { settings_import_ghostmore } from '@nibleaf/i18n/messages/settings_import_ghostmore';
import { settings_import_ghostomitted } from '@nibleaf/i18n/messages/settings_import_ghostomitted';
import { settings_import_ghostomittedone } from '@nibleaf/i18n/messages/settings_import_ghostomittedone';
import { siteT } from '@nibleaf/i18n/site';
import { slugify } from '@nibleaf/shared';
import type { GhostImportBody } from '@nibleaf/validators';
import { badRequest, ImportError } from '@/errors';
import { captureImportDraft, createImportReplacementBranch, promoteImportReplacementBranch } from '../branches';
import { createImportHistory, importHistoryWarnings } from '../import-overwrite';
import { discardImportStaging } from '../import-staging';
import { listLanguages } from '../languages';
import { assertProjectInOrg } from '../projects';
import { humanize, MAX_IMPORT_FILES } from './content';
import { GhostAssetMigrator } from './ghost-assets';
import {
  byPublishedAt,
  type GhostContentItem,
  GhostExportError,
  ghostImportSourceUrl,
  ghostItemSlug,
  ghostItemToMarkdown,
  isGhostPlaceholder,
  parseGhostExport,
  resolveGhostLanguage,
} from './ghost-mapping';
import { cleanUpImport } from './import-failure';
import { ensureGroupPage, type ImportTarget, removeImportPlaceholders, upsertLeafPage } from './persistence';
import { importName, importTitle } from './repository-file';
import { emptySummary, type ImporterSource, type ImportSummary, importResult, startImportProgress } from './types';

const MAX_NAMED_POSTS = 20;
const MAX_TITLE_LENGTH = 100;

/**
 * Ghost importer: takes a Ghost JSON export (posted as the request body),
 * converts published posts and pages from HTML to Markdown, and files them
 * under top-level "Blog" / "Pages" groups. Same idempotent upsert-by-slug
 * semantics as the Git import — re-importing updates in place.
 */
export const ghostImporter: ImporterSource<GhostImportBody> = {
  id: 'ghost',

  async run({ organizationId, projectId, userId, locale = 'en', input, progress = startImportProgress() }): Promise<ImportSummary> {
    await assertProjectInOrg(organizationId, projectId);
    const draft = await captureImportDraft(projectId);

    progress.stage = 'source';
    const content = (() => {
      try {
        return parseGhostExport(input);
      } catch (error) {
        if (error instanceof GhostExportError) {
          throw new ImportError({ code: error.code, message: error.message, cause: error });
        }
        throw error;
      }
    })();
    const placeholderCount = [...content.posts, ...content.pages].filter(isGhostPlaceholder).length;
    const importedContent = {
      posts: content.posts.filter((item) => !isGhostPlaceholder(item)),
      pages: content.pages.filter((item) => !isGhostPlaceholder(item)),
    };
    if (importedContent.posts.length === 0 && importedContent.pages.length === 0) {
      throw badRequest('The Ghost export has no posts or pages available to import.', { reason: 'ghost_empty' });
    }

    const languages = await listLanguages(projectId);
    const defaultLanguage = languages.find((language) => language.isDefault);
    if (!defaultLanguage) {
      throw badRequest('The project needs a default language before content can be imported.');
    }

    // Two-letter / regional Ghost tags are treated as language tags. Refuse to
    // silently put tagged content into the wrong tree when that project language
    // has not been configured yet.
    const configuredCodes = languages.map((language) => language.code);
    const localeTags = new Set(
      [...importedContent.posts, ...importedContent.pages].flatMap((item) => item.tags).filter((tag) => /^[a-z]{2}(?:-[a-z]{2})?$/i.test(tag)),
    );
    const missingLocaleTags = [...localeTags].filter(
      (tag) => !configuredCodes.some((code) => code.toLowerCase() === tag || code.toLowerCase().startsWith(`${tag}-`)),
    );
    if (missingLocaleTags.length > 0) {
      const missing = missingLocaleTags.sort();
      throw badRequest(`Add these project languages before importing their tagged Ghost articles: ${missing.join(', ')}.`, {
        reason: 'languages_missing',
        tags: missing,
      });
    }

    progress.stage = 'pages';
    const replacement = await createImportReplacementBranch(projectId, 'ghost', true);
    try {
      const targets = new Map(
        languages.map((language) => [language.code, { projectId, branchId: replacement.id, languageId: language.id } satisfies ImportTarget]),
      );
      const summary = emptySummary();
      summary.skipped += content.unpublished;
      if (content.restricted > 0) {
        summary.skipped += content.restricted;
        summary.warnings.push(
          `Skipped ${content.restricted} member, paid, or tier-restricted Ghost item${content.restricted === 1 ? '' : 's'} to avoid publishing protected content.`,
        );
      }
      if (placeholderCount > 0) {
        summary.skipped += placeholderCount;
        summary.warnings.push(`Skipped ${placeholderCount} default Ghost “Coming soon” placeholder${placeholderCount === 1 ? '' : 's'}.`);
      }
      const ghostSourceUrl = ghostImportSourceUrl(input);
      const assets = new GhostAssetMigrator(projectId);
      const state: ImportState = { omitted: [], pages: 0, ghostUrlWarned: false, untagged: 0, ambiguous: 0 };
      // One at a time: every cleanup takes the same project lock, so running them
      // together would only hold extra connections queued behind it.
      for (const target of targets.values()) await removeImportPlaceholders(target);
      await importByLanguage(importedContent.posts, 'Blog', targets, configuredCodes, defaultLanguage.code, ghostSourceUrl, assets, summary, state);
      await importByLanguage(importedContent.pages, 'Pages', targets, configuredCodes, defaultLanguage.code, ghostSourceUrl, assets, summary, state);
      if (state.omitted.length) {
        const count = state.omitted.length;
        const named = state.omitted.slice(0, MAX_NAMED_POSTS);
        const list = named.join(locale === 'ar' ? '، ' : ', ');
        const titles = count > named.length ? settings_import_ghostmore({ titles: list, count: count - named.length }, { locale }) : list;
        summary.warnings.push(
          count === 1 ? settings_import_ghostomittedone({ titles }, { locale }) : settings_import_ghostomitted({ count, titles }, { locale }),
        );
      }
      if (state.untagged > 0) {
        summary.warnings.push(`${state.untagged} Ghost item(s) had no configured language tag and were imported into ${defaultLanguage.code}.`);
      }
      if (state.ambiguous > 0) {
        summary.warnings.push(
          `${state.ambiguous} Ghost item(s) had multiple language tags; their writing script was used to choose among the tagged languages.`,
        );
      }
      summary.assetsImported = assets.migrated;
      summary.assetsSkipped = assets.skipped;
      if (assets.skipped > 0) {
        const reasons = assets.failureReasons();
        summary.warnings.push(
          `${assets.skipped} remote image(s) could not be copied into project storage${reasons ? ` (${reasons})` : ''}. Their source URLs were preserved.`,
        );
      }
      progress.stage = 'promote';
      const history = createImportHistory(userId);
      await promoteImportReplacementBranch(projectId, replacement.id, undefined, draft, true, undefined, history);
      summary.warnings.push(...importHistoryWarnings(history));
      return importResult(summary);
    } catch (error) {
      await cleanUpImport({ projectId, importer: 'ghost', progress }, 1, () => discardImportStaging(projectId, replacement.id));
      throw error;
    }
  },
};

type ImportState = { omitted: string[]; pages: number; ghostUrlWarned: boolean; untagged: number; ambiguous: number };

const importByLanguage = async (
  items: GhostContentItem[],
  groupTitle: 'Blog' | 'Pages',
  targets: ReadonlyMap<string, ImportTarget>,
  languageCodes: readonly string[],
  defaultCode: string,
  ghostSourceUrl: string | undefined,
  assets: GhostAssetMigrator,
  summary: ImportSummary,
  state: ImportState,
): Promise<void> => {
  const buckets = new Map<string, GhostContentItem[]>();
  for (const item of items) {
    const resolution = resolveGhostLanguage(item, languageCodes, defaultCode);
    if (resolution.reason === 'default') state.untagged++;
    if (resolution.reason === 'ambiguous-tags') state.ambiguous++;
    buckets.set(resolution.code, [...(buckets.get(resolution.code) ?? []), item]);
  }
  for (const [code, localizedItems] of buckets) {
    const target = targets.get(code);
    if (!target) continue;
    const t = siteT(code);
    const localizedGroupTitle = groupTitle === 'Blog' ? t('importBlog') : t('importPages');
    await importCollection(localizedItems, localizedGroupTitle, target, languageCodes, ghostSourceUrl, assets, summary, state);
  }
};

const importCollection = async (
  items: GhostContentItem[],
  groupTitle: string,
  target: ImportTarget,
  languageCodes: readonly string[],
  ghostSourceUrl: string | undefined,
  assets: GhostAssetMigrator,
  summary: ImportSummary,
  state: ImportState,
): Promise<void> => {
  if (items.length === 0) {
    return;
  }
  const groupId = await ensureGroupPage(target, { parentId: null, title: groupTitle, slug: slugify(groupTitle) });

  const ordered = [...items].sort(byPublishedAt);
  for (const [position, item] of ordered.entries()) {
    if (state.pages >= MAX_IMPORT_FILES) {
      throw new ImportError({
        code: 'import:limit',
        message: `Ghost import exceeds ${MAX_IMPORT_FILES} pages; the draft was preserved.`,
        details: { limit: MAX_IMPORT_FILES },
      });
    }
    state.pages++;

    const { slug, usedHashFallback } = ghostItemSlug(item, position);
    if (usedHashFallback) {
      summary.warnings.push(
        `"${importTitle(item.title || item.slug)}" has no Latin characters to build a slug from — imported as "${importName(slug)}".`,
      );
    }
    const conversion = await ghostItemToMarkdown(item, ghostSourceUrl);
    const title = importTitle(item.title);
    // A generated slug can repeat the words of a withheld title.
    const address = importTitle(item.slug || item.title) === '…' ? '' : ` (/${importName(slug)})`;
    if (conversion.omitted) {
      const short = title.length > MAX_TITLE_LENGTH ? `${title.slice(0, MAX_TITLE_LENGTH).replace(/[\uD800-\uDBFF]$/, '')}…` : title;
      state.omitted.push(`${short}${address}`);
    }
    if (conversion.issues?.length) {
      summary.fidelityIssues ??= [];
      summary.fidelityIssues.push(...conversion.issues.map((issue) => ({ ...issue, page: item.slug })));
    }
    if (conversion.usedFallback) {
      summary.warnings.push(`"${title}"${address} could not be fully converted from HTML — imported as plain text.`);
    }
    if (conversion.hadGhostUrls && !ghostSourceUrl && !state.ghostUrlWarned) {
      summary.warnings.push(
        'Some media used __GHOST_URL__ placeholders, but no Ghost site URL was provided. Those images remain relative; enter the source publication URL and import again to copy them into project storage.',
      );
      state.ghostUrlWarned = true;
    }
    const markdown = await assets.rewrite(conversion.markdown);
    const displayTags = item.tags
      .filter((tag) => !languageCodes.some((code) => code.toLowerCase() === tag || code.toLowerCase().startsWith(`${tag}-`)))
      .map(humanize)
      .slice(0, 10);
    const outcome = await upsertLeafPage(target, {
      parentId: groupId,
      slug,
      title: (item.title || humanize(slug)).slice(0, 200),
      content: markdown,
      ...(!conversion.omitted && item.description ? { description: item.description.slice(0, 500) } : {}),
      ...(displayTags.length > 0 ? { config: { tag: displayTags[0]?.slice(0, 20), tags: displayTags } } : {}),
      position,
    });
    summary[outcome === 'imported' ? 'imported' : 'updated']++;
  }
};
