import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  connected: vi.fn(),
  analytics: vi.fn(),
  env: { POSTMARK_API_KEY: 'synthetic-configured-provider', EMAIL_DELIVERY_REQUIRED: true },
}));
vi.mock('@nibleaf/bullmq/queues', () => ({ queues: {} }));
vi.mock('@nibleaf/bullmq/workers', () => ({ getWorkerHealth: mocks.connected }));
vi.mock('@nibleaf/clickhouse', () => ({ getAnalyticsHealth: mocks.analytics }));
vi.mock('@getworkbench/hono', async () => {
  const { Hono } = await import('hono');
  return { workbench: () => new Hono() };
});
vi.mock('../../env', () => ({ env: mocks.env }));

import app, { inspectHeartbeat, setWorkerReady } from './handlers';

beforeEach(() => {
  mocks.connected.mockReset();
  mocks.analytics.mockResolvedValue({ configured: true, latencyMs: 1, status: 'ok' });
  mocks.env.POSTMARK_API_KEY = 'synthetic-configured-provider';
  mocks.env.EMAIL_DELIVERY_REQUIRED = true;
  setWorkerReady(false);
});

it('serves 503 before boot and does not initialize or probe workers through health', async () => {
  const response = await app.request('/health');
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ status: 'starting', queues: { status: 'unavailable' } });
  expect(mocks.connected).not.toHaveBeenCalled();
});

it('reports a lost worker connection as unavailable and recognizes recovery', async () => {
  setWorkerReady(true);
  mocks.connected
    .mockResolvedValueOnce([{ queue: 'email', ready: true, reason: 'ready' }])
    .mockResolvedValueOnce([{ queue: 'email', ready: false, reason: 'blocking-client-not-ready' }])
    .mockResolvedValueOnce([{ queue: 'email', ready: true, reason: 'ready' }]);
  expect((await app.request('/health')).status).toBe(200);
  const outage = await app.request('/health');
  expect(outage.status).toBe(503);
  expect(await outage.json()).toMatchObject({
    status: 'degraded',
    queues: { status: 'unavailable', workers: [{ queue: 'email', reason: 'blocking-client-not-ready' }] },
  });
  expect((await app.request('/health')).status).toBe(200);
});

it.each(['unavailable', 'migrating', 'schema_outdated', 'disabled'])('keeps core health ready when analytics is %s', async (status) => {
  setWorkerReady(true);
  mocks.connected.mockResolvedValue([{ queue: 'email', ready: true, reason: 'ready' }]);
  mocks.analytics.mockResolvedValue({ configured: status !== 'disabled', latencyMs: null, status });
  const response = await app.request('/health');
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ status: 'ok', analytics: { status } });
});

it.each([
  { required: true, status: 503, email: 'misconfigured' },
  { required: false, status: 200, email: 'disabled' },
])('reports a missing email provider as $email (required: $required)', async ({ required, status, email }) => {
  setWorkerReady(true);
  mocks.connected.mockResolvedValue([{ queue: 'email', ready: true, reason: 'ready' }]);
  mocks.env.POSTMARK_API_KEY = ' ';
  mocks.env.EMAIL_DELIVERY_REQUIRED = required;

  const response = await app.request('/health');
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ email: { status: email, provider: 'none', required } });
});

it('reports the same readiness in the heartbeat as in health, without connection details', async () => {
  setWorkerReady(true);
  mocks.connected.mockResolvedValue([{ queue: 'email', ready: false, reason: 'blocking-client-not-ready' }]);
  expect(await inspectHeartbeat()).toEqual({ revision: 'development', queues: 'unavailable', email: 'postmark' });

  mocks.connected.mockResolvedValue([{ queue: 'email', ready: true, reason: 'ready' }]);
  mocks.env.POSTMARK_API_KEY = ' ';
  expect(await inspectHeartbeat()).toEqual({ revision: 'development', queues: 'ok', email: 'misconfigured' });
  mocks.env.EMAIL_DELIVERY_REQUIRED = false;
  expect(await inspectHeartbeat()).toMatchObject({ email: 'disabled' });
});
