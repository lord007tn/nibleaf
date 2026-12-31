import { expect, it, vi } from 'vitest';

it('names an invalid trusted proxy entry at startup', async () => {
  vi.stubEnv('TRUSTED_PROXY_ADDRESSES', '192.0.2.1,invalid-range');
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    await expect(import('../env.server')).rejects.toThrow();
    expect(JSON.stringify(error.mock.calls)).toContain('invalid-range');
  } finally {
    error.mockRestore();
    vi.unstubAllEnvs();
  }
});
