/** A warning belongs to one source. Ignore settings for inactive providers. */
export const sameGitImportSource = (a: Record<string, unknown>, b: Record<string, unknown>) => {
  const provider = a.provider ?? 'github';
  if (provider !== (b.provider ?? 'github') || (a.branch || 'main') !== (b.branch || 'main') || (a.path ?? '') !== (b.path ?? '')) return false;
  if (provider === 'git') return a.cloneUrl === b.cloneUrl;
  if (provider === 'gitlab' && (a.instanceUrl || 'https://gitlab.com') !== (b.instanceUrl || 'https://gitlab.com')) return false;
  return a.repo === b.repo;
};
