import { workbench } from '@getworkbench/hono';
import type { WorkerHeartbeat } from '@nibleaf/bullmq/heartbeat';
import { queues } from '@nibleaf/bullmq/queues';
import { getWorkerHealth } from '@nibleaf/bullmq/workers';
import { getAnalyticsHealth } from '@nibleaf/clickhouse';
import { Hono } from 'hono';
import { env } from '../../env';
import { resolveEmailDelivery } from '../../processors/email-delivery';

let workerReady = false;

export const setWorkerReady = (ready: boolean): void => {
  workerReady = ready;
};

/** The readiness both `/health` and the heartbeat report, so they cannot disagree. */
const inspectReadiness = async () => {
  const email = resolveEmailDelivery({
    postmarkApiKey: env.POSTMARK_API_KEY,
    smtpUrl: env.SMTP_URL,
    required: env.EMAIL_DELIVERY_REQUIRED,
  });
  const workers = workerReady ? await getWorkerHealth() : [];
  return { email, workers, queuesReady: workerReady && workers.length > 0 && workers.every((worker) => worker.ready) };
};

const revision = () => process.env.NIBLEAF_REVISION ?? 'development';

/** What the API may know about this worker (Server status, for server admins). */
export const inspectHeartbeat = async (): Promise<WorkerHeartbeat> => {
  const { email, queuesReady } = await inspectReadiness();
  return {
    revision: revision(),
    queues: queuesReady ? 'ok' : 'unavailable',
    email: email.provider ?? (email.required ? 'misconfigured' : 'disabled'),
  };
};

// Workbench — a modern BullMQ dashboard, mounted on the worker's Hono app at /jobs.
const workbenchAuth = env.WORKBENCH_USER && env.WORKBENCH_PASS ? { username: env.WORKBENCH_USER, password: env.WORKBENCH_PASS } : undefined;

const app = new Hono()
  .get('/health', async (ctx) => {
    const { email, workers, queuesReady } = await inspectReadiness();
    const ready = queuesReady && email.ready;
    const status = !workerReady ? 'starting' : ready ? 'ok' : 'degraded';

    const analytics = await getAnalyticsHealth();
    return ctx.json(
      {
        status,
        service: 'worker',
        revision: revision(),
        queues: { status: queuesReady ? 'ok' : 'unavailable', workers },
        email: {
          status: email.provider ? 'ok' : email.required ? 'misconfigured' : 'disabled',
          provider: email.provider ?? 'none',
          required: email.required,
        },
        analytics,
      },
      ready ? 200 : 503,
    );
  })
  .route(
    '/jobs',
    workbench({
      queues: Object.values(queues),
      title: 'Nibleaf Queues',
      // Workbench's optional alert manager creates its own Redis connection at
      // module load. Nibleaf deliberately disables Redis offline queuing, so
      // that eager startup can reject before Redis is ready and restart the
      // whole worker. The dashboard itself remains available without alerts.
      alerts: { enabled: false },
      ...(workbenchAuth ? { auth: workbenchAuth } : {}),
    }),
  );

export default app;
