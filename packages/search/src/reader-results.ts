import { markdownLineKinds } from '@nibleaf/shared/markdown-code';
import { displayTitle } from '@nibleaf/shared/page-title';
import { extractHeadings, type Heading, type SnapshotPage } from '@nibleaf/shared/site';
import { normalizeArabicSearchText } from './arabic';
import { cleanSearchText } from './hybrid';
import type { SearchDoc, SearchHit } from './keyword';

// The steps around the keyword index that decide what a reader sees: which pages
// are searchable, how languages are merged and which section a hit opens. They
// are pure, so every caller that must match the public search can run them.

type ReaderSearchPage = Pick<
  SnapshotPage,
  'id' | 'kind' | 'title' | 'path' | 'languageCode' | 'description' | 'content' | 'icon' | 'hidden' | 'config'
>;

/** The search documents of the pages readers can find, in the shape `createDocIndex` takes. */
export const readerSearchDocs = (pages: readonly ReaderSearchPage[]): SearchDoc[] =>
  pages
    // Exclude pages we serve `<meta robots noindex>` for, so in-product search
    // never surfaces a page we've told crawlers to ignore.
    .filter((page) => page.kind === 'PAGE' && !page.hidden && !page.config?.seo?.noindex)
    .map((page) => ({
      id: page.id,
      title: displayTitle(page),
      path: page.path,
      description: page.description ?? '',
      // Include the sidebar label (if it differs from the title) so a search for
      // the short nav label still finds the page.
      headings: [page.config?.sidebarTitle?.trim(), ...extractHeadings(page.content).map((heading) => heading.text)].filter(Boolean).join(' '),
      content: page.content,
      icon: page.icon ?? undefined,
    }));

interface LanguageResult<Hit> {
  language: string;
  result: { hits: readonly Hit[] };
}

/**
 * Merge per-language search results into one list.
 *
 * Each language is searched in its own index, so raw scores do not compare
 * across languages: a term that is rare in the Arabic index (a CLI flag inside
 * a code span) outscores the exact English title it was copied from. So hits
 * are ordered by their rank within their own language, never by raw score:
 *
 * 1. The preferred language (the reader's, matched exactly: `pt-BR` is not
 *    `pt-PT`) fills the list first.
 * 2. A small share, `max(1, floor(limit / 4))`, stays reserved for the other
 *    languages when they have hits, spread across them by rank so each shows
 *    while the share allows. One slot always stays for the preferred language.
 * 3. Whatever the preferred language cannot fill goes to the others too.
 *
 * The preferred hits come first, then the others, grouped by language.
 */
export const mergeLanguageSearchHits = <Hit extends SearchHit>(
  perLanguage: ReadonlyArray<LanguageResult<Hit>>,
  limit: number,
  preferredLanguage?: string,
): Array<Hit & { language: string }> => {
  const ranked = perLanguage.flatMap(({ language, result }) => result.hits.map((hit, rank) => ({ hit: { ...hit, language }, rank })));
  const preferred = ranked.filter(({ hit }) => hit.language === preferredLanguage);
  // The other languages, best of each first, so a short share still reaches every language.
  const others = ranked
    .filter(({ hit }) => hit.language !== preferredLanguage)
    .sort((left, right) => left.rank - right.rank || right.hit.score - left.hit.score || left.hit.language.localeCompare(right.hit.language));
  const reserve = preferred.length === 0 ? 0 : Math.min(others.length, Math.max(1, Math.floor(limit / 4)), Math.max(0, limit - 1));
  const keptPreferred = preferred.slice(0, Math.max(0, limit - reserve));
  const keptOthers = others
    .slice(0, Math.max(0, limit - keptPreferred.length))
    .sort((left, right) => left.hit.language.localeCompare(right.hit.language) || left.rank - right.rank);
  return [...keptPreferred, ...keptOthers].map(({ hit }) => hit);
};

export interface SearchHitSection {
  /** DOM anchor of the heading (github-slugger, identical to the reader's ids). */
  id: string;
  title: string;
}

const SNIPPET_LENGTH = 180;
const HEADING_LINE = /^#{1,4}\s+\S/;

const normalize = (value: string): string => normalizeArabicSearchText(value).toLowerCase();

const queryTokens = (query: string): string[] =>
  normalize(query)
    .split(/\s+/)
    .filter((token) => token.length >= 2);

function normalizeWithOffsets(text: string): { value: string; offsets: number[] } {
  // Collected and joined once: appending one character at a time to a string is
  // quadratic in V8 on long sections.
  const chars: string[] = [];
  const offsets: number[] = [];
  for (let index = 0; index < text.length; index += 1) {
    for (const char of normalize(text[index] ?? '')) {
      chars.push(char);
      offsets.push(index);
    }
  }
  offsets.push(text.length);
  return { value: chars.join(''), offsets };
}

/** A preview of the section body around the first matching word, cut on whole words. */
function sectionSnippet(text: string, tokens: string[]): string {
  // Keep code text (a reader may search for a command) but drop the fence markers.
  if (text.length <= SNIPPET_LENGTH) return text;
  // Match in normalized text (no Arabic diacritics, folded alef forms), then map
  // the position back to the original text so the window stays on the match.
  const normalized = normalizeWithOffsets(text);
  const hit = tokens.map((token) => normalized.value.indexOf(token)).filter((index) => index >= 0);
  const anchor = hit.length > 0 ? (normalized.offsets[Math.min(...hit)] ?? 0) : 0;
  let start = Math.max(0, anchor - SNIPPET_LENGTH / 3);
  if (start > 0) {
    const space = text.indexOf(' ', start);
    start = space !== -1 && space < anchor ? space + 1 : start;
  }
  let end = Math.min(text.length, start + SNIPPET_LENGTH);
  if (end < text.length) {
    const space = text.lastIndexOf(' ', end);
    if (space > anchor) end = space;
  }
  return `${start > 0 ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}`;
}

export interface SearchPageSection {
  heading: Heading;
  text: string;
  /** Normalized heading and body text, so scoring does no per-query normalization. */
  headingText: string;
  bodyText: string;
}

/** Split a page body into sections, mirroring extractHeadings' line walk so the
 *  nth heading line maps to the nth extracted heading (and its anchor id). */
export function parseSearchSections(content: string): SearchPageSection[] {
  const headings = extractHeadings(content);
  const sections: Array<{ heading: Heading; lines: string[] }> = [];
  let index = 0;
  const lines = content.split('\n');
  // The same rules as extractHeadings, so a `#` line in code or an HTML block never becomes a section.
  const kinds = markdownLineKinds(lines);
  for (const [lineIndex, line] of lines.entries()) {
    if (kinds[lineIndex] === 'prose' && HEADING_LINE.test(line) && index < headings.length) {
      const heading = headings[index];
      index += 1;
      if (heading) sections.push({ heading, lines: [] });
      continue;
    }
    sections.at(-1)?.lines.push(line);
  }
  return sections.map((section) => {
    const text = cleanSearchText(section.lines.join('\n'));
    return { heading: section.heading, text, headingText: normalize(section.heading.text), bodyText: normalize(text) };
  });
}

/**
 * Finds the section of a page that a keyword query matched, so the reader can
 * jump straight to that heading, with a preview taken from that section.
 * Returns nothing when the page title already covers the query (the page itself
 * is the best target) or when the match is only in the introduction.
 */
export function matchedSearchSection(
  page: { title: string; content: string },
  query: string,
  /** Reads the page's sections, called only when the title does not cover the query. A caller may cache them. */
  readSections: () => SearchPageSection[] = () => parseSearchSections(page.content),
): { section: SearchHitSection; snippet: string } | undefined {
  const tokens = queryTokens(query);
  if (tokens.length === 0) return undefined;
  const title = normalize(page.title);
  if (tokens.every((token) => title.includes(token))) return undefined;

  // Score every section: a heading that names the whole query wins outright,
  // heading words weigh more than body words, and more matched words beat fewer.
  // Ties keep document order.
  let match: SearchPageSection | undefined;
  let bestScore = 0;
  for (const section of readSections()) {
    if (section.heading.depth <= 1) continue;
    const headingHits = tokens.filter((token) => section.headingText.includes(token)).length;
    const bodyHits = tokens.filter((token) => section.bodyText.includes(token)).length;
    if (headingHits + bodyHits === 0) continue;
    const score = (headingHits === tokens.length ? 100 : 0) + headingHits * 3 + bodyHits;
    if (score > bestScore) {
      match = section;
      bestScore = score;
    }
  }
  if (!match) return undefined;
  return { section: { id: match.heading.id, title: match.heading.text }, snippet: sectionSnippet(match.text, tokens) };
}

export type LocalizedSearchHit<Hit extends SearchHit = SearchHit> = Hit & { language: string; section?: SearchHitSection };

/**
 * Turn per-language keyword results into the list a reader sees: one list with
 * the preferred language first, each hit pointing at the section it matched and
 * previewing that section rather than the page's first mention.
 */
export const localizeSearchHits = <Hit extends SearchHit, Page extends { id: string; title: string; content: string }>(
  perLanguage: ReadonlyArray<LanguageResult<Hit>>,
  options: {
    query: string;
    limit: number;
    preferredLanguage?: string;
    pages: readonly Page[];
    /** Replaces the default section match, so a caller can reuse parsed sections. */
    matchSection?: (page: Page, query: string) => ReturnType<typeof matchedSearchSection>;
  },
): LocalizedSearchHit<Hit>[] => {
  const { query, limit, preferredLanguage, pages, matchSection = (page, text) => matchedSearchSection(page, text) } = options;
  const pageById = new Map(pages.map((page) => [page.id, page]));
  return mergeLanguageSearchHits(perLanguage, limit, preferredLanguage).map((hit) => {
    const page = pageById.get(hit.id);
    const match = page ? matchSection(page, query) : undefined;
    return match ? { ...hit, section: match.section, snippet: match.snippet || hit.snippet } : hit;
  });
};
