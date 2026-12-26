import type { ReaderCheck } from '../model/results';

// Kept with the feature, not in the shared query-keys, which ships with published docs.
export const readerCheckKeys = {
  list: (projectId: string) => ['reader-checks', projectId, 'list'] as const,
  /** Every run of a site, whichever draft it checked: use for invalidation. */
  allResults: (projectId: string) => ['reader-checks', projectId, 'results'] as const,
  /** One run: its answer holds for exactly this draft and these questions. */
  results: (projectId: string, stateHash: string, checks: readonly ReaderCheck[]) =>
    ['reader-checks', projectId, 'results', stateHash, checks] as const,
};
