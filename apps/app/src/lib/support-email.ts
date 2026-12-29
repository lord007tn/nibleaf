import { env } from '@/env';

/** One bare address: dot-separated words, then at least two domain labels of 1–63 characters. */
const PLAIN_EMAIL = /^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
/** The image's reserved build markers. A pattern, because the startup script would replace a marker written out here. */
const RESERVED_MARKER = /nibleaf-runtime-[a-z]+\.invalid/i;

/** The image's startup script (scripts/configure-web-runtime.mjs) applies the same rule. */
const isPlainEmail = (value: string) => value.length <= 254 && value.indexOf('@') <= 64 && PLAIN_EMAIL.test(value) && !RESERVED_MARKER.test(value);

/** Where people on this server write for help. Undefined unless the operator set a plain address. */
export function supportEmail(): string | undefined {
  const address = env.VITE_SUPPORT_EMAIL?.trim();
  return address && isPlainEmail(address) ? address : undefined;
}
