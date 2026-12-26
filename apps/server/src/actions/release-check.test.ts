import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ enabled: true, fetch: vi.fn() }));
vi.mock('@nibleaf/logger', () => ({ createLogger: () => ({ info: vi.fn() }) }));
vi.mock('@/lib/env-extras', () => ({
  envExtras: {
    get RELEASE_CHECK_ENABLED() {
      return mocks.enabled;
    },
  },
}));

/** A fresh module each time: the answer is cached in memory. */
const load = async () => {
  vi.resetModules();
  return (await import('./release-check')).checkRelease;
};
const manifest = (body: unknown) => mocks.fetch.mockResolvedValue(new Response(typeof body === 'string' ? body : JSON.stringify(body)));

beforeEach(() => {
  mocks.enabled = true;
  mocks.fetch.mockReset();
  vi.stubGlobal('fetch', mocks.fetch);
  vi.stubEnv('NIBLEAF_IMAGE_VERSION', 'v0.3.0');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('checkRelease', () => {
  it.each([
    ['v0.3.0', 'current'],
    ['v0.2.1', 'current'],
    ['v0.3.1', 'update_available'],
    ['v0.10.0', 'update_available'],
  ])('compares v0.3.0 with the latest release %s: %s', async (version, state) => {
    manifest({ version });
    expect(await (await load())()).toEqual({ state, latest: version, upgradeFirst: null });
  });

  it('treats a pre-release as older than its release', async () => {
    vi.stubEnv('NIBLEAF_IMAGE_VERSION', 'v0.3.0-rc.2');
    manifest({ version: 'v0.3.0' });
    expect(await (await load())()).toMatchObject({ state: 'update_available' });
  });

  it.each(['', 'development', 'sha-24070a8f0', '0.3.0'])('makes no comparison for a build without a release version (%j)', async (version) => {
    vi.stubEnv('NIBLEAF_IMAGE_VERSION', version);
    manifest({ version: 'v0.4.0', upgradeFrom: 'v0.3.0' });
    expect(await (await load())()).toEqual({ state: 'unknown_build', latest: 'v0.4.0', upgradeFirst: null });
  });

  it.each([
    ['v0.3.1', 'v0.3.1'],
    ['v0.3.0', null],
    ['v0.2.1', null],
    ['latest', null],
    [undefined, null],
  ])('with upgradeFrom %s, names %s as the release to install first', async (upgradeFrom, upgradeFirst) => {
    manifest({ version: 'v0.5.0', upgradeFrom });
    expect(await (await load())()).toEqual({ state: 'update_available', latest: 'v0.5.0', upgradeFirst });
  });

  it.each([
    ['a missing file', () => mocks.fetch.mockResolvedValue(new Response('Not Found', { status: 404 }))],
    ['a timeout', () => mocks.fetch.mockRejectedValue(new DOMException('timed out', 'TimeoutError'))],
    ['no network', () => mocks.fetch.mockRejectedValue(new TypeError('fetch failed'))],
    ['invalid JSON', () => manifest('<html>')],
    ['an unexpected version', () => manifest({ version: 'https://example.com' })],
    ['a file that is too large', () => manifest({ version: 'v0.4.0', padding: 'x'.repeat(17 * 1024) })],
  ])('is unavailable after %s', async (_name, arrange) => {
    arrange();
    expect(await (await load())()).toEqual({ state: 'unavailable' });
  });

  it('makes no request when turned off', async () => {
    mocks.enabled = false;
    expect(await (await load())()).toEqual({ state: 'disabled' });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('sends nothing about this server', async () => {
    manifest({ version: 'v0.3.0' });
    await (await load())();
    const [url, init] = mocks.fetch.mock.calls[0] ?? [];
    expect(url).toBe('https://github.com/lord007tn/nibleaf/releases/latest/download/self-host-release.json');
    expect(Object.keys(init)).toEqual(['signal']);
  });

  it('keeps an answer for six hours, a failure for ten minutes, and shares one request', async () => {
    vi.useFakeTimers();
    const checkRelease = await load();
    mocks.fetch.mockRejectedValueOnce(new TypeError('fetch failed'));
    expect(await Promise.all([checkRelease(), checkRelease()])).toEqual([{ state: 'unavailable' }, { state: 'unavailable' }]);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    manifest({ version: 'v0.3.0' });
    vi.advanceTimersByTime(9 * 60_000);
    expect(await checkRelease()).toEqual({ state: 'unavailable' });
    vi.advanceTimersByTime(2 * 60_000);
    expect(await checkRelease()).toMatchObject({ state: 'current' });
    vi.advanceTimersByTime(5 * 60 * 60_000);
    await checkRelease();
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    manifest({ version: 'v0.3.0' });
    vi.advanceTimersByTime(2 * 60 * 60_000);
    await checkRelease();
    expect(mocks.fetch).toHaveBeenCalledTimes(3);
  });
});
