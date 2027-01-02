/** Resolve just the document links affected by a Git folder index. Work before
 * adding the site's language, version or host. A root index is a regular page. */
export function folderDocumentLink(href: string, path: string, folderLinks?: boolean) {
  if (folderLinks === undefined || !href || /^[?#]|^\/\/|^[a-z][\w+.-]*:/i.test(href)) return;
  const relative = !href.startsWith('/');
  const pathname = href.split(/[?#]/, 1)[0] ?? '';
  const index = /(?:^|\/)index\.mdx?$/i.test(pathname);
  if (pathname.includes('\\')) return;
  if (!index && (!folderLinks || !relative)) return;
  if (/\.[a-z0-9]{2,8}$/i.test(pathname) && !/\.mdx?$/i.test(pathname)) return;
  const url = new URL(href, `https://site.invalid/${path}${folderLinks ? '/' : ''}`);
  if (index) {
    if (/^\/index\.mdx?$/i.test(url.pathname)) return;
    url.pathname = url.pathname.slice(0, url.pathname.lastIndexOf('/'));
  } else {
    url.pathname = url.pathname.replace(/\.mdx?$/i, '');
  }
  return { href: url.pathname + url.search + url.hash, index };
}
