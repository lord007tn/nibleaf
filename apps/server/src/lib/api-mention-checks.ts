import { createHash } from 'node:crypto';
import { findApiMentions } from '@nibleaf/shared/api-mentions';
import type { StoredApiChanges } from '@nibleaf/shared/openapi-changes';
import { publicLanguages, type SiteSnapshot } from '@nibleaf/shared/site';
import type { PublishCheck } from './publish-checks';

/** At most this many mentions to review, and as many marked ones, in one
 *  answer, beside the other checks' own limit. */
const MAX_MENTIONS = 200;
const MAX_PER_PAGE = 10;
/** Page text searched for the first time in one answer (about a second). A
 *  larger site is read over several: pages already read cost nothing. */
const MAX_NEW_CHARACTERS = 20_000_000;

/** Which changes a page mentions, by position in the list, and the text to find. */
type PageMentions = ReadonlyArray<{ index: number; text: string }>;

/** The editor re-reads the checks after every autosave, so a page is searched
 *  once per content and change list. Entries are a few short strings. */
const CACHE_LIMIT = 10_000;
const cache = new Map<string, PageMentions>();

export const mentionKey = (pageId: string, changeKey: string): string => `${pageId}:${changeKey}`;

/**
 * Pages that mention a name or endpoint the API reference removed or changed,
 * in every published language. Always a warning. Only the default docs version:
 * a site has one API reference, and older versions describe the older API.
 * Mentions the team marked as intentional are listed apart.
 */
export function collectApiMentionChecks(
  snapshot: SiteSnapshot,
  stored: StoredApiChanges,
  dismissed: ReadonlySet<string>,
): { checks: PublishCheck[]; intentional: PublishCheck[] } {
  const served = new Set(publicLanguages(snapshot.project.languages).map((language) => language.code));
  const version = snapshot.project.versions.find((candidate) => candidate.isDefault)?.id;
  const list = createHash('sha1')
    .update(JSON.stringify([stored.contentHash, stored.changes.map(({ key }) => key)]))
    .digest('base64');
  const checks: PublishCheck[] = [];
  const intentional: PublishCheck[] = [];
  let unread = MAX_NEW_CHARACTERS;
  for (const page of snapshot.pages) {
    if (page.kind !== 'PAGE' || page.hidden || page.versionId !== version || !served.has(page.languageCode)) continue;
    const key = `${list}${createHash('sha1').update(page.content).digest('base64')}`;
    let mentions = cache.get(key);
    if (mentions) cache.delete(key);
    else {
      if (unread <= 0) continue;
      unread -= page.content.length;
      const positions = new Map(stored.changes.map((change, index) => [change.key, index]));
      mentions = findApiMentions(page.content, stored).map(({ change, text }) => ({ index: positions.get(change.key) ?? 0, text }));
    }
    cache.set(key, mentions);
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value ?? '');

    let shown = 0;
    for (const { index, text } of mentions) {
      const change = stored.changes[index];
      if (!change) continue;
      const marked = dismissed.has(mentionKey(page.id, change.key));
      // A marked mention takes no place on its page: it would hide one to review.
      if (marked ? intentional.length >= MAX_MENTIONS : shown >= MAX_PER_PAGE || checks.length >= MAX_MENTIONS) continue;
      if (!marked) shown += 1;
      (marked ? intentional : checks).push({
        code: 'api-mention',
        severity: 'warning',
        pageId: page.id,
        versionId: page.versionId,
        languageCode: page.languageCode,
        title: page.title,
        path: page.path,
        detail: text,
        apiChange: {
          key: change.key,
          name: change.name,
          change: change.change,
          ...(change.from ? { from: change.from } : {}),
          ...(change.to ? { to: change.to } : {}),
          ...(change.suggestion ? { suggestion: change.suggestion } : {}),
        },
      });
    }
  }
  return { checks, intentional };
}
