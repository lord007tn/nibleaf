// Kept with the feature, not in the shared query-keys, which ships with published docs.
export const proposalKeys = {
  /** The open and the closed list: use for invalidation. */
  lists: (projectId: string) => ['change-proposals', projectId, 'list'] as const,
  list: (projectId: string, status: 'open' | 'closed') => ['change-proposals', projectId, 'list', status] as const,
  base: (projectId: string, pageId: string) => ['change-proposals', projectId, 'base', pageId] as const,
  detail: (projectId: string, id: string) => ['change-proposals', projectId, 'detail', id] as const,
};
