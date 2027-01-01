import { createLogger } from '@nibleaf/logger';
import { AppError } from '@/errors';
import { importTransactionFailure } from '../import-draft';
import { describeError } from './describe-error';
import { importRelativePath, repositoryFileDetails } from './repository-file';
import type { ImporterSourceId, ImportProgress } from './types';

const log = createLogger({ module: 'imports' });

interface FailedImport {
  projectId: string;
  importer: ImporterSourceId | 'git';
  progress: ImportProgress;
}

/**
 * Delete the temporary versions of a failed import. Unless that is confirmed for
 * every one, their pages may still be there, so the answer must not promise that
 * nothing changed. `remove` answers how many it deleted, and throws when it fails.
 * The import's own error stays the one that is answered.
 */
export const cleanUpImport = async (
  { projectId, importer, progress }: FailedImport,
  expected: number,
  remove: () => Promise<number>,
): Promise<void> => {
  try {
    if ((await remove()) < expected) progress.mayHaveChanged = true;
  } catch (error) {
    progress.mayHaveChanged = true;
    log.error({ projectId, importer, stage: 'clean-up', cause: describeError(error) }, 'import clean-up failed');
  }
};

const LANGUAGE_TAG = /^[a-z]{2}(?:-[a-z]{2})?$/i;

/** What the details of an answer may hold, whoever wrote them. A reason is always a word from our own source. */
const checkedDetails = (details: Record<string, unknown>, include: boolean): Record<string, unknown> => {
  const kept: Record<string, unknown> = {};
  if (typeof details.reason === 'string' && /^[a-z_]{1,40}$/.test(details.reason)) kept.reason = details.reason;
  if (details.provider === 'github') kept.provider = details.provider;
  for (const key of ['limit', 'providerStatus', 'retryMinutes']) if (typeof details[key] === 'number') kept[key] = details[key];
  if (typeof details.mayHaveChanged === 'boolean') kept.mayHaveChanged = details.mayHaveChanged;
  for (const key of ['path', 'sourceFile']) {
    const value = details[key];
    if (typeof value !== 'string') continue;
    const path = include && key === 'path' ? importRelativePath(value) : repositoryFileDetails(value).path;
    if (path !== undefined) kept[key] = path;
  }
  if (Array.isArray(details.tags)) kept.tags = details.tags.filter((tag) => typeof tag === 'string' && LANGUAGE_TAG.test(tag));
  return kept;
};

/**
 * The last check before an answer leaves an import. Pages, versions and languages
 * are saved by code that other requests use too, whose answers name what a person
 * typed there. Here those names come from the imported source.
 */
const checkedAnswer = (answer: AppError): AppError => {
  const details = checkedDetails(answer.details ?? {}, answer.code === 'import:incomplete' && typeof answer.details?.sourceFile === 'string');
  // These two families write page titles and addresses into the message.
  const shared = /^(?:page|branch):/.test(answer.code);
  return new AppError({
    code: answer.code,
    message: shared ? 'The import could not be saved.' : answer.message,
    ...(Object.keys(details).length > 0 ? { details } : {}),
    ...(answer.entityType ? { entityType: answer.entityType } : {}),
  });
};

const answerTo = (error: unknown, { stage, mayHaveChanged }: ImportProgress): AppError => {
  try {
    return importTransactionFailure(error);
  } catch (answer) {
    if (answer instanceof AppError) {
      return answer.code === 'import:timed_out'
        ? new AppError({ code: answer.code, message: answer.message, cause: answer.cause, details: { mayHaveChanged } })
        : answer;
    }
    return new AppError({
      code: 'import:failed',
      message: 'The import stopped because of a problem on the server.',
      // A connection lost while the last step commits leaves its outcome unknown.
      details: { mayHaveChanged: mayHaveChanged || stage === 'promote' },
      cause: answer,
    });
  }
};

/**
 * The answer to an import, or a preview, that failed. An error that already is
 * an answer stays as it is. Whatever a person cannot see the reason for is
 * logged with the site, the importer and how far it got.
 */
export const importFailure = (error: unknown, context: FailedImport): AppError => {
  const answer = answerTo(error, context.progress);
  if (answer.cause !== undefined || answer.status >= 500) {
    const { projectId, importer, progress } = context;
    const event = { projectId, importer, stage: progress.stage, answer: answer.code, cause: describeError(answer.cause ?? error) };
    if (answer.status >= 500) log.error(event, 'import failed');
    else log.warn(event, 'import refused');
  }
  // The one-way importer saves pages as it goes. A conflict cannot undo earlier writes.
  if (context.importer === 'git' && answer.code === 'database:conflict') {
    return new AppError({
      code: answer.code,
      message: 'The import stopped because of another change. Check your pages before retrying.',
      details: { mayHaveChanged: true },
    });
  }
  // The global middleware logs 5xx answers too. Only our own diagnostic above may inspect the cause.
  return checkedAnswer(answer);
};
