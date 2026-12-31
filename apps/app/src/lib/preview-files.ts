import { PUBLIC_FILES } from '@nibleaf/shared/asset-path';

interface HastNode {
  type: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

/** The attributes that hold one address the browser or a component opens. */
const ADDRESSES = ['src', 'poster', 'href', 'icon'];

/**
 * rehype plugin for a pull request preview: loads the site's own files from the
 * preview (`filesUrl`, which holds its token) instead of their public address,
 * where readers get only published files. Only an address that is itself one of
 * those files on this app changes. An address on another host, or one that only
 * contains a file's address, never gets the token.
 */
export function rehypePreviewFiles({ filesUrl, projectId }: { filesUrl: string; projectId: string }) {
  const files = new URL(filesUrl);
  const own = `${PUBLIC_FILES}projects/${projectId}/assets/`;

  const fromPreview = (address: string): URL | null => {
    const url = URL.parse(address, files);
    if (url?.origin !== files.origin || url.username || url.password) return null;
    try {
      const path = decodeURIComponent(url.pathname);
      if (!path.startsWith(own)) return null;
      const name = path.slice(PUBLIC_FILES.length).split('/').map(encodeURIComponent).join('/');
      return new URL(`${files.pathname}${name}${url.search}${url.hash}`, files.origin);
    } catch {
      return null;
    }
  };
  const path = (url: URL) => `${url.pathname}${url.search}${url.hash}`;

  const visit = (node: HastNode): void => {
    const properties = node.properties ?? {};
    for (const name of ADDRESSES) {
      const value = properties[name];
      const url = typeof value === 'string' ? fromPreview(value) : null;
      // The reader's renderer prefixes a link's path with the site's; it leaves a full address alone.
      if (url) properties[name] = name === 'href' ? url.href : path(url);
    }
    const set = properties.srcSet;
    if (typeof set === 'string') {
      // An address ends at a space; what follows, up to the comma, is its size.
      properties.srcSet = set.replace(/([^\s,]\S*[^\s,]|[^\s,])(\s+[^,]*)?/g, (item, address: string, size = '') => {
        const url = fromPreview(address);
        return url ? `${path(url)}${size}` : item;
      });
    }
    node.children?.forEach(visit);
  };
  return visit;
}
