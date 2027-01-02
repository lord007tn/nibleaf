import { describe, expect, it } from 'vitest';
import { QueueNames } from '../constants';
import { QUEUE_CONFIGS } from './queue';

describe('search queue retries', () => {
  it('keeps trying past an outage of five minutes', () => {
    const { attempts = 1, backoff } = QUEUE_CONFIGS[QueueNames.SEARCH].defaultJobOptions;
    expect(backoff).toEqual({ type: 'exponential', delay: 1000 });
    // BullMQ waits delay * 2^(n-1) after failed attempt n.
    const lastAttemptAt = 1000 * (2 ** (attempts - 1) - 1);
    expect(lastAttemptAt).toBe(511_000);
    expect(lastAttemptAt).toBeGreaterThan(5 * 60_000);
  });
});
