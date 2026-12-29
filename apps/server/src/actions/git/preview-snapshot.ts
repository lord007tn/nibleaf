import { publicSiteSnapshot, type SiteSnapshot } from '@nibleaf/shared/site';
import { sitePathLanguages } from '@nibleaf/shared/site-language-policy';

/**
 * What a pull request preview may contain: the draft without the pages the
 * published site would not serve, which are hidden pages (`alsoHidden` adds
 * those hidden after the snapshot was stored) and disabled languages.
 *
 * Site and language settings are dropped too. The preview shows none of them,
 * and their redirects and links can name a hidden page's address.
 */
export const gitPreviewSnapshot = (stored: SiteSnapshot, alsoHidden: ReadonlySet<string> = new Set()): SiteSnapshot => {
  // Language prefixes depend on every page's address, so they are set before any page is dropped.
  const snapshot = publicSiteSnapshot({ ...stored, project: { ...stored.project, languages: sitePathLanguages(stored) } });
  const pages = snapshot.pages.filter((page) => !page.hidden && !alsoHidden.has(page.id));
  const kept = new Set(pages.map((page) => page.id));
  return {
    ...snapshot,
    project: { ...snapshot.project, config: null, languages: snapshot.project.languages.map((language) => ({ ...language, config: null })) },
    pages: pages.map((page) => (page.parentId && !kept.has(page.parentId) ? { ...page, parentId: null } : page)),
  };
};
