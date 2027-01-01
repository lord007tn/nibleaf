// Match the existing error-detail limit for every individual value in a report.
const MAX_SHOWN = 200;

/**
 * Error details naming a file, only when it is a plain relative repository path: a source can hold a URL with a token in it,
 * in a reference or in a file's own name. The whole path is checked before it is cut to what is shown.
 * A colon is refused anywhere, because a reference resolved under a folder turns `./https://host/x.json` into `docs/https:/host/x.json`.
 */
export const repositoryFileDetails = (filePath: string): { path?: string } =>
  /^\/|[\\:?#%@]|\/\/|\p{Cc}|(?:^|\/)\.\.(?:\/|$)/u.test(filePath) ? {} : { path: filePath.slice(0, MAX_SHOWN).replace(/[\uD800-\uDBFF]$/, '') };

/** The same for a sentence: the file's name, or `otherwise` when it may not be shown. */
export const repositoryFileName = (filePath: string, otherwise: string): string => repositoryFileDetails(filePath).path ?? otherwise;

/** Only a plain name may be interpolated into a diagnostic. Check before shortening. */
export const importName = (value: string): string => repositoryFileName(value, '…');

/** A link warning needs the location to find in the file. Never repeat credentials,
 * query or fragment. Only a link field, never an include or file name, can use this. */
export const importLocation = (value: string): string => {
  if (/^(?:https?:)?\/\//i.test(value)) {
    const url = URL.parse(value.startsWith('//') ? `https:${value}` : value);
    if (!url || /[\\\s]/.test(value)) return '…';
    const path = url.pathname === '/' && !value.split(/[?#]/, 1)[0]?.endsWith('/') ? '' : url.pathname;
    return `${url.origin}${path}`.slice(0, MAX_SHOWN);
  }
  const path = value.split(/[?#]/, 1)[0];
  if (!path) return '…';
  if (!path.startsWith('/')) return importName(path);
  const relative = repositoryFileDetails(path.slice(1)).path;
  return relative === undefined ? '…' : `/${relative}`.slice(0, MAX_SHOWN);
};
