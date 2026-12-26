import { readdirSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { compareMigrations, type MigrationRecord, readMigrationStatus } from './migration-status';

const at = new Date('2026-12-01T00:00:00Z');
const applied = (name: string): MigrationRecord => ({ migration_name: name, finished_at: at, rolled_back_at: null });
const unfinished = (name: string): MigrationRecord => ({ migration_name: name, finished_at: null, rolled_back_at: null });
const rolledBack = (name: string): MigrationRecord => ({ migration_name: name, finished_at: null, rolled_back_at: at });

describe('compareMigrations', () => {
  it.each([
    ['up_to_date', ['1', '2'], [applied('1'), applied('2')]],
    ['pending', ['1', '2'], [applied('1')]],
    ['failed', ['1', '2'], [applied('1'), unfinished('2')]],
    ['database_newer', ['1'], [applied('1'), applied('2')]],
    // A failed migration blocks every later one, so it is reported first.
    ['failed', ['1', '2', '3'], [unfinished('1'), applied('9')]],
    // Applied on the second try: the rolled-back row stays in the table.
    ['up_to_date', ['1'], [rolledBack('1'), applied('1')]],
    ['pending', ['1'], [rolledBack('1')]],
  ] as const)('is %s for shipped %j', (expected, shipped, records) => {
    expect(compareMigrations(shipped, records)).toBe(expected);
  });
});

describe('readMigrationStatus', () => {
  const folder = new URL('../prisma/migrations', import.meta.url);
  const shipped = readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isDirectory());

  it('compares the migrations in this package, ignoring its lock file', async () => {
    const db = { $queryRaw: vi.fn(async () => shipped.map((entry) => applied(entry.name))) };
    expect(await readMigrationStatus(db as never)).toBe('up_to_date');
  });

  it('is unknown, without a query, when the build has no migrations folder', async () => {
    const db = { $queryRaw: vi.fn() };
    expect(await readMigrationStatus(db as never, new URL('./missing-folder', import.meta.url))).toBe('unknown');
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });
});
