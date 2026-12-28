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
