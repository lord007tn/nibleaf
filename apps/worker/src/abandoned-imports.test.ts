import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const remove = vi.hoisted(() => vi.fn());
vi.mock('@nibleaf/database', () => ({ removeAbandonedImports: remove }));

import { startAbandonedImportSweeper } from './abandoned-imports';

const INTERVAL = 15 * 60 * 1000;

describe('clean-up of stopped imports', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    remove.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('never runs twice at once, and runs again after one finished or failed', async () => {
    let finish: (removed: number) => void = () => undefined;
    const first = new Promise<number>((resolve) => {
      finish = resolve;
    });
    remove.mockReturnValueOnce(first).mockRejectedValueOnce(new Error('database down'));
    remove.mockResolvedValue(0);
    const timer = startAbandonedImportSweeper();
    await vi.advanceTimersByTimeAsync(INTERVAL * 2);
    expect(remove).toHaveBeenCalledTimes(1);
    finish(1);
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(remove).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(remove).toHaveBeenCalledTimes(3);
    clearInterval(timer);
  });
});
