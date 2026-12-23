import { createHash } from 'node:crypto';
import { findApiMentions } from '@nibleaf/shared/api-mentions';
import type { StoredApiChanges } from '@nibleaf/shared/openapi-changes';
import { publicLanguages, type SiteSnapshot } from '@nibleaf/shared/site';
import type { PublishCheck } from './publish-checks';

/** At most this many mentions to review, and as many marked ones, in one
 *  answer, beside the other checks' own limit. */
const MAX_MENTIONS = 200;
const MAX_PER_PAGE = 10;
/** The longest one answer may look for mentions, all pages together: nothing
 *  else runs on this process meanwhile. Room for about 9 million characters of
 *  docs, or 11 times our own. Pages read to their end stay in the cache, so a
 *  larger site gets further with each answer. */
export const MENTION_BUDGET_MS = 1000;

/** The budget is used up. Says nothing about the pages, so it is safe to log. */
export class ApiMentionTimeout extends Error {
  readonly elapsedMs: number;

  constructor(elapsedMs: number) {
    super('Looking for outdated API names took too long');
    this.elapsedMs = Math.round(elapsedMs);
  }
}

/** Which changes a page mentions, by position in the list, and the text to find. */
type PageMentions = ReadonlyArray<{ index: number; text: string }>;

/** The most characters the remembered mentions may take, all sites together. */
export const MENTION_CACHE_CHARACTERS = 8_000_000;
/** A page with more than this is searched each time: it would push out many others. */
const MAX_ENTRY_CHARACTERS = MENTION_CACHE_CHARACTERS / 8;

/** The editor re-reads the checks after every autosave, so a page is searched
 *  once per site, content and change list. A page can mention every change in
 *  the list, each with a long path, so the entries are bounded by size. */
const cache = new Map<string, { mentions: PageMentions; characters: number }>();
let cachedCharacters = 0;
export const mentionCacheCharacters = (): number => cachedCharacters;

const sha256 = (text: string): string => createHash('sha256').update(text).digest('base64');

/** A copy of its own: a part of a string keeps the whole string, here the page, in memory. */
const detached = (text: string): string => Buffer.from(text).toString();

function forget(key: string): void {
  cachedCharacters -= cache.get(key)?.characters ?? 0;
  cache.delete(key);
}

/** Keep a page's mentions as the newest entry, and drop the oldest above the limit. */
function remember(key: string, mentions: PageMentions): void {
  forget(key);
  // With a fixed charge for each entry and each mention, so many small ones count too.
  const characters = mentions.reduce((sum, { text }) => sum + text.length + 50, key.length + 150);
  if (characters > MAX_ENTRY_CHARACTERS) return;
  cache.set(key, { mentions, characters });
  cachedCharacters += characters;
  for (const oldest of cache.keys()) {
    if (cachedCharacters <= MENTION_CACHE_CHARACTERS) break;
    forget(oldest);
  }
}

export const mentionKey = (pageId: string, changeKey: string): string => `${pageId}:${changeKey}`;

/**
 * Pages that mention a name or endpoint the API reference removed or changed,
 * in every published language. Always a warning. Only the default docs version:
 * a site has one API reference, and older versions describe the older API.
 * Mentions the team marked as intentional are listed apart. Throws
 * `ApiMentionTimeout` when the budget is used up: a part of the list would read
 * as all of it.
 */
export function collectApiMentionChecks(
  snapshot: SiteSnapshot,
  stored: StoredApiChanges,
  dismissed: ReadonlySet<string>,
  now: () => number = () => performance.now(),
): { checks: PublishCheck[]; intentional: PublishCheck[] } {
  const started = now();
  const checkTime = () => {
    const elapsed = now() - started;
    if (elapsed > MENTION_BUDGET_MS) throw new ApiMentionTimeout(elapsed);
  };
  const served = new Set(publicLanguages(snapshot.project.languages).map((language) => language.code));
  const version = snapshot.project.versions.find((candidate) => candidate.isDefault)?.id;
  // The whole list, not only the document's hash: it also holds servers and
  // changes from earlier documents.
  const list = sha256(JSON.stringify([snapshot.project.id, stored]));
  const checks: PublishCheck[] = [];
  const intentional: PublishCheck[] = [];
  for (const page of snapshot.pages) {
    if (page.kind !== 'PAGE' || page.hidden || page.versionId !== version || !served.has(page.languageCode)) continue;
    checkTime();
    const key = `${list}${sha256(page.content)}`;
    let mentions = cache.get(key)?.mentions;
    if (!mentions) {
      const positions = new Map(stored.changes.map((change, index) => [change.key, index]));
      mentions = findApiMentions(page.content, stored, checkTime).map(({ change, text }) => ({
        index: positions.get(change.key) ?? 0,
        text: detached(text),
      }));
    }
    remember(key, mentions);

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
