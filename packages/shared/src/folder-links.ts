import { decodeSiteSegment, matchSiteLanguagePrefix, type PathLanguage } from './site-language';
import { parseSiteLanguageAlias } from './site-language-prefix';

export interface FolderLinkScope {
  languages?: readonly PathLanguage[];
  versions?: readonly { slug: string }[];
}

/** Resolve just the document links affected by a Git folder index. Work before
 * adding the site's language, version or host. A root index is a regular page. */
export function folderDocumentLink(href: string, path: string, folderLinks?: boolean, scope?: FolderLinkScope) {
  if (folderLinks === undefined || !href || /^[?#]|^\/\/|^[a-z][\w+.-]*:/i.test(href)) return;
  const relative = !href.startsWith('/');
  const pathname = href.split(/[?#]/, 1)[0] ?? '';
  const index = /(?:^|\/)index\.mdx?$/i.test(pathname);
  if (pathname.includes('\\')) return;
  if (!index && (!folderLinks || !relative)) return;
  if (!/\.mdx?$/i.test(pathname)) return;
  const url = new URL(href, `https://site.invalid/${path}${folderLinks ? '/' : ''}`);
  if (index) {
    // Keep explicit language and version links on the ordinary URL path,
    // including a root index inside another scope.
    const parts = url.pathname.slice(1).split('/');
    const first = decodeSiteSegment(parts[0] ?? '');
    if (
      parts.length === 1 ||
      url.searchParams.has('lang') ||
      scope?.versions?.some((version) => version.slug === first) ||
      (scope?.languages && (matchSiteLanguagePrefix(parts, scope.languages) || parseSiteLanguageAlias(url.pathname, scope.languages).language))
    )
      return;
    url.pathname = url.pathname.slice(0, url.pathname.lastIndexOf('/'));
  } else {
    url.pathname = url.pathname.replace(/\.mdx?$/i, '');
  }
  return { href: url.pathname + url.search + url.hash, index };
}

/** Resolve filenames before the reader adds language and version prefixes.
 * Only a root-relative .md requests the Markdown representation. */
export function documentLink(href: string, path: string, folderLinks?: boolean, scope?: FolderLinkScope) {
  const folder = folderDocumentLink(href, path, folderLinks, scope);
  if (folder) return folder;
  const pathname = href.split(/[?#]/, 1)[0] ?? '';
  if (!/\.(?:mdx?|html)$/i.test(pathname) || pathname.includes('\\') || (pathname.startsWith('/') && /\.md$/i.test(pathname))) return;
  const url = new URL(href, `https://site.invalid/${path}`);
  url.pathname = url.pathname.slice(0, url.pathname.lastIndexOf('.'));
  return { href: url.pathname + url.search + url.hash, index: false };
}
