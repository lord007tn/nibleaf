// Match the existing error-detail limit for every individual value in a report.
const MAX_SHOWN = 200;
const shorten = (text: string) => text.slice(0, MAX_SHOWN).replace(/[\uD800-\uDBFF]$/, '');

/**
 * Error details naming a file, only when it is a plain relative repository path: a source can hold a URL with a token in it,
 * in a reference or in a file's own name. The whole path is checked before it is cut to what is shown.
 * A colon is refused anywhere, because a reference resolved under a folder turns `./https://host/x.json` into `docs/https:/host/x.json`.
 */
export const repositoryFileDetails = (filePath: string): { path?: string } =>
  /^\/|[\\:?#%@]|;[^/;=]+=|\/\/|\p{Cc}|(?:^|\/)\.\.(?:\/|$)/u.test(filePath) ? {} : { path: shorten(filePath) };

/** The same for a sentence: the file's name, or `otherwise` when it may not be shown. */
export const repositoryFileName = (filePath: string, otherwise: string): string => repositoryFileDetails(filePath).path ?? otherwise;

/** Only a plain name may be interpolated into a diagnostic. Check before shortening. */
export const importName = (value: string): string => repositoryFileName(value, '…');

/** Titles can contain ordinary punctuation. Withhold addresses, credentials and query parameters. */
export const importTitle = (value: string): string => {
  const title = value.replace(/\p{Cc}/gu, '');
  return /[a-z\d+.-]:\/\/|^\s*\/\/|[^\s:]:[^\s@:]+@|\?[^\s=&?#]+=/i.test(title) ? '…' : shorten(title);
};

// Decode for inspection only. A proxy may have encoded an entire address several times.
const checkedPath = (value: string): string | undefined => {
  let path = value;
  try {
    for (let depth = 0; depth < 3 && path.includes('%'); depth++) {
      path = decodeURIComponent(path);
      if (!/%[\da-f]{2}/i.test(path)) break;
    }
  } catch {
    return undefined;
  }
  return /%[\da-f]{2}|[\\@?#]|\p{Cc}|;[^/;=]+=|:\/\//iu.test(path) ? undefined : path;
};

const shortPath = (path: string) => shorten(path).replace(/%[\da-f]?$/i, '');

/** Display only. A relative link may go up from a nested page, unlike a repository file name. */
export const importRelativePath = (path: string, allowRoot = false): string | undefined => {
  const decoded = checkedPath(path);
  if (!decoded || (!allowRoot && decoded.startsWith('/')) || /:|\/\//.test(decoded)) return undefined;
  return shortPath(path);
};

export const importLocation = (value: string): string => {
  const [path] = value.split(/[?#]/, 1);
  if (!path) return '…';
  if (/^(?:https?:)?\/\//i.test(path)) {
    const url = URL.parse(path.startsWith('//') ? `https:${path}` : path);
    if (!url || /[\\\s]/.test(path)) return '…';
    if (checkedPath(url.pathname) === undefined) return shortPath(`${url.origin}/…`);
    return shortPath(url.pathname === '/' && !path.endsWith('/') ? url.origin : `${url.origin}${url.pathname}`);
  }
  return importRelativePath(path, true) ?? '…';
};
