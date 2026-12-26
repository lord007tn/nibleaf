import { readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { PrismaClient } from './client';

/**
 * How the database compares with the migrations this build ships:
 * - `failed`: one started and never finished (it may also still be running);
 * - `database_newer`: the database has migrations this build does not know;
 * - `pending`: this build ships migrations the database does not have.
 */
export type MigrationStatus = 'up_to_date' | 'pending' | 'failed' | 'database_newer' | 'unknown';

export interface MigrationRecord {
  migration_name: string;
  finished_at: Date | null;
  rolled_back_at: Date | null;
}

export const compareMigrations = (shipped: readonly string[], records: readonly MigrationRecord[]): MigrationStatus => {
  // A rolled-back attempt leaves its row behind, so a name counts as applied
  // when any of its rows finished.
  const applied = new Set(records.filter((row) => row.finished_at && !row.rolled_back_at).map((row) => row.migration_name));
  if (records.some((row) => !row.finished_at && !row.rolled_back_at && !applied.has(row.migration_name))) return 'failed';
  const known = new Set(shipped);
  if ([...applied].some((name) => !known.has(name))) return 'database_newer';
  return shipped.some((name) => !applied.has(name)) ? 'pending' : 'up_to_date';
};

/** Services run this package from source, so the folder resolves beside it in
 *  the image too. Rejects when the database cannot be read. */
export const readMigrationStatus = async (
  db: Pick<PrismaClient, '$queryRaw'>,
  folder: string | URL = new URL('../prisma/migrations', import.meta.url),
): Promise<MigrationStatus> => {
  const entries = await readdir(folder instanceof URL ? fileURLToPath(folder) : folder, { withFileTypes: true }).catch(() => []);
  // The folder also holds migration_lock.toml.
  const shipped = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  if (shipped.length === 0) return 'unknown';
  const records = await db.$queryRaw<MigrationRecord[]>`SELECT "migration_name", "finished_at", "rolled_back_at" FROM "_prisma_migrations"`;
  return compareMigrations(shipped, records);
};
