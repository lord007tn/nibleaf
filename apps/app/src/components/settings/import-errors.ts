import { getLocale, type MessageKey } from '@nibleaf/i18n';
import type { useT } from '@nibleaf/i18n/react';
import { ApiResponseError } from '@/hooks/api/client-helpers';
import { formatWait } from '@/lib/auth-errors';

export const importMayStillRun = (error: unknown): boolean =>
  !(error instanceof ApiResponseError) || (error.code === undefined && (error.status >= 502 || error.status === 408));

/** An import that ran out of time or met a problem on the server: what happened, whether anything changed, and what to do. */
export const importStoppedMessage = (error: unknown): MessageKey | undefined => {
  if (!(error instanceof ApiResponseError)) return undefined;
  // Only an explicit "no" promises that nothing changed.
  const unchanged = error.details?.mayHaveChanged === false;
  if (error.code === 'import:timed_out') return unchanged ? 'settings.import.timedOut' : 'settings.import.timedOutCheck';
  if (error.code === 'import:failed') return unchanged ? 'settings.import.failed' : 'settings.import.failedCheck';
  return undefined;
};

const REASONS = {
  repository_not_found: 'settings.import.reason.repositoryNotFound',
  repository_or_folder_not_found: 'settings.import.reason.repositoryOrFolderNotFound',
  github_unavailable: 'settings.import.reason.githubUnavailable',
  mintlify_config_missing: 'settings.import.reason.configMissing',
  no_pages: 'settings.import.reason.noPages',
  ghost_empty: 'settings.import.reason.ghostEmpty',
  unsupported_reference: 'settings.import.reason.unsupportedReference',
} as const satisfies Record<string, MessageKey>;

export const importReasonKey = (reason: string): MessageKey | undefined =>
  Object.hasOwn(REASONS, reason) ? REASONS[reason as keyof typeof REASONS] : undefined;

/** Any two-letter Ghost tag reads as a language, so an export can have many. */
const MAX_TAGS_SHOWN = 10;

/**
 * Why the server refused an import, in the reader's language, for the reasons
 * listed here. Anything else is undefined and the caller says its own "failed":
 * the server's message is never shown, as it is English and may carry internals.
 * The server names a file only when it is a plain relative repository path.
 */
export const importReasonMessage = (t: ReturnType<typeof useT>, error: unknown): string | undefined => {
  if (!(error instanceof ApiResponseError)) return undefined;
  const { reason, details } = error;
  if (reason === undefined) return undefined;
  const key = importReasonKey(reason);
  if (key) return t(key);
  if (reason === 'github_rate_limited' && typeof details?.retryMinutes === 'number') {
    return t('settings.import.reason.rateLimited', { wait: formatWait(details.retryMinutes * 60, getLocale()) });
  }
  if (reason === 'invalid_json' && typeof details?.path === 'string') return t('settings.import.reason.invalidJson', { path: details.path });
  if (reason === 'languages_missing' && Array.isArray(details?.tags)) {
    const tags = details.tags.filter((tag) => typeof tag === 'string');
    if (tags.length === 0) return undefined;
    const more = tags.length > MAX_TAGS_SHOWN ? '…' : '';
    return t('settings.import.reason.languagesMissing', { tags: tags.slice(0, MAX_TAGS_SHOWN).join(', ') + more });
  }
  return undefined;
};
