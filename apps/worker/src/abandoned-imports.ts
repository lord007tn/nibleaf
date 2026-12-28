import { removeAbandonedImports } from '@nibleaf/database';
import { logger } from '@nibleaf/logger';

const SWEEP_INTERVAL_MS = 15 * 60 * 1000;

/** Remove what an import left when its server stopped, also on sites that never
 *  import again. A site's next import does the same for that site. */
const sweepAbandonedImports = async (): Promise<void> => {
  try {
    const removed = await removeAbandonedImports();
    if (removed > 0) logger.info({ removed }, 'removed versions of imports that stopped');
  } catch (error) {
    logger.warn({ error }, 'removing versions of stopped imports will be tried again');
  }
};

/** Once on boot, then on an interval. */
export const startAbandonedImportSweeper = (): NodeJS.Timeout => {
  const timer = setInterval(() => void sweepAbandonedImports(), SWEEP_INTERVAL_MS);
  timer.unref();
  void sweepAbandonedImports();
  return timer;
};
