const MAX_SHOWN = 200;

/**
 * Error details naming a file, only when it is a plain relative repository path: a source can hold a URL with a token in it,
 * in a reference or in a file's own name. The whole path is checked before it is cut to what is shown.
 * A colon is refused anywhere, because a reference resolved under a folder turns `./https://host/x.json` into `docs/https:/host/x.json`.
 */
export const repositoryFileDetails = (filePath: string): { path?: string } =>
  /^\/|[\\:?#%@]|\/\/|\p{Cc}|(?:^|\/)\.\.(?:\/|$)/u.test(filePath) ? {} : { path: filePath.slice(0, MAX_SHOWN) };

/** The same for a sentence: the file's name, or `otherwise` when it may not be shown. */
export const repositoryFileName = (filePath: string, otherwise: string): string => repositoryFileDetails(filePath).path ?? otherwise;
