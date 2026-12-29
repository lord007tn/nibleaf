import { env } from '@/env';

/** One bare address. The image's startup script (scripts/configure-web-runtime.mjs) applies the same rule. */
const PLAIN_EMAIL = /^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

/** Where people on this server write for help. Undefined unless the operator set a plain address. */
export function supportEmail(): string | undefined {
  const address = env.VITE_SUPPORT_EMAIL?.trim();
  return address && PLAIN_EMAIL.test(address) ? address : undefined;
}
