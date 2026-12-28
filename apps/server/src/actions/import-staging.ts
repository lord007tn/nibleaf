import { Prisma, prisma } from '@nibleaf/database';
import { createLogger } from '@nibleaf/logger';

const log = createLogger({ module: 'import-staging' });

/**
 * A version with `importStagingAt` set belongs to a content import that has not
 * finished. While the import runs, this process keeps moving that time forward
 * for all of its versions. A time that stopped moving is how another process
 * knows the server that ran the import is gone (`removeAbandonedImports` in
 * @nibleaf/database, which waits an hour).
 */
const REPORT_EVERY_MS = 60_000;

interface Run {
  ids: Set<string>;
  timer: NodeJS.Timeout;
  reporting: Promise<unknown> | null;
}

/** The imports running in this process, by their main staging version. */
const runs = new Map<string, Run>();

const report = (run: Run): Promise<unknown> => {
  // The database's clock, so servers whose clocks differ agree. `updatedAt` stays put.
  run.reporting ??= prisma.$executeRaw`UPDATE "branch" SET "importStagingAt" = now() AT TIME ZONE 'utc'
    WHERE "id" IN (${Prisma.join([...run.ids])}) AND "importStagingAt" IS NOT NULL`
    .catch((error: unknown) => log.warn({ error }, 'could not report a running import; it will be reported again'))
    .finally(() => {
      run.reporting = null;
    });
  return run.reporting;
};

export const startImportStaging = async (id: string) => {
  const run: Run = { ids: new Set([id]), timer: setInterval(() => void report(run), REPORT_EVERY_MS), reporting: null };
  run.timer.unref();
  runs.set(id, run);
  await report(run);
};

/** Another staging version of the same import. */
export const joinImportStaging = (runId: string, id: string) => {
  runs.get(runId)?.ids.add(id);
};

/** Stop reporting before the import's last transaction: a report that lands
 *  during it would make that transaction fail. One last report leaves it an
 *  hour, far more than its timeout. */
export const settleImportStaging = async (id: string) => {
  const run = runs.get(id);
  if (!run) return;
  clearInterval(run.timer);
  runs.delete(id);
  await run.reporting;
  await report(run);
};

/** After a failed import: delete its staging versions. A version that a finished
 *  import already released has no mark, and stays. */
export const discardImportStaging = async (projectId: string, id: string, others: Iterable<string> = []) => {
  const run = runs.get(id);
  if (run) clearInterval(run.timer);
  runs.delete(id);
  await run?.reporting;
  await prisma.branch
    .deleteMany({ where: { id: { in: [id, ...others] }, projectId, isDefault: false, importStagingAt: { not: null } } })
    // The mark stays, so nobody sees them and the clean-up removes them later.
    .catch((error: unknown) => log.warn({ error, projectId }, 'could not delete the staging versions of a failed import'));
};
