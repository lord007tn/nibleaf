import { type ServerType, serve } from '@hono/node-server';
import { getQueueName, isQueueEnabled, QueueNames, scheduleExportMaintenance } from '@nibleaf/bullmq';
import { startWorkerHeartbeat } from '@nibleaf/bullmq/heartbeat';
import { bootWorkers, closeQueueEvents, closeQueues, closeWorkers } from '@nibleaf/bullmq/workers';
import { closeClickHouseClients, initializeClickHouseFn, startClickHouseBootMigrations } from '@nibleaf/clickhouse';
import { logger } from '@nibleaf/logger';
import { startAbandonedImportSweeper } from './abandoned-imports';
import { env } from './env';
import systemApp, { inspectHeartbeat, setWorkerReady } from './modules/system/handlers';
import { startPendingAssetUploadSweeper } from './pending-asset-uploads';
import { processors } from './processors';
import { recordDeferredEmailFailure } from './processors/email';
import { startDeploymentReaper } from './reaper';

process.on('unhandledRejection', (reason) => {
  logger.error({ err: reason instanceof Error ? reason : new Error(String(reason)) }, 'unhandled rejection');
  process.exit(1);
});
process.on('uncaughtException', (error) => {
  logger.error({ error }, 'uncaught exception');
  process.exit(1);
});

let server: ServerType | null = null;
let reaperTimer: NodeJS.Timeout | null = null;
let assetUploadTimer: NodeJS.Timeout | null = null;
let abandonedImportTimer: NodeJS.Timeout | null = null;
let stopHeartbeat: (() => void) | null = null;
let stopping = false;

async function main() {
  startClickHouseBootMigrations();
  void initializeClickHouseFn({ roles: ['reader', 'writer'] });
  server = serve({ port: env.WORKER_PORT, fetch: systemApp.fetch }, (info) => {
    logger.info(`Nibleaf worker ops server on http://localhost:${info.port}`);
    logger.info(`  health → http://localhost:${info.port}/health`);
    logger.info(`  jobs   → http://localhost:${info.port}/jobs`);
  });

  const workers = await bootWorkers(processors);
  workers.find((worker) => worker.name === getQueueName(QueueNames.EMAIL))?.on('failed', recordDeferredEmailFailure);
  if (isQueueEnabled(QueueNames.EXPORT)) {
    await scheduleExportMaintenance();
  }
  // Sweep deployments stranded by a crash mid-build back to FAILED.
  reaperTimer = startDeploymentReaper();
  assetUploadTimer = startPendingAssetUploadSweeper();
  abandonedImportTimer = startAbandonedImportSweeper();
  setWorkerReady(true);
  stopHeartbeat = startWorkerHeartbeat(inspectHeartbeat, (error) =>
    logger.warn(
      { error: error instanceof Error ? error.name : 'unknown' },
      'Worker heartbeat not written; Server status may show the worker as not responding',
    ),
  );
  logger.info('Queue workers started');
}

async function cleanup() {
  setWorkerReady(false);
  if (reaperTimer) {
    clearInterval(reaperTimer);
  }
  if (assetUploadTimer) clearInterval(assetUploadTimer);
  if (abandonedImportTimer) clearInterval(abandonedImportTimer);
  stopHeartbeat?.();
  await Promise.allSettled([closeWorkers(), closeQueueEvents(), closeQueues(), closeClickHouseClients()]);
  server?.close();
}

async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  setWorkerReady(false);
  logger.info({ signal }, 'shutting down worker');
  const deadline = setTimeout(() => {
    logger.error('Worker shutdown deadline exceeded; unfinished jobs remain for stalled-job recovery');
    process.exit(1);
  }, 30_000);
  deadline.unref();
  try {
    await cleanup();
    process.exit(0);
  } finally {
    clearTimeout(deadline);
  }
}

process.on('SIGTERM', () => {
  shutdown('SIGTERM').catch(() => process.exit(1));
});
process.on('SIGINT', () => {
  shutdown('SIGINT').catch(() => process.exit(1));
});

main().catch((error) => {
  logger.error({ error }, 'fatal worker startup error');
  process.exit(1);
});
