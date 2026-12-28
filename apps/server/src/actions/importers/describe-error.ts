import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * What the server log may say about an error met during an import. An error's
 * message, path or values can hold the imported content or a token, so none of
 * them is ever written: only its class, its code, our own words for that code,
 * and where in our own source it was thrown.
 */
interface ErrorDescription {
  name?: string;
  code?: string;
  description: string;
  /** Prisma's model, and the fields a constraint is on. */
  model?: string;
  fields?: string[];
  at?: string[];
  cause?: ErrorDescription;
}

const UNREACHABLE = 'the database or service could not be reached';
const CLOSED = 'the connection was closed';
const TIMED_OUT = 'the connection timed out';
const NO_CONNECTION = 'no database connection came free';
const NOT_UNIQUE = 'a value that must be unique already exists';
const MISSING_ROW = 'a row this one refers to does not exist';
const WRITE_CONFLICT = 'another write came first';
const TOO_LONG = 'a value is too long for its column';

/** Prisma codes, PostgreSQL states and system errors, in our own words. */
const DESCRIPTIONS = new Map([
  ['P1001', UNREACHABLE],
  ['P1002', TIMED_OUT],
  ['P1008', TIMED_OUT],
  ['P1017', CLOSED],
  ['P2000', TOO_LONG],
  ['P2002', NOT_UNIQUE],
  ['P2003', MISSING_ROW],
  ['P2010', 'a raw query failed'],
  ['P2024', NO_CONNECTION],
  ['P2025', 'a row to change was not found'],
  ['P2034', WRITE_CONFLICT],
  ['P2037', NO_CONNECTION],
  ['22001', TOO_LONG],
  ['22021', 'the text holds a character PostgreSQL cannot store'],
  ['22P02', 'a value has the wrong format'],
  ['22P05', 'the JSON holds a character PostgreSQL cannot store'],
  ['23502', 'a required value is missing'],
  ['23503', MISSING_ROW],
  ['23505', NOT_UNIQUE],
  ['40001', WRITE_CONFLICT],
  ['40P01', 'two writes waited for each other'],
  ['53100', 'the database disk is full'],
  ['53300', NO_CONNECTION],
  ['55P03', 'a lock did not come free'],
  ['57014', 'a statement was cancelled or ran too long'],
  ['57P01', CLOSED],
  ['ECONNREFUSED', UNREACHABLE],
  ['ENOTFOUND', UNREACHABLE],
  ['ECONNRESET', CLOSED],
  ['EPIPE', CLOSED],
  ['ETIMEDOUT', TIMED_OUT],
  ['ENOENT', 'a file was not found'],
  ['EACCES', 'a file could not be opened'],
  ['ENOSPC', 'the disk is full'],
]);

/** P2028 covers all of these; only Prisma's own message tells them apart. It is read here, not logged. */
const TRANSACTION_ERRORS: ReadonlyArray<[RegExp, string]> = [
  [/expired transaction/i, 'the transaction ran out of time'],
  [/unable to start a transaction/i, NO_CONNECTION],
  [/transaction already closed/i, 'a transaction was used after it had closed'],
  [/transaction not found/i, 'a transaction was not found'],
];

const descriptionOf = (code: string | undefined, message: unknown): string => {
  if (code === 'P2028' && typeof message === 'string') return TRANSACTION_ERRORS.find(([words]) => words.test(message))?.[1] ?? 'unrecognised';
  return DESCRIPTIONS.get(code ?? '') ?? 'unrecognised';
};

const matching = (value: unknown, shape: RegExp): string | undefined => (typeof value === 'string' && shape.test(value) ? value : undefined);
const CLASS_NAME = /^[A-Za-z]{1,60}$/;
/** A Prisma code, a PostgreSQL state, a system error, or one of our own (`storage:error`). */
const CODE = /^(?:P\d{4}|(?=.*\d)[0-9A-Z]{5}|E[A-Z]{3,20}|(?:ERR|UND_ERR)_[A-Z_]{1,40}|[a-z]{2,20}:[a-z_]{2,40})$/;
const SQL_STATE = /^(?=.*\d)[0-9A-Z]{5}$/;
const FIELD = /^[A-Za-z_]\w{0,60}$/;

/** The folder that holds `apps` and `packages`, in the repository and in the image. */
const ROOT = fileURLToPath(import.meta.url)
  .replaceAll('\\', '/')
  .replace(/apps\/server\/(?:src|dist)\/.*$/, '');
const OWN_FILE = /^(?:apps|packages)\/[\w-]+\/(?:src|dist)\/[\w./-]+\.[cm]?[jt]sx?$/;
const MAX_FRAMES = 6;

/** `apps/server/src/file.ts:12` for each frame in our own source. A message can
 *  hold lines that look like frames, so the file must be one that is really there. */
const framesOf = (stack: unknown): string[] => {
  if (typeof stack !== 'string') return [];
  const frames: string[] = [];
  for (const line of stack.split('\n')) {
    const [, location = '', row] = /^\s*at (?:.*\()?(.+?):(\d+):\d+\)?$/.exec(line) ?? [];
    const file = location.replaceAll('\\', '/').replace(process.platform === 'win32' ? /^file:\/{3}/ : /^file:\/\//, '');
    if (!file.startsWith(ROOT)) continue;
    const own = file.slice(ROOT.length);
    if (!OWN_FILE.test(own) || own.includes('..') || !existsSync(file)) continue;
    if (frames.push(`${own}:${row}`) === MAX_FRAMES) break;
  }
  return frames;
};

type Fields = Record<string, unknown>;
const record = (value: unknown): Fields | undefined => (value && typeof value === 'object' ? (value as Fields) : undefined);

export const describeError = (value: unknown, depth = 0): ErrorDescription | undefined => {
  const error = record(value);
  if (!error || depth > 4) return undefined;
  const meta = record(error.meta);
  const code = matching(error.originalCode, CODE) ?? matching(error.code, CODE);
  const name = matching(error.name, CLASS_NAME);
  const model = matching(meta?.modelName, CLASS_NAME);
  const target = meta?.target ?? record(error.constraint)?.fields;
  const fields = Array.isArray(target) ? target.flatMap((field) => matching(field, FIELD) ?? []) : [];
  const at = framesOf(error.stack);
  // A failed raw query can carry the PostgreSQL state alone.
  const state = matching(meta?.code, SQL_STATE);
  const cause = describeError(error.cause ?? meta?.driverAdapterError ?? (state ? { code: state } : undefined), depth + 1);
  return {
    ...(name ? { name } : {}),
    ...(code ? { code } : {}),
    description: descriptionOf(code, error.message),
    ...(model ? { model } : {}),
    ...(fields.length > 0 ? { fields } : {}),
    ...(at.length > 0 ? { at } : {}),
    ...(cause ? { cause } : {}),
  };
};
