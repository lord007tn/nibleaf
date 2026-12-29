import type { SiteSnapshot } from '@nibleaf/shared/site';
import { sitePathLanguages } from '@nibleaf/shared/site-language-policy';

/** What the site has now: pages that exist and are not hidden, and languages that are on. */
interface LiveContent {
  pageIds: ReadonlySet<string>;
  languageCodes: ReadonlySet<string>;
  defaultLanguage: string | undefined;
}

/**
 * What a pull request preview may contain: the draft without the pages the
 * published site would not serve, which are hidden pages and disabled languages.
 *
 * `live` also drops what was hidden, deleted or disabled after the snapshot was
 * stored. Pages are matched by id only: an import that replaces every page gives
 * them new ids, and an earlier preview then shows none of them. That is the safe
 * side, since a replaced page can't be told from a deleted one.
 *
 * A stored default language that is off now goes too. The site's current default
 * takes its place, or else the first language left, so there is still one default.
 *
 * A translation key can be the id or address of the original page, which may be
 * hidden, so each key is replaced by a number that still pairs the translations.
 *
 * Site and language settings are dropped too. The preview shows none of them,
 * and their redirects and links can name a hidden page's address. The draft API
 * reference goes for the same reason: the preview does not show it.
 */
export const gitPreviewSnapshot = (stored: SiteSnapshot, live?: LiveContent): SiteSnapshot => {
  // Language prefixes depend on every page's address, so they are set before any page is dropped.
  const languages = sitePathLanguages(stored).filter((language) =>
    live ? live.languageCodes.has(language.code) : language.isDefault || language.enabled !== false,
  );
  const defaultCode = (
    languages.find((language) => language.isDefault) ??
    languages.find((language) => language.code === live?.defaultLanguage) ??
    languages[0]
  )?.code;
  const codes = new Set(languages.map((language) => language.code));
  const pages = stored.pages.filter((page) => !page.hidden && codes.has(page.languageCode) && (!live || live.pageIds.has(page.id)));
  const kept = new Set(pages.map((page) => page.id));
  const keys = new Map<string, string>();
  const pairKey = (key: string) => {
    const known = keys.get(key) ?? `t${keys.size}`;
    keys.set(key, known);
    return known;
  };
  return {
    ...stored,
    project: {
      ...stored.project,
      config: null,
      languages: languages.map((language) => ({ ...language, isDefault: language.code === defaultCode, config: null })),
    },
    openapi: null,
    pages: pages.map((page) => ({
      ...page,
      parentId: page.parentId && kept.has(page.parentId) ? page.parentId : null,
      translationKey: page.translationKey ? pairKey(page.translationKey) : null,
    })),
  };
};
