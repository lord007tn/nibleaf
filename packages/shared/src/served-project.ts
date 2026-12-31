import { type AddonDeliveryPlan, type AddonDeliveryPlanAssignment, projectAddonRowsForDelivery, projectConfigWithAddons } from './addons';
import { overlayLiveConfigPreservingPublishedRedirects } from './published-config';
import type { SiteSnapshot, SnapshotLanguageConfig, SnapshotProject } from './site';

/** The current settings of a site that apply without a new publish. */
export interface LiveSettings {
  name: string;
  description: string | null;
  icon: string | null;
  config: unknown;
  accessMode: 'PUBLIC' | 'WORKSPACE' | 'READERS';
  /** Live per-language serving toggle + chrome/SEO overrides, so disabling a
   *  language or editing its localized chrome applies without a re-publish. */
  languages: {
    code: string;
    enabled: boolean;
    config: unknown;
    projectTranslations: { name: string | null; description: string | null }[];
  }[];
  addons: { key: string; enabled: boolean; config: unknown }[];
  organization: { usagePlan: AddonDeliveryPlanAssignment | null };
  /** The canonical default plan, for an org without an active assignment. */
  defaultPlan: AddonDeliveryPlan | null;
}

const languageOrder: ({ position: 'asc' } | { createdAt: 'asc' })[] = [{ position: 'asc' }, { createdAt: 'asc' }];

/** The project columns of {@link LiveSettings}. `plan` is `deliveryPlanSelect` from @nibleaf/database. */
export const liveSettingsSelect = <Plan>(projectId: string, plan: Plan) =>
  ({
    name: true,
    description: true,
    icon: true,
    config: true,
    accessMode: true,
    addons: { select: { key: true, enabled: true, config: true } },
    organization: { select: { usagePlan: { select: { status: true, effectiveAt: true, expiresAt: true, plan: { select: plan } } } } },
    languages: {
      orderBy: languageOrder,
      select: {
        code: true,
        enabled: true,
        config: true,
        projectTranslations: { where: { projectId }, take: 1, select: { name: true, description: true } },
      },
    },
  }) as const;

/** Overlay live, non-versioned site chrome from the Project row onto a snapshot
 *  project. Branding and config (styling, navbar/footer, SEO, visibility,
 *  analytics, variables) reflect the current settings so appearance edits are
 *  live without a re-publish. Redirects, content, pages, languages and versions
 *  are left as captured — those are routing/versioned data a publish freezes.
 *  Returns a new object so the cached snapshot is never mutated per-request. */
export const overlayLiveChrome = (project: SnapshotProject, live: LiveSettings | null): SnapshotProject => {
  if (!live) {
    return project;
  }
  // Overlay each frozen language's live `enabled` flag and config (matched by
  // code) so disabling a language, or editing its localized chrome/SEO, applies
  // within the cache TTL without a re-publish. The frozen language LIST stays
  // authoritative: languages added since the publish have no published pages,
  // so they never appear publicly until the next publish, and the frozen
  // label/direction/isDefault keep the exactly-one-default invariant intact.
  const liveByCode = new Map(live.languages.map((language) => [language.code, language]));
  const liveConfig = projectConfigWithAddons(live.config, projectAddonRowsForDelivery(live.addons, live.organization.usagePlan, live.defaultPlan));
  return {
    ...project,
    name: live.name,
    description: live.description,
    icon: live.icon,
    config: overlayLiveConfigPreservingPublishedRedirects(project.config, liveConfig),
    languages: project.languages.map((language) => {
      const row = liveByCode.get(language.code);
      if (!row) return language;
      const translation = row.projectTranslations[0];
      const base = (row.config as SnapshotLanguageConfig | null) ?? {};
      const config = {
        ...base,
        ...(translation?.name ? { name: translation.name } : {}),
        ...(translation?.description ? { description: translation.description } : {}),
      };
      return { ...language, enabled: row.enabled, config: Object.keys(config).length > 0 ? config : null };
    }),
  };
};

/** The project as readers are served it now: {@link overlayLiveChrome}, with who can open the site. */
export const servedProject = (project: SnapshotProject, live: LiveSettings): SnapshotProject => {
  const overlaid = overlayLiveChrome(project, live);
  // Keep the legacy config flag coherent for older clients and SEO helpers,
  // while the database enum remains the authorization source of truth.
  return { ...overlaid, config: { ...(overlaid.config ?? {}), visibility: live.accessMode === 'PUBLIC' ? 'public' : 'private' } };
};

/** What an export captures: the published version as it is, for the author's
 *  Markdown copy, and the project as readers are served it, for the formats made
 *  for readers. Captures from before `served` existed do not have it. */
export type ExportedSiteSnapshot = SiteSnapshot & { served?: SnapshotProject };

export const exportedSiteSnapshot = (published: SiteSnapshot, live: LiveSettings): ExportedSiteSnapshot => ({
  ...published,
  served: servedProject(published.project, live),
});
