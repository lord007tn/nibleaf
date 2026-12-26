import type { ReaderCheckTarget } from '@nibleaf/validators';

/** A saved question and the pages that answer it (GET …/reader-checks). */
export interface ReaderCheck {
  id: string;
  question: string;
  languageCode: string;
  targets: ReaderCheckTarget[];
}

export interface ReaderCheckLanding {
  level: 0 | 1 | 2 | 3;
  /** Position of the accepted page; null when it was not found. */
  rank: number | null;
  /** Where the accepted page opens, or the first result when it was not found. */
  lands: { pageId: string; title: string; path: string; languageCode: string; section: { id: string; title: string } | null } | null;
}

export interface ReaderCheckResult {
  id: string;
  change: 'improved' | 'slipped' | 'same' | 'none';
  problem: 'page-missing' | 'page-not-searchable' | 'language-not-served' | 'section-missing' | null;
  renamedSection: { pageId: string; fromId: string; id: string; title: string } | null;
  live: ReaderCheckLanding | null;
  draft: ReaderCheckLanding;
}

/** One run of every question (GET …/reader-checks/results). */
export type ReaderCheckResults =
  | { status: 'too-large' }
  | {
      status: 'ready';
      hasLiveVersion: boolean;
      accessMode: 'PUBLIC' | 'WORKSPACE' | 'READERS';
      results: ReaderCheckResult[];
    };

/** What needs attention first: problems, slipped, not found, improved, then the rest. */
const priority = (result: ReaderCheckResult | undefined): number => {
  if (!result) return 4;
  if (result.problem || result.renamedSection) return 0;
  if (result.change === 'slipped') return 1;
  if (result.draft.rank === null) return 2;
  return result.change === 'improved' ? 3 : 4;
};

/** A question to look at before publishing: a problem, a slip, or an answer search does not find. */
export const needsAttention = (result: ReaderCheckResult): boolean => priority(result) <= 2;

export const hasSlipped = (result: ReaderCheckResult): boolean => priority(result) === 1;

/** The questions in reading order, each with its result once there is one.
 *  `fixed` is an order of ids to hold instead, whatever the results say; a
 *  question it does not know (just added) comes first. */
export const orderChecks = (
  checks: readonly ReaderCheck[],
  results: readonly ReaderCheckResult[],
  fixed?: readonly string[],
): Array<{ check: ReaderCheck; result: ReaderCheckResult | undefined }> => {
  const byId = new Map(results.map((result) => [result.id, result]));
  const place = ({ check, result }: { check: ReaderCheck; result: ReaderCheckResult | undefined }) =>
    fixed ? fixed.indexOf(check.id) : priority(result);
  // Sorting is stable, so equal rows keep the order they were saved in.
  return checks.map((check) => ({ check, result: byId.get(check.id) })).sort((left, right) => place(left) - place(right));
};

/** A run's results for the questions that are the same in `after` as when it answered `before`. */
export const resultsStillTrue = (run: ReaderCheckResults, before: readonly ReaderCheck[], after: readonly ReaderCheck[]): ReaderCheckResults => {
  if (run.status !== 'ready') return run;
  const answered = new Set(before.map((check) => JSON.stringify(check)));
  const same = new Set(after.filter((check) => answered.has(JSON.stringify(check))).map((check) => check.id));
  return { ...run, results: run.results.filter((result) => same.has(result.id)) };
};

/** The saved answer with a renamed section pointed at its new heading. */
export const withRenamedSection = (
  targets: readonly ReaderCheckTarget[],
  renamed: NonNullable<ReaderCheckResult['renamedSection']>,
): ReaderCheckTarget[] =>
  targets.map((target) =>
    target.pageId === renamed.pageId && target.sectionId === renamed.fromId
      ? { pageId: target.pageId, sectionId: renamed.id, sectionTitle: renamed.title.slice(0, 300) }
      : target,
  );
