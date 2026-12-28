/**
 * Error details naming a file, only when it is a plain relative repository path: a source can hold a URL with a token in it.
 * A colon is refused anywhere, because a reference resolved under a folder turns `./https://host/x.json` into `docs/https:/host/x.json`.
 */
export const repositoryFileDetails = (filePath: string): { path?: string } =>
  filePath.length <= 200 && !/^[/\\]|:|\/\/|[?#%@]|\p{Cc}|(?:^|\/)\.\.(?:\/|$)/u.test(filePath) ? { path: filePath } : {};
