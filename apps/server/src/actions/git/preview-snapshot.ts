import { publicSiteSnapshot, type SiteSnapshot } from '@nibleaf/shared/site';
import { sitePathLanguages } from '@nibleaf/shared/site-language-policy';

/** What the site has now: pages that exist and are not hidden, and languages that are on. */
interface LiveContent {
  pageIds: ReadonlySet<string>;
  languageCodes: ReadonlySet<string>;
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
 * Site and language settings are dropped too. The preview shows none of them,
 * and their redirects and links can name a hidden page's address. The draft API
 * reference goes for the same reason: the preview does not show it.
 */
export const gitPreviewSnapshot = (stored: SiteSnapshot, live?: LiveContent): SiteSnapshot => {
  // Language prefixes depend on every page's address, so they are set before any page is dropped.
  const languages = sitePathLanguages(stored).map((language) =>
    live && !live.languageCodes.has(language.code) ? { ...language, enabled: false } : language,
  );
  const snapshot = publicSiteSnapshot({ ...stored, project: { ...stored.project, languages } });
  const pages = snapshot.pages.filter((page) => !page.hidden && (!live || live.pageIds.has(page.id)));
  const kept = new Set(pages.map((page) => page.id));
  return {
    ...snapshot,
    project: { ...snapshot.project, config: null, languages: snapshot.project.languages.map((language) => ({ ...language, config: null })) },
    openapi: null,
    pages: pages.map((page) => (page.parentId && !kept.has(page.parentId) ? { ...page, parentId: null } : page)),
  };
};
