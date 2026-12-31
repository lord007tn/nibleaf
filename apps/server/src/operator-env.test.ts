import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

it('loads the service environment with empty operator settings', async () => {
  for (const key of ['SUPPORT_EMAIL', 'ABUSE_EMAIL', 'TERMS_URL', 'PRIVACY_URL']) vi.stubEnv(key, '');
  const { env } = await import('./env');
  expect(env.SUPPORT_EMAIL).toBeUndefined();
});

it('warns once and ignores an unsafe support address', async () => {
  vi.stubEnv('SUPPORT_EMAIL', 'help@test.example\nBcc:someone@test.example');
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const { env } = await import('./env');
  expect(env.SUPPORT_EMAIL).toBeUndefined();
  expect(warn.mock.calls.filter(([message]) => String(message).includes('SUPPORT_EMAIL'))).toHaveLength(1);
});

it('accepts a plain address', async () => {
  vi.stubEnv('SUPPORT_EMAIL', 'local@example.test');
  const { env } = await import('./env');
  expect(env.SUPPORT_EMAIL).toBe('local@example.test');
});
