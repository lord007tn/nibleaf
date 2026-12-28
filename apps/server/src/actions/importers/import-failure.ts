import { createLogger } from '@nibleaf/logger';
import { AppError } from '@/errors';
import { importTransactionFailure } from '../import-draft';
import type { ImporterSourceId, ImportProgress } from './types';

const log = createLogger({ module: 'imports' });

/** Error names whose message is written by the runtime, never quoted from the text it was reading.
 *  A JSON or YAML error quotes its input, and a Prisma validation error lists the values it was given. */
const OWN_WORDS = new Set(['AppError', 'ImportError', 'RangeError', 'TypeError']);
/** A Prisma error, a PostgreSQL state, or a system error. */
const KNOWN_CODE = /^(?:P\d{4}|(?=.*\d)[0-9A-Z]{5}|E[A-Z]{3,}|UND_ERR_[A-Z_]+)$/;
const MAX_MESSAGE = 400;

/** An error message without addresses or the value PostgreSQL and `new URL` quote at its end. */
const withoutValues = (message: string): string =>
  message
    .replace(/\b[a-z][a-z\d+.-]*:\/\/\S+/gi, '[address]')
    .replace(/(\bURL from) [\s\S]*$/, '$1 [value]')
    .replace(/: "[\s\S]*$/, ': [value]')
    .trim()
    .slice(-MAX_MESSAGE);

/** Where it was thrown. The message comes first in a stack and can hold anything, so it is cut off. */
const framesOf = ({ stack, message }: Error): string[] => {
  const start = stack?.indexOf(message) ?? -1;
  if (!stack || start < 0) return [];
  return stack
    .slice(start + message.length)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('at '))
    .slice(0, 6);
};

/** An error and its causes for the server log: what failed and where, never page text, tokens or addresses. */
export const describeCause = (error: unknown, depth = 0): Record<string, unknown> | undefined => {
  if (!error || typeof error !== 'object' || depth > 4) return undefined;
  const record = error as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === 'string' ? value : undefined);
  const name = text(record.name);
  const code = text(record.originalCode) ?? text(record.code);
  const message = text(record.message) ?? text(record.originalMessage);
  const meta = record.meta as Record<string, unknown> | null | undefined;
  const cause = describeCause(record.cause ?? meta?.driverAdapterError, depth + 1);
  const readable = OWN_WORDS.has(name ?? '') || KNOWN_CODE.test(code ?? '');
  const frames = error instanceof Error ? framesOf(error) : [];
  return {
    ...(name ? { name } : {}),
    ...(code ? { code } : {}),
    ...(text(record.kind) ? { kind: record.kind } : {}),
    ...(message ? { message: readable ? withoutValues(message) : '[withheld: it may quote the imported content]' } : {}),
    ...(frames.length > 0 ? { frames } : {}),
    ...(cause ? { cause } : {}),
  };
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
export const importFailure = (error: unknown, context: { projectId: string; importer: ImporterSourceId; progress: ImportProgress }): AppError => {
  const answer = answerTo(error, context.progress);
  if (answer.cause !== undefined || answer.status >= 500) {
    const { projectId, importer, progress } = context;
    const event = { projectId, importer, stage: progress.stage, answer: answer.code, cause: describeCause(answer.cause ?? answer) };
    if (answer.status >= 500) log.error(event, 'import failed');
    else log.warn(event, 'import refused');
  }
  return answer;
};
