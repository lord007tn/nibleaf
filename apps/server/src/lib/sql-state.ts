/**
 * Whether an error carries one of these PostgreSQL states. Prisma puts the state
 * in different places: on the error, in `meta` of a failed raw query (P2010), or
 * in the driver adapter's original error below either.
 */
export const carriesSqlState = (value: unknown, states: readonly string[], depth = 0): boolean => {
  if (!value || typeof value !== 'object' || depth > 4) return false;
  const record = value as Record<string, unknown>;
  if ([record.code, record.originalCode].some((code) => typeof code === 'string' && states.includes(code))) return true;
  return ['cause', 'meta', 'driverAdapterError'].some((key) => carriesSqlState(record[key], states, depth + 1));
};

const SERIALIZATION_FAILURE = '40001';
const DEADLOCK = '40P01';

/** PostgreSQL undid the transaction because of another write (a serialization
 *  failure or a deadlock): nothing was committed, and trying again is safe.
 *  Prisma reports it as P2034, or as P2010 when a raw query met it. */
export const isWriteConflict = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return (
    code === 'P2034' ||
    carriesSqlState(error, [SERIALIZATION_FAILURE, DEADLOCK]) ||
    (typeof message === 'string' && /deadlock detected/i.test(message))
  );
};

const QUERY_CANCELED = '57014';
const LOCK_NOT_AVAILABLE = '55P03';
const TOO_MANY_CONNECTIONS = '53300';

/** Prisma gives every transaction API error the code P2028, a programming
 *  mistake included; only the message tells them apart. gitbook.postgres.test.ts
 *  checks these words against the real client. */
const isTransactionApiError = (error: unknown, words: RegExp): boolean => {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  return code === 'P2028' && typeof message === 'string' && words.test(message);
};

/** The database had no room to start: no connection came free in time. */
export const isDatabaseBusy = (error: unknown): boolean =>
  isTransactionApiError(error, /unable to start a transaction in the given time/i) ||
  ['P2024', 'P2037'].includes(String((error as { code?: unknown } | null)?.code)) ||
  carriesSqlState(error, [TOO_MANY_CONNECTIONS]);

/** The transaction, a statement or a lock wait ran past its limit, and was undone. */
export const isDatabaseTimeout = (error: unknown): boolean =>
  isTransactionApiError(error, /expired transaction/i) || carriesSqlState(error, [QUERY_CANCELED, LOCK_NOT_AVAILABLE]);
