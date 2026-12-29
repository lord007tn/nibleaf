import { existsSync } from 'node:fs';
import { constants } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Prisma } from '@nibleaf/database';
import { AppError } from '@/errors';

/**
 * What the server log may say about an error met during an import. An error's
 * message, path or values can hold the imported content or a token, so none of
 * them is ever written: only its class, its code, our own words for that code,
 * and where in our own source it was thrown. Each is looked up in a list, since
 * a value from the source can have the shape of any name.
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
  ['ERR_INVALID_URL', 'an address is not valid'],
  ['UND_ERR_CONNECT_TIMEOUT', TIMED_OUT],
  ['UND_ERR_HEADERS_TIMEOUT', TIMED_OUT],
  ['UND_ERR_BODY_TIMEOUT', TIMED_OUT],
  ['UND_ERR_SOCKET', CLOSED],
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

type Fields = Record<string, unknown>;
const record = (value: unknown): Fields | undefined => (value && typeof value === 'object' ? (value as Fields) : undefined);

/** The error classes of the runtime and of what the importers use. Any other is logged as `Error`. */
const CLASS_NAMES = new Set([
  ...[
    'Error',
    'TypeError',
    'RangeError',
    'SyntaxError',
    'ReferenceError',
    'URIError',
    'AggregateError',
    'AbortError',
    'TimeoutError',
    'DOMException',
  ],
  ...['PrismaClientKnownRequestError', 'PrismaClientUnknownRequestError', 'PrismaClientValidationError', 'PrismaClientInitializationError'],
  ...['PrismaClientRustPanicError', 'TransactionManagerError', 'DriverAdapterError', 'DatabaseError'],
  ...['AppError', 'ImportError', 'GhostExportError', 'HttpError', 'RequestError', 'YAMLParseError', 'ZodError', 'NoSuchKey', 'S3ServiceException'],
]);

/** A Prisma code is four digits, and a PostgreSQL state starts with one of PostgreSQL's own classes. */
const PRISMA_CODE = /^P\d{4}$/;
const SQL_STATE = /^(?:0[0-9ABFLPZ]|2[0-9BDF]|3[489BDF]|4[024]|5[345678]|F0|HV|P0|XX)[0-9A-Z]{3}$/;

const codeOf = (error: Fields): string | undefined => {
  // Our own errors take their code from a fixed list.
  if (error instanceof AppError) return error.code;
  return [error.originalCode, error.code].find(
    (code): code is string =>
      typeof code === 'string' && (DESCRIPTIONS.has(code) || Object.hasOwn(constants.errno, code) || PRISMA_CODE.test(code) || SQL_STATE.test(code)),
  );
};

/** The model and the fields of a failed constraint, as far as our own schema has them. */
const schemaNamesOf = (error: Fields, meta: Fields | undefined): Pick<ErrorDescription, 'model' | 'fields'> => {
  const model = Object.values(Prisma.ModelName).find((name) => name === meta?.modelName);
  const target = meta?.target ?? record(error.constraint)?.fields;
  if (!Array.isArray(target)) return model ? { model } : {};
  const known = new Set((model ? [model] : Object.values(Prisma.ModelName)).flatMap((name) => Object.keys(Prisma[`${name}ScalarFieldEnum`])));
  // PostgreSQL puts a name with capitals in quotes.
  const fields = target.flatMap((field) => (typeof field === 'string' ? [field.replaceAll('"', '')] : [])).filter((field) => known.has(field));
  return { ...(model ? { model } : {}), ...(fields.length > 0 ? { fields } : {}) };
};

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

export const describeError = (value: unknown, depth = 0): ErrorDescription | undefined => {
  const error = record(value);
  if (!error || depth > 4) return undefined;
  const meta = record(error.meta);
  const code = codeOf(error);
  const name = typeof error.name === 'string' ? (CLASS_NAMES.has(error.name) ? error.name : 'Error') : undefined;
  const { model, fields } = meta || error.constraint ? schemaNamesOf(error, meta) : {};
  const at = framesOf(error.stack);
  // A failed raw query can carry the PostgreSQL state alone.
  const state = typeof meta?.code === 'string' && SQL_STATE.test(meta.code) ? meta.code : undefined;
  const cause = describeError(error.cause ?? meta?.driverAdapterError ?? (state ? { code: state } : undefined), depth + 1);
  return {
    ...(name ? { name } : {}),
    ...(code ? { code } : {}),
    description: descriptionOf(code, error.message),
    ...(model ? { model } : {}),
    ...(fields ? { fields } : {}),
    ...(at.length > 0 ? { at } : {}),
    ...(cause ? { cause } : {}),
  };
};
