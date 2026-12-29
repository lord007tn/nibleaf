import { LOW_HELPFULNESS_RATE } from './pages';
import type { InsightsReader } from './reader';
import { CLICK_BASE, TERM_VISITORS, termStatistics } from './search';
import type { FailedSearchTerms, PageFeedbackVotes } from './types';

/** These run whenever someone opens a website's overview. The client stops
 * waiting at its request timeout; this stops the server from working on. */
const BUDGET = 'SETTINGS max_execution_time = 5';

/** Terms that failed at least twice: searches that found nothing, or searches
 * with results nobody opened, once three or more visitors searched the term. The
 * filter runs over every visible term, so a failing term outside the
 * most-searched ones counts. `visible` is the same rule as every other report (opt-in, distinct visitors). */
export const readFailedSearchTerms = async (reader: InsightsReader, limit: number): Promise<FailedSearchTerms> => {
  const noClicks = 'if(visitors >= 3 AND clickThroughRate = 0, unopenedSearches, 0)';
  const terms = await reader.rows<FailedSearchTerms['terms'][number]>(
    `${termStatistics(`, countIf(result_count > 0 AND NOT clicked AND ${CLICK_BASE}) AS unopenedSearches, ${TERM_VISITORS} AS visitors`)}
      SELECT termId, term, visits, zeroResultSearches AS zeroResults, ${noClicks} AS noClicks
      FROM term_statistics WHERE visible AND zeroResultSearches + ${noClicks} >= 2
      ORDER BY zeroResultSearches DESC, visits DESC, termId LIMIT {limit:UInt32} ${BUDGET}`,
    { limit },
  );
  return { meta: reader.meta(), terms };
};

/** The server refuses a parameter value over 128 KiB, so a long list is split.
 * Stays well below that: escaping can add to a path's size. */
const PATHS_PER_PARAM_BYTES = 90_000;
const splitPaths = (paths: string[]): string[][] => {
  const chunks: string[][] = [];
  let size = PATHS_PER_PARAM_BYTES;
  for (const path of paths) {
    // Two quotes and a comma around each.
    const bytes = Buffer.byteLength(path) + 3;
    if (size + bytes > PATHS_PER_PARAM_BYTES) {
      chunks.push([]);
      size = 0;
    }
    chunks.at(-1)?.push(path);
    size += bytes;
  }
  return chunks;
};

/** Votes on `paths` that most readers did not find helpful (see
 * `LOW_HELPFULNESS_RATE`). Anyone can send a vote for any path, so the query is
 * restricted to the website's own before the limit: made-up or deleted paths
 * would otherwise crowd real pages out. A vote must also have arrived within the
 * window: one dated ahead by its browser could otherwise outlast a dismissal
 * made after it. `voters` counts distinct visits that
 * voted not helpful; votes without a visit (no analytics consent) can't be told
 * apart, so together they count as one. */
export const readPageFeedbackVotes = async (reader: InsightsReader, paths: string[], limit: number): Promise<PageFeedbackVotes> => {
  if (paths.length === 0) return { meta: reader.meta(), pages: [] };
  const chunks = splitPaths(paths);
  const pages = await reader.rows<PageFeedbackVotes['pages'][number]>(
    `SELECT path, countIf(feedback = 'helpful') AS helpful, countIf(feedback = 'not_helpful') AS notHelpful,
      uniqExactIf(session_hash, feedback = 'not_helpful') + (countIf(feedback = 'not_helpful' AND session_hash IS NULL) > 0) AS voters
      FROM (${reader.human}) WHERE current AND event_name = 'feedback_submitted' AND feedback_target = 'page'
      AND received_at >= parseDateTime64BestEffort({from:String})
      AND (${chunks.map((_, index) => `path IN {paths_${index}:Array(String)}`).join(' OR ')})
      GROUP BY path HAVING helpful / (helpful + notHelpful) < {low_rate:Float64}
      ORDER BY voters DESC, notHelpful DESC, path LIMIT {limit:UInt32} ${BUDGET}`,
    { limit, low_rate: LOW_HELPFULNESS_RATE, ...Object.fromEntries(chunks.map((chunk, index) => [`paths_${index}`, chunk])) },
  );
  return { meta: reader.meta(), pages };
};
