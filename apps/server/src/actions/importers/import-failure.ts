import { createLogger } from '@nibleaf/logger';
import { AppError } from '@/errors';
import { importTransactionFailure } from '../import-draft';
import { describeError } from './describe-error';
import type { ImporterSourceId, ImportProgress } from './types';

const log = createLogger({ module: 'imports' });

interface FailedImport {
  projectId: string;
  importer: ImporterSourceId;
  progress: ImportProgress;
}

/**
 * Delete the temporary version of a failed import. Unless that is confirmed, its
 * pages may still be there, so the answer must not promise that nothing changed.
 * The import's own error stays the one that is answered.
 */
export const cleanUpImport = async ({ projectId, importer, progress }: FailedImport, remove: () => Promise<{ count: number }>): Promise<void> => {
  try {
    const { count } = await remove();
    if (count === 0) progress.mayHaveChanged = true;
  } catch (error) {
    progress.mayHaveChanged = true;
    log.error({ projectId, importer, stage: 'clean-up', cause: describeError(error) }, 'import clean-up failed');
  }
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
    const event = { projectId, importer, stage: progress.stage, answer: answer.code, cause: describeError(answer.cause ?? answer) };
    if (answer.status >= 500) log.error(event, 'import failed');
    else log.warn(event, 'import refused');
  }
  return answer;
};
