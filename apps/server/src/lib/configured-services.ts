import { keys as storageKeys } from '@nibleaf/storage/keys';
import { env } from '@/env';

/*
 * Which providers this server's settings select. Integrations and Server status
 * both read these, so they cannot disagree about what is set up.
 */

export const storageProviderId = () => {
  const provider = storageKeys().STORAGE_PROVIDER;
  if (provider === 's3') return 'amazon-s3' as const;
  if (provider === 'r2') return 'cloudflare-r2' as const;
  if (provider === 'b2') return 'backblaze-b2' as const;
  return provider;
};

/** Postmark wins when both are set, as it does in the worker. */
export const emailProviderId = () => (env.POSTMARK_API_KEY ? ('postmark' as const) : env.SMTP_URL ? ('smtp' as const) : null);

/** `incomplete`: Cloudflare is chosen, but its zone or token is missing. */
export const cloudflareDomains = (): 'ready' | 'incomplete' | 'not_chosen' => {
  if (env.CUSTOM_DOMAIN_PROVIDER !== 'cloudflare-saas') return 'not_chosen';
  return env.CLOUDFLARE_SAAS_ZONE_ID && env.CLOUDFLARE_SAAS_API_TOKEN ? 'ready' : 'incomplete';
};
