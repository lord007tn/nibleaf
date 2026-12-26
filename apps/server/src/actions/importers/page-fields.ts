import { importedPageIcon } from '@nibleaf/shared/page-icons';
import { type PageConfig, pageConfigSchema } from '@nibleaf/validators';

/**
 * Which fields an import writes, as pure rules: the database and an import
 * preview both apply these, so a preview shows what the import will do.
 */

export interface ImportedPage {
  parentId: string | null;
  slug: string;
  title: string;
  content: string;
  description?: string;
  icon?: string;
  config?: PageConfig;
  translationKey?: string;
  position?: number;
  hidden?: boolean;
}

/** An imported config with its category icon kept only when the reader draws
 *  it (or the page already had it). */
const withImportedCategoryIcon = (config: PageConfig, existing?: string): PageConfig => {
  if (config.categoryIcon === undefined) return config;
  const { categoryIcon, ...rest } = config;
  const kept = importedPageIcon(categoryIcon, existing);
  return kept ? { ...rest, categoryIcon: kept } : rest;
};

/** What an import writes over an existing page. A field the source leaves out keeps its stored value. */
export const overwrittenPageFields = (page: Omit<ImportedPage, 'content'>, stored: { config: unknown; icon: string | null }) => {
  const parsedConfig = pageConfigSchema.safeParse(stored.config);
  const existingConfig: PageConfig = parsedConfig.success ? parsedConfig.data : {};
  const config = page.config && withImportedCategoryIcon(page.config, existingConfig.categoryIcon);
  return {
    title: page.title,
    ...(page.description !== undefined ? { description: page.description } : {}),
    // Only icons the reader draws (or the one the page already had); others are dropped.
    ...(page.icon !== undefined ? { icon: importedPageIcon(page.icon, stored.icon) } : {}),
    ...(config !== undefined ? { config: { ...existingConfig, ...config } } : {}),
    ...(page.translationKey !== undefined ? { translationKey: page.translationKey } : {}),
    ...(page.position !== undefined ? { position: page.position } : {}),
    ...(page.hidden !== undefined ? { hidden: page.hidden } : {}),
  };
};

/** What an import gives a page it creates. */
export const createdPageFields = (page: Omit<ImportedPage, 'content'>) => ({
  title: page.title,
  ...(page.description !== undefined ? { description: page.description } : {}),
  ...(page.icon !== undefined ? { icon: importedPageIcon(page.icon) } : {}),
  ...(page.config !== undefined ? { config: withImportedCategoryIcon(page.config) } : {}),
  ...(page.translationKey !== undefined ? { translationKey: page.translationKey } : {}),
  ...(page.position !== undefined ? { position: page.position } : {}),
});
