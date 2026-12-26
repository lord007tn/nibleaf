import { matchedSearchSection as matchSection, parseSearchSections, type SearchPageSection } from '@nibleaf/search';
import { LruCache } from './lru';

/** Parsed sections per published page; a new deployment uses new keys. */
const parsedSections = new LruCache<string, SearchPageSection[]>(500);

/** The shared section match, reusing a published page's parsed sections. */
export const matchedSearchSection = (
  page: { title: string; content: string },
  query: string,
  /** Stable identity of this published page (deployment + page id) to reuse its parsed sections. */
  cacheKey?: string,
): ReturnType<typeof matchSection> =>
  matchSection(page, query, () => {
    const cached = cacheKey ? parsedSections.get(cacheKey) : undefined;
    if (cached) return cached;
    const sections = parseSearchSections(page.content);
    if (cacheKey) parsedSections.set(cacheKey, sections);
    return sections;
  });
