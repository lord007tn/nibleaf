import { afterEach, describe, expect, it, vi } from 'vitest';

describe('PUBLISHED_FILES_CHECK', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.resetModules();
  });
  const load = async (value: string) => {
    vi.resetModules();
    vi.stubEnv('PUBLISHED_FILES_CHECK', value);
    return (await import('./env')).env.PUBLISHED_FILES_CHECK;
  };

  it('is enforce unless it is set, and refuses a value it does not know', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(load('')).resolves.toBe('enforce');
    await expect(load('report')).resolves.toBe('report');
    await expect(load('off')).rejects.toThrow('Invalid environment variables');
  });
});
