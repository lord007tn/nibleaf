import { plainEmail } from '@nibleaf/shared/operator-settings';

export function supportEmail(): string | undefined {
  return plainEmail(import.meta.env.VITE_SUPPORT_EMAIL);
}

export function abuseEmail(): string | undefined {
  return plainEmail(import.meta.env.VITE_ABUSE_EMAIL) ?? supportEmail();
}
