import { Prisma, prisma } from '@nibleaf/database';
import { createLogger } from '@nibleaf/logger';
import { importStopped } from './import-draft';
import { describeError } from './importers/describe-error';

const log = createLogger({ module: 'import-staging' });

/**
 * A version with `importStagingAt` set belongs to a content import that has not
 * finished. While the import runs, this process keeps moving that time forward
 * for all of its versions. A time that stopped moving is how another process
 * knows the server that ran the import is gone (`removeAbandonedImports` in
 * @nibleaf/database, which waits a day).
 */
const REPORT_EVERY_MS = 60_000;

interface Run {
  projectId: string;
  ids: Set<string>;
  timer: NodeJS.Timeout;
  reporting: Promise<unknown> | null;
}

/** The imports running in this process, by their main staging version. */
const runs = new Map<string, Run>();

/** Mark a version in the transaction that creates it. Every mark is the
 *  database's time, so servers whose clocks differ agree on what is abandoned. */
export const markImportStaging = (tx: Prisma.TransactionClient, id: string) =>
  tx.$executeRaw`UPDATE "branch" SET "importStagingAt" = now() AT TIME ZONE 'utc' WHERE "id" = ${id}`;

/** Move the marks forward; answers how many of the versions still have one. `updatedAt` stays put. */
const renew = (ids: Iterable<string>) =>
  prisma.$executeRaw`UPDATE "branch" SET "importStagingAt" = now() AT TIME ZONE 'utc'
    WHERE "id" IN (${Prisma.join([...ids])}) AND "importStagingAt" IS NOT NULL`;

const report = (run: Run): Promise<unknown> => {
  run.reporting ??= renew(run.ids)
    .catch((error: unknown) =>
      log.warn(
        { projectId: run.projectId, stage: 'renew', cause: describeError(error) },
        'could not report a running import; it will be reported again',
      ),
    )
    .finally(() => {
      run.reporting = null;
    });
  return run.reporting;
};

export const startImportStaging = async (projectId: string, id: string) => {
  const run: Run = { projectId, ids: new Set([id]), timer: setInterval(() => void report(run), REPORT_EVERY_MS), reporting: null };
  run.timer.unref();
  runs.set(id, run);
  await report(run);
};

/** Another staging version of the same import. */
export const joinImportStaging = async (runId: string, id: string) => {
  const run = runs.get(runId);
  if (!run) return;
  run.ids.add(id);
  // A report already on its way does not include this version.
  await run.reporting;
  await report(run);
};

/** Stop reporting before the import's last transaction: a report that lands
 *  during it would make that transaction fail. One last report must reach every
 *  version of the import. If it does not, the import stops here. */
export const settleImportStaging = async (projectId: string, id: string) => {
  const run = runs.get(id);
  if (run) clearInterval(run.timer);
  runs.delete(id);
  await run?.reporting;
  const ids = run?.ids ?? new Set([id]);
  const renewed = await renew(ids).catch((error: unknown) => {
    log.warn({ projectId, stage: 'confirm', cause: describeError(error) }, 'could not confirm the versions of an import before its last step');
    return 0;
  });
  if (renewed !== ids.size) throw importStopped();
};

/** In the import's last transaction, after the project lock: every version it
 *  is about to use is still there and still its own. The rows stay locked. */
export const assertImportStaging = async (tx: Prisma.TransactionClient, projectId: string, ids: readonly string[]) => {
  const held = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "branch"
    WHERE "id" IN (${Prisma.join([...ids])}) AND "projectId" = ${projectId} AND "importStagingAt" IS NOT NULL ORDER BY "id" FOR UPDATE`;
  if (held.length !== ids.length) throw importStopped();
};

/** After a failed import: delete its staging versions. A version that a finished
 *  import already released has no mark, and stays. Answers how many it deleted.
 *  A failure is thrown, for `cleanUpImport` to log: the mark stays then, so nobody
 *  sees the versions and the clean-up removes them later. */
export const discardImportStaging = async (projectId: string, id: string, others: Iterable<string> = []): Promise<number> => {
  const run = runs.get(id);
  if (run) clearInterval(run.timer);
  runs.delete(id);
  await run?.reporting;
  const { count } = await prisma.branch.deleteMany({
    where: { id: { in: [id, ...others] }, projectId, isDefault: false, importStagingAt: { not: null } },
  });
  return count;
};
