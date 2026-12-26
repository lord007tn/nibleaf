import { getLocale, type MessageKey } from '@nibleaf/i18n';
import type { useT } from '@nibleaf/i18n/react';
import { ApiResponseError } from '@/hooks/api/client-helpers';
import { formatWait } from '@/lib/auth-errors';

export const importMayStillRun = (error: unknown): boolean =>
  !(error instanceof ApiResponseError) || (error.code === undefined && (error.status >= 502 || error.status === 408));

const REASONS = {
  repository_not_found: 'settings.import.reason.repositoryNotFound',
  github_unavailable: 'settings.import.reason.githubUnavailable',
  mintlify_config_missing: 'settings.import.reason.configMissing',
  no_pages: 'settings.import.reason.noPages',
  ghost_empty: 'settings.import.reason.ghostEmpty',
} as const satisfies Record<string, MessageKey>;

/**
 * Why the server refused an import, in the reader's language, for the reasons
 * listed here. Anything else is undefined and the caller says its own "failed":
 * the server's message is never shown, as it is English and may carry internals.
 * What a message names (a file, a `$ref`, a language) comes from the source being imported.
 */
export const importReasonMessage = (t: ReturnType<typeof useT>, error: unknown): string | undefined => {
  if (!(error instanceof ApiResponseError)) return undefined;
  const { reason, details } = error;
  if (reason === undefined) return undefined;
  if (Object.hasOwn(REASONS, reason)) return t(REASONS[reason as keyof typeof REASONS]);
  if (reason === 'github_rate_limited' && typeof details?.retryMinutes === 'number') {
    return t('settings.import.reason.rateLimited', { wait: formatWait(details.retryMinutes * 60, getLocale()) });
  }
  if (reason === 'invalid_json' && typeof details?.path === 'string') return t('settings.import.reason.invalidJson', { path: details.path });
  if (reason === 'unsupported_reference' && typeof details?.reference === 'string') {
    return t('settings.import.reason.unsupportedReference', { reference: details.reference });
  }
  if (reason === 'languages_missing' && Array.isArray(details?.languages)) {
    return t('settings.import.reason.languagesMissing', { languages: details.languages.join(', ') });
  }
  return undefined;
};
