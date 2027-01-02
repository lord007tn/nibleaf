import { type GitFailureCode, isGitFailureCode } from '@nibleaf/shared/git-failure';
import { z } from 'zod';
import { AppError } from '@/errors';
import { isDatabaseBusy, isDatabaseTimeout, isWriteConflict } from '@/lib/sql-state';
import { repositoryFileName } from '../importers/repository-file';

/** Only guidance composed here may accompany a code to the worker. */
export class GitSyncError extends Error {
  constructor(
    readonly code: GitFailureCode,
    message = 'Git sync failed.',
  ) {
    super(message);
  }
}

export const gitFailure = (error: unknown): GitSyncError => {
  if (error instanceof GitSyncError) return error;
  if (isDatabaseBusy(error) || isWriteConflict(error)) return new GitSyncError('git:busy', 'Git sync is busy. Try again shortly.');
  if (isDatabaseTimeout(error)) return new GitSyncError('git:timeout', 'Git sync timed out. Try again.');
  const message = error instanceof Error ? error.message : '';
  const github = error instanceof AppError && error.code === 'provider:unavailable';
  const status = github ? error.details?.status : undefined;
  const provider = typeof status === 'number' ? `GitHub ${status}.` : undefined;
  if (status === 429) return new GitSyncError('git:rate-limited', provider);
  if (status === 404) return new GitSyncError('git:branch', provider);
  if (github && /files must be 2 MB or smaller|repository tree is too large|Git sync is limited to/.test(message))
    return new GitSyncError('git:large', provider);
  if (status === 409 || /conflict|non.fast.forward|branch changed during the push/i.test(message)) return new GitSyncError('git:conflict', provider);
  if (
    status === 401 ||
    status === 403 ||
    /unauthorized|forbidden|permission denied|bad credentials|authentication|token.*expired|write access|add a GitHub credential/i.test(message)
  )
    return new GitSyncError('git:access', provider);
  if (status === 408 || status === 504 || /timeout|timed out|ETIMEDOUT/i.test(message)) return new GitSyncError('git:timeout', provider);
  if (/not configured|not enabled/i.test(message)) return new GitSyncError('git:unavailable');
  if ((typeof status === 'number' && status >= 500) || /fetch failed|ECONN|ENOTFOUND|network/i.test(message))
    return new GitSyncError('git:connection', provider);
  return new GitSyncError('git:failed', provider);
};

// A rename conflict needs both file names, while the conflict row has only one.
// Store the decision and checked names, and reconstruct the wording on read.
const rename = z.tuple([z.enum(['moved', 'large', 'unwritten', 'occupied']), z.string(), z.string()]);
export type Rename = z.infer<typeof rename>;
const maxReasons = 20;
const renames = z.array(rename).min(1).max(maxReasons);
const prefix = 'git:conflict:';
const file = (value: string) => repositoryFileName(value, 'the file');

export const renameConflict = (reasons: Rename[]): string | null => {
  if (!reasons.length) return null;
  return prefix + JSON.stringify(reasons.slice(0, maxReasons).map(([kind, from, to]) => [kind, file(from), file(to)]));
};

const guidance = ([kind, source, destination]: Rename) => {
  const path = file(source);
  const replacement = file(destination);
  if (kind === 'moved')
    return `The page of ${path} belongs in ${replacement} now, which this connection does not write. Use the Git version to keep ${path} as a page of its own, or the Nibleaf version to delete it.`;
  if (kind === 'occupied')
    return `${path} becomes ${replacement}, but the repository has another file there. With the Nibleaf version, ${replacement} is replaced and ${path} is deleted. With the Git version, both files stay.`;
  const reason = kind === 'large' ? 'the repository has another file there that is over 2 MB' : 'this connection does not write that file';
  return `${path} cannot be renamed to ${replacement}: ${reason}. Both files stay. Choose the text to keep in ${path}, or rename ${replacement} in the repository and commit again.`;
};

export const publicGitFailure = (value: string | null, status: string): string | null => {
  if (!value) return null;
  if (isGitFailureCode(value)) return value;
  if (status !== 'CONFLICT') return 'git:failed';
  if (value.startsWith(prefix)) {
    try {
      const reasons = renames.safeParse(JSON.parse(value.slice(prefix.length)));
      if (reasons.success) return `Git sync found a conflict. ${reasons.data.map(guidance).join(' ')}`;
    } catch {
      // A partial or unrecognized value still has the conflict list.
    }
  }
  return 'git:conflict';
};
