import { LOW_HELPFULNESS_RATE } from './pages';
import type { InsightsReader } from './reader';
import { CLICK_BASE, termStatistics } from './search';
import type { FailedSearchTerms, PageFeedbackVotes } from './types';

/** These run whenever someone opens a website's overview. The client stops
 * waiting at its request timeout; this stops the server from working on. */
const BUDGET = 'SETTINGS max_execution_time = 5';

/** Terms that failed at least twice: searches that found nothing, or searches
 * with results nobody opened, once three or more visits searched the term. The filter runs over
 * every visible term, so a failing term outside the most-searched ones counts.
 * `visible` is the same rule as every other report (opt-in, distinct visits). */
export const readFailedSearchTerms = async (reader: InsightsReader, limit: number): Promise<FailedSearchTerms> => {
  const noClicks = 'if(visits >= 3 AND clickThroughRate = 0, unopenedSearches, 0)';
  const terms = await reader.rows<FailedSearchTerms['terms'][number]>(
    `${termStatistics(`, countIf(result_count > 0 AND NOT clicked AND ${CLICK_BASE}) AS unopenedSearches`)}
      SELECT termId, term, visits, zeroResultSearches AS zeroResults, ${noClicks} AS noClicks
      FROM term_statistics WHERE visible AND zeroResultSearches + ${noClicks} >= 2
      ORDER BY zeroResultSearches DESC, visits DESC, termId LIMIT {limit:UInt32} ${BUDGET}`,
    { limit },
  );
  return { meta: reader.meta(), terms };
};

/** Votes per page with at least one not helpful vote. `voters` counts distinct
 * visits that voted not helpful; votes without a visit (no analytics consent)
 * can't be told apart, so together they count as one. Mostly unhelpful pages
 * come first, so popular pages with a few such votes can't crowd them out. */
export const readPageFeedbackVotes = async (reader: InsightsReader, limit: number): Promise<PageFeedbackVotes> => {
  const pages = await reader.rows<PageFeedbackVotes['pages'][number]>(
    `SELECT path, countIf(feedback = 'helpful') AS helpful, countIf(feedback = 'not_helpful') AS notHelpful,
      uniqExactIf(session_hash, feedback = 'not_helpful') + (countIf(feedback = 'not_helpful' AND session_hash IS NULL) > 0) AS voters
      FROM (${reader.human}) WHERE current AND event_name = 'feedback_submitted' AND feedback_target = 'page' AND path != ''
      GROUP BY path HAVING notHelpful > 0
      ORDER BY helpful / (helpful + notHelpful) < {low_rate:Float64} DESC, voters DESC, notHelpful DESC, path LIMIT {limit:UInt32} ${BUDGET}`,
    { limit, low_rate: LOW_HELPFULNESS_RATE },
  );
  return { meta: reader.meta(), pages };
};
