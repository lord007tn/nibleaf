import type { MessageKey, MessageVariables } from '@nibleaf/i18n';
import { ApiResponseError } from './client-helpers';

type Translate = (key: MessageKey, variables?: MessageVariables) => string;

// Stable server codes and detail reasons share this map. Keep each entry
// translated in EN/AR and covered through the existing action-specific caller.
// The promote refusals are keyed by code (`branch:*`). The `details.reason`
// lookup below is for errors that share a generic code and name their case in
// `details.reason` (e.g. a 409 `database:conflict` whose reason is a slug
// clash); a reason entry wins over its code.
const API_ERROR_MESSAGE_KEYS = new Map<string, MessageKey>([
  ['jwt_no_audience', 'settings.authentication.reader.jwtNoAudience'],
  ['jwt_used', 'settings.authentication.reader.jwtUsed'],
  ['jwt_reader_revoked', 'settings.authentication.reader.jwtRevoked'],
  ['jwt_two_readers', 'settings.authentication.reader.jwtTwoReaders'],
  ['emergency_changed', 'settings.authentication.reader.restoreEmergencyChanged'],
  ['mcp:preview_stale', 'publish.reviewChanged'],
  ['publish:busy', 'publish.busy'],
  ['page:revision_conflict', 'editor.conflict.body'],
  ['page:trash_unrestorable', 'editor.trash.unrestorable'],
  ['page:trash_too_large', 'editor.trash.tooLarge'],
  ['page:too_large', 'editor.pageTooLarge'],
  ['address_raced', 'editor.pageSettings.addressRaced'],
  ['slug_taken', 'editor.reorderSlugTaken'],
  ['structure_changed', 'editor.tree.structureChanged'],
  ['branch:main_changed', 'error.branchMainChanged'],
  ['branch:baseline_missing', 'error.branchBaselineMissing'],
  ['branch:importing', 'error.branchImporting'],
  ['promote_raced', 'error.promoteRaced'],
  ['branch:promote_timed_out', 'error.promoteTimedOut'],
  ['branch:promote_blocked', 'error.promoteBlocked'],
  ['proposal:page_not_live', 'proposals.notPublished'],
  ['proposal:page_deleted', 'proposals.pageDeleted'],
  ['publish_running', 'proposals.publishRunning'],
  ['proposal:revision_changed', 'proposals.changed'],
  ['proposal:closed', 'proposals.error.closed'],
  ['proposal:live_changed', 'proposals.error.liveChanged'],
  ['proposal:draft_conflict', 'proposals.draftConflict'],
  ['proposal:too_many_open', 'proposals.error.tooManyOpen'],
  ['proposal:reviewer_invalid', 'proposals.error.approverInvalid'],
  ['proposal:no_changes', 'proposals.error.noChanges'],
  ['proposal:not_reviewer', 'proposals.error.notApprover'],
]);

/**
 * Turn a failed request into a short, localized message a writer can act on.
 *
 * Server and network errors are English and technical ("fetch failed", Zod
 * paths, Prisma wording), so they are never shown as-is: the original error
 * goes to the console for debugging, and the toast says what happened in plain
 * words. Unknown failures fall back to the caller's action-specific message
 * (e.g. "Couldn't delete the page. Try again.").
 */
export function friendlyErrorMessage(
  t: Translate,
  error: unknown,
  fallbackKey: MessageKey,
  /** What a status means for this action, when the general wording would mislead
   *  (an invite's 409 is "already a member", not a concurrent edit). */
  statusKeys?: Partial<Record<number, MessageKey>>,
): string {
  console.error(error);
  if (error instanceof ApiResponseError) {
    if (error.code === 'page:address_conflict' && error.reason === 'locale_redirect_conflict')
      return t('editor.pageSettings.addressLocaleConflict', { path: String(error.details?.from ?? '') });
    if (error.code === 'page:address_conflict' && error.reason === 'user_redirect_conflict')
      return t('editor.pageSettings.addressUserRuleConflict', {
        path: String(error.details?.from ?? ''),
        destination: String(error.details?.to ?? ''),
      });
    if (error.code === 'page:redirect_invalid') {
      const issues = error.details?.issues;
      const limit = Array.isArray(issues) && issues.some((issue) => issue?.code === 'too-many-rules');
      return t(limit ? 'editor.pageSettings.addressRedirectLimit' : 'editor.pageSettings.addressRedirectInvalid');
    }
    // Shared code/reason messages take precedence over the caller's statusKeys.
    const messageKey = (error.reason ? API_ERROR_MESSAGE_KEYS.get(error.reason) : undefined) ?? API_ERROR_MESSAGE_KEYS.get(error.code ?? '');
    if (messageKey) return t(messageKey);
    const specific = statusKeys?.[error.status];
    if (specific) return t(specific);
    if (error.status === 401) return t('error.signedOut');
    if (error.status === 403) return t('error.noPermission');
    if (error.status === 404) return t('error.notFound');
    if (error.status === 409) return t('error.conflict');
    if (error.status === 413) return t('error.tooLarge');
    if (error.status === 429) return t('error.rateLimited');
    return t(fallbackKey);
  }
  // fetch() rejects with a TypeError when the request never reached the server.
  if (error instanceof TypeError) return t('error.network');
  return t(fallbackKey);
}

/** Why an earlier version could not be restored. The shared `publish:busy`
 *  message says to publish again, which is not what this person is doing. */
export const restoreErrorMessage = (t: Translate, error: unknown): string =>
  error instanceof ApiResponseError && error.code === 'publish:busy'
    ? t('publishes.restoreBusy')
    : friendlyErrorMessage(t, error, 'deploy.rollback.error');
