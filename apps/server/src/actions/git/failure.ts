import { type GitFailureCode, isGitFailureCode } from '@nibleaf/shared/git-failure';
import { MAX_PAGE_CONTENT_BYTES } from '@nibleaf/shared/page-limits';
import { type ThemeRepositoryImportIssue, themeManifestMessages, themeTemplateMismatch } from '@nibleaf/shared/theme-repository';
import { THEME_PRESET_IDS } from '@nibleaf/shared/themes';
import { z } from 'zod';
import { AppError } from '@/errors';
import { isDatabaseBusy, isDatabaseTimeout, isWriteConflict } from '@/lib/sql-state';

/** How many times one operation re-runs itself because pages changed under it. */
export const MAX_EDIT_REQUEUES = 3;
export const listingLimits = { 'git:files': 2500, 'git:markdown': 2000 } as const;
const instructions: Partial<Record<GitFailureCode, string>> = {
  'git:tree': 'The repository tree is too large for safe Git sync. Narrow the content path.',
  'git:total': 'Git sync is limited to 64 MiB of managed text per connection. Narrow the content path.',
  'git:files': `Git sync is limited to ${listingLimits['git:files'].toLocaleString('en-US')} theme repository files per connection. Narrow the content path.`,
  'git:markdown': `Git sync is limited to ${listingLimits['git:markdown'].toLocaleString('en-US')} Markdown files per connection. Narrow the content path.`,
  'git:retry': 'The remote branch changed during the push. Check the branch and run the sync again.',
  'git:settings-changed': 'The Git connection changed during this sync. Start the sync again.',
  'git:editing': `Git sync stopped after ${MAX_EDIT_REQUEUES} tries because pages kept changing while it ran. Nothing was changed in Nibleaf. Run the sync again.`,
  'git:drafts': 'Draft pull requests are not supported in this repository. Use a repository that supports drafts.',
  'git:empty': 'The Git repository is empty. Make a first commit in the repository, then run the sync again.',
};

const themeReasons = new Map<string, string>(Object.entries(themeManifestMessages));
for (const actual of THEME_PRESET_IDS) {
  for (const expected of THEME_PRESET_IDS) {
    if (actual !== expected) themeReasons.set(`${actual}-${expected}`, themeTemplateMismatch(actual, expected));
  }
}

const themeCodes = new Map([...themeReasons].map(([code, message]) => [message, code]));
export const themeFailure = (issues: ThemeRepositoryImportIssue[]) => {
  const reasons = issues.map((issue) => themeCodes.get(issue.message));
  return new GitSyncError('git:theme', reasons);
};

// Git paths are not URLs. Keep punctuation such as C#, @scope and %, and
// never shorten a name into a different path. ZWNJ and ZWJ are used in words.
const name = z
  .string()
  .min(1)
  .max(200)
  .refine(
    (value) =>
      !/^[\\/]|:\/\/|(?:^|[\\/])\.\.(?:[\\/]|$)|\p{Cc}|(?![\u200c\u200d])\p{Cf}/u.test(value) &&
      !/[^/\s:]+:[^/\s@]*@|(?:^|[?&;])(?:token|access_token|key|password|signature|x-amz-signature)=/i.test(value),
  );
const maxReasons = 20;
const values = z.array(name).min(1).max(maxReasons);
const rename = z.tuple([z.enum(['moved', 'large', 'unwritten', 'occupied', 'linked']), name, name]);
export type Rename = z.infer<typeof rename>;
const renames = z.array(rename).min(1).max(maxReasons);
const moreRenames = 'more';
// Older workers could omit an occupied path even when they recorded other
// renames. Keep displaying their guidance, but only trust complete new lists.
const checkedRenames = 'git:conflict:v2:';
const noRenames = `${checkedRenames}[]`;

export const renameConflict = (reasons: Rename[]): string => {
  if (!reasons.length) return noRenames;
  const kept: Rename[] = [];
  for (const reason of reasons) {
    const checked = rename.safeParse(reason);
    if (checked.success) kept.push(checked.data);
    if (kept.length === maxReasons) break;
  }
  if (!kept.length) return 'git:conflict';
  const stored = kept.length < reasons.length ? [...kept, moreRenames] : kept;
  return `${checkedRenames}${JSON.stringify(stored)}`;
};

/** Both ends can affect a deletion. If details were omitted or truncated,
 * we cannot tell which paths are independent, so require individual review. */
export const renamePaths = (error: string | null): Set<string> | null => {
  if (error === noRenames) return new Set();
  if (!error?.startsWith(checkedRenames)) return null;
  try {
    const result = renames.safeParse(JSON.parse(error.slice(checkedRenames.length)));
    return result.success ? new Set(result.data.flatMap(([, from, to]) => [from, to])) : null;
  } catch {
    return null;
  }
};

const guidance = ([kind, path, replacement]: Rename) => {
  if (kind === 'linked') return `${path} and ${replacement} refer to the same page. Review them separately.`;
  if (kind === 'moved')
    return `The page of ${path} belongs in ${replacement} now, which this connection does not write. Use the Git version to keep ${path} as a page of its own, or the Nibleaf version to delete it.`;
  if (kind === 'occupied')
    return `${path} becomes ${replacement}, but the repository has another file there. With the Nibleaf version, ${replacement} is replaced and ${path} is deleted. With the Git version, both files stay.`;
  const reason = kind === 'large' ? 'the repository has another file there that is over 2 MB' : 'this connection does not write that file';
  return `${path} cannot be renamed to ${replacement}: ${reason}. Both files stay. Choose the text to keep in ${path}, or rename ${replacement} in the repository and commit again.`;
};

// Both directions use the same checks. A malformed tuple has no Details.
const detail = (code: GitFailureCode, input: unknown) => {
  const result = values.safeParse(input);
  if (!result.success) return;
  const args = result.data;
  const [first, second, third] = args;
  switch (code) {
    case 'git:branch':
      if (args.length === 1) return `Base branch ${first} no longer exists.`;
      break;
    case 'git:folder':
      if (args.length === 3)
        return `${first} is outside the ${second}/${third} content folder this connection syncs. Move or remove the file, or change the connection's language and version.`;
      break;
    case 'git:large':
      if (args.length === 1) return `Git sync cannot read ${first}: files must be 2 MB or smaller. Split it into smaller files.`;
      break;
    case 'git:size-unknown':
      if (args.length === 1) return `Git sync cannot safely size ${first}. Refresh the repository tree and try again.`;
      break;
    case 'git:page-limit':
      return `These files are larger than the ${MAX_PAGE_CONTENT_BYTES / (1024 * 1024)} MiB page limit: ${args.join(', ')}. Split them into smaller pages. Nothing was applied.`;
    case 'git:last-read':
      if (args.length === 2)
        return `Git sync stopped before changing anything: it could not check what ${first} held at the last sync, so it can't tell whether ${second} was changed there. Try again. If this keeps happening, disconnect the repository and connect it again.`;
      break;
    case 'git:theme':
      if (args.every((key) => themeReasons.has(key)))
        return `Theme repository validation failed: ${args.map((key) => themeReasons.get(key)).join(' ')}`;
      break;
    default:
      return;
  }
};

export class GitSyncError extends Error {
  readonly stored: string;
  constructor(
    readonly code: GitFailureCode,
    args?: (string | undefined)[],
    message?: string,
  ) {
    const guidance = args ? detail(code, args) : undefined;
    super(message ?? guidance ?? instructions[code] ?? 'Git sync failed.');
    this.stored = guidance ? `${code}:${JSON.stringify(args)}` : code;
  }
}

export const githubStatus = (error: unknown) => {
  const status = error instanceof AppError && error.code === 'provider:unavailable' ? error.details?.status : undefined;
  return typeof status === 'number' ? status : undefined;
};
const exhausted = z.object({ response: z.object({ headers: z.object({ 'x-ratelimit-remaining': z.union([z.literal('0'), z.literal(0)]) }) }) });

export const gitFailure = (error: unknown): GitSyncError => {
  if (error instanceof GitSyncError) return error;
  if (error instanceof AppError && error.code === 'provider:unavailable' && error.cause instanceof GitSyncError) return error.cause;
  if (isDatabaseBusy(error) || isWriteConflict(error)) return new GitSyncError('git:busy', undefined, 'Git sync is busy. Try again shortly.');
  if (isDatabaseTimeout(error)) return new GitSyncError('git:timeout', undefined, 'Git sync timed out. Try again.');
  const message = error instanceof Error ? error.message : '';
  const status = githubStatus(error);
  const failure = (code: GitFailureCode) => new GitSyncError(code, undefined, status ? `GitHub ${status}.` : undefined);
  if (status === 429 || (status === 403 && (/rate[- ]?limit/i.test(message) || (error instanceof Error && exhausted.safeParse(error.cause).success))))
    return failure('git:rate-limited');
  if (status === 404) return failure('git:branch');
  if (status === 409 && /repository is empty/i.test(message)) return failure('git:empty');
  if (status === 422 && /draft pull requests are not supported/i.test(message)) return failure('git:drafts');
  if (/non.fast.forward|not a fast.forward|branch changed during the push/i.test(message)) return failure('git:retry');
  if (status === 422 && /protected branch|branch protection|branch is protected|repository rules?|GH006|GH013/i.test(message))
    return failure('git:access');
  if (status === 409 || /conflict/i.test(message)) return failure('git:conflict');
  if (
    status === 401 ||
    status === 403 ||
    /unauthorized|forbidden|permission denied|bad credentials|authentication|token.*expired|write access|add a GitHub credential/i.test(message)
  )
    return failure('git:access');
  if (status === 408 || status === 504 || /timeout|timed out|ETIMEDOUT/i.test(message)) return failure('git:timeout');
  if (/not configured|not enabled/i.test(message)) return failure('git:unavailable');
  if ((status !== undefined && status >= 500) || /fetch failed|ECONN|ENOTFOUND|network/i.test(message)) return failure('git:connection');
  return failure('git:failed');
};

export const publicGitFailure = (value: string | null, status: string): string | null => {
  if (!value || (status === 'CONFLICT' && value === noRenames)) return null;
  if (isGitFailureCode(value)) return status === 'FAILED' ? (instructions[value] ?? value) : value;
  const split = value.indexOf(':', 'git:'.length);
  const code = value.slice(0, split);
  if (split < 0 || !isGitFailureCode(code) || (code === 'git:conflict' ? status !== 'CONFLICT' : status !== 'FAILED'))
    return status === 'CONFLICT' ? 'git:conflict' : 'git:failed';
  try {
    const input: unknown = JSON.parse(value.slice(value.startsWith(checkedRenames) ? checkedRenames.length : split + 1));
    if (code !== 'git:conflict') return detail(code, input) ?? code;
    if (!Array.isArray(input)) return code;
    const partial = input.at(-1) === moreRenames;
    const reasons = renames.safeParse(partial ? input.slice(0, -1) : input);
    if (!reasons.success) return code;
    const note = partial ? ' See “Reconcile conflicts” for the other files in conflict.' : '';
    return `Git sync found a conflict. ${reasons.data.map(guidance).join(' ')}${note}`;
  } catch {
    // An incomplete value still has a known code.
  }
  return code;
};
