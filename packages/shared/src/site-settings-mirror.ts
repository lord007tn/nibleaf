/** `organization.metadata` keys the organization owns. Every other key is one
 *  website's: the `legacy_org_settings` trigger copies them into that website. */
const ORGANIZATION_KEYS = ['plan', 'notifications', 'entitlements'];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const parse = (metadata: string | null): Record<string, unknown> => {
  if (!metadata) return {};
  try {
    const parsed: unknown = JSON.parse(metadata);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

/** One website's own rows. `git` and `legacy` are null when it has no such row. */
export interface SiteSettingsSource {
  git: unknown;
  legacy: unknown;
  webhookSecret: string | null;
}

/**
 * `organization.metadata` with the organization's own keys kept and the rest
 * replaced by `site`'s settings, or removed when `site` is null. Nothing another
 * website left there survives. A webhook secret stored in the metadata stays
 * only when it is this website's own; this never adds one.
 *
 * Legacy keys are arbitrary, so the result is built from entries: assigning a
 * key named `__proto__` would set the prototype and lose the value.
 */
export const metadataWithSiteSettings = (metadata: string | null, site: SiteSettingsSource | null): string => {
  const stored = parse(metadata);
  const entries = Object.entries(stored).filter(([key]) => ORGANIZATION_KEYS.includes(key));
  if (site && isRecord(site.legacy)) {
    entries.push(...Object.entries(site.legacy).filter(([key]) => key !== 'git' && !ORGANIZATION_KEYS.includes(key)));
  }
  if (site && isRecord(site.git)) {
    const { webhookSecret: _serverOnly, ...git } = site.git;
    const storedSecret = isRecord(stored.git) ? stored.git.webhookSecret : undefined;
    entries.push(['git', site.webhookSecret && storedSecret === site.webhookSecret ? { ...git, webhookSecret: storedSecret } : git]);
  }
  return JSON.stringify(Object.fromEntries(entries));
};
