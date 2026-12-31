import type { BetterAuthOptions } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { vi } from 'vitest';

// Exercise the production routes, plugin, attempt counter and rate rules. Only
// replace persistence, provisioning and delivery, and enable production limits.
vi.mock('better-auth', async (original) => {
  const actual = await original<typeof import('better-auth')>();
  return {
    ...actual,
    betterAuth: (options: BetterAuthOptions) =>
      actual.betterAuth({
        ...options,
        database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
        databaseHooks: { user: { create: { before: options.databaseHooks?.user?.create?.before } } },
        rateLimit: { ...options.rateLimit, enabled: true },
      }),
  };
});
