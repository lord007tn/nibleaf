import { trustedProxyAddresses } from '@nibleaf/shared/trusted-proxy';
import { createEnv } from '@t3-oss/env-core';
import { z } from 'zod';

export const serverEnv = createEnv({
  server: {
    TRUSTED_PROXY_ADDRESSES: trustedProxyAddresses,
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4315),
    NITRO_PORT: z.coerce.number().int().positive().optional(),
    VITE_APP_URL: z.url().optional(),
  },
  runtimeEnv: process.env,
  emptyStringAsUndefined: true,
});
