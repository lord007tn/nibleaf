import { expect, it, vi } from 'vitest';

it('loads the service environment with empty operator settings', async () => {
  for (const key of ['SUPPORT_EMAIL', 'ABUSE_EMAIL', 'TERMS_URL', 'PRIVACY_URL']) vi.stubEnv(key, '');
  const { env } = await import('./env');
  expect(env.SUPPORT_EMAIL).toBeUndefined();
});
