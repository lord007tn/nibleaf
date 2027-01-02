const reasons = new Set([
  'repository_not_found',
  'repository_or_folder_not_found',
  'github_rate_limited',
  'github_unavailable',
  'no_pages',
  'import:failed',
  'publish:restored',
]);

export const isWebhookFailure = (value: unknown): value is string => typeof value === 'string' && reasons.has(value);
