/**
 * Site Overview, as pure logic: whether the site is live, never published or
 * not known, which address to link, and which first-publish and failure
 * messages show. Rendered by `routes/app/projects/$projectId/index.tsx`;
 * tested in `overview.test.ts`.
 *
 * The inputs are structural copies of the API's shapes (hooks/api/types.ts), so
 * the model takes plain values and imports nothing from the data layer.
 */
import { type DomainServingState, pickLiveDomain } from '@nibleaf/shared/domains';

/** The fields of a publish attempt this model reads. The list is newest first. */
export type OverviewDeployment = { status: 'PENDING' | 'BUILDING' | 'READY' | 'FAILED' };

/** The fields of a custom domain this model reads. Domains are in creation order (oldest first). */
export type OverviewDomain = DomainServingState & { domain: string; isPrimary: boolean };

/**
 * Each value is the query's data (undefined while it loads or after a failure
 * with nothing cached) and whether that query has failed.
 */
export interface SiteOverviewInput<D extends OverviewDeployment> {
  project: { readyPublishes?: number } | undefined;
  projectPending: boolean;
  members: { members: readonly unknown[] } | undefined;
  membersError: boolean;
  deployments: readonly D[] | undefined;
  deploymentsPending: boolean;
  deploymentsError: boolean;
  domains: readonly OverviewDomain[] | undefined;
  /** Viewers read the site: nothing here offers them a publish. */
  viewOnly: boolean;
}

/**
 * Whether the site has a live version:
 * - `live`: the site counts a publish, or the polled list already shows a READY one;
 * - `neverPublished`: the site itself says it has none;
 * - `loading`: the answer is still coming;
 * - `unknown`: the answer failed, so nothing is said about whether it's live.
 */
type PublishingState = 'live' | 'neverPublished' | 'loading' | 'unknown';

export interface SiteOverview<D extends OverviewDeployment> {
  /**
   * A request failed with nothing cached: unknown, never "no publishes", which
   * reads as lost content. A failed background refetch keeps showing the cached data.
   */
  membersFailed: boolean;
  deploymentsFailed: boolean;
  publishing: PublishingState;
  /** The newest attempt, whatever its status. */
  latestDeployment: D | undefined;
  /** The newest attempt when it failed: the failure card explains it. */
  failedDeployment: D | undefined;
  /** The first-publish checklist: never published, the publish list loaded, the last attempt didn't fail, and not a Viewer. */
  showFirstPublishNudge: boolean;
  /** The custom domain that opens the docs (DNS and HTTPS both work); otherwise the default address is used. */
  liveDomain: string | undefined;
  /** The custom domain still being set up (or broken) while none is live; null when there is none, undefined when that isn't known. */
  connectingDomain: string | null | undefined;
}

export function siteOverview<D extends OverviewDeployment>(input: SiteOverviewInput<D>): SiteOverview<D> {
  const { project, deployments, domains } = input;

  // A publish that just went live shows in the (polled) list before the site is re-read.
  const live = (project?.readyPublishes ?? 0) > 0 || (deployments ?? []).some((deployment) => deployment.status === 'READY');
  // "Never published" only once the site itself says so; until then it's unknown.
  const neverPublished = !live && project?.readyPublishes === 0;

  const liveDomain = pickLiveDomain(domains ?? [])?.domain;
  const latestDeployment = deployments?.[0];
  const failedDeployment = latestDeployment?.status === 'FAILED' ? latestDeployment : undefined;

  return {
    membersFailed: input.membersError && !input.members,
    deploymentsFailed: input.deploymentsError && !deployments,
    publishing: live ? 'live' : neverPublished ? 'neverPublished' : input.projectPending || input.deploymentsPending ? 'loading' : 'unknown',
    latestDeployment,
    failedDeployment,
    // The failure card leads while the latest attempt is FAILED.
    showFirstPublishNudge: deployments !== undefined && neverPublished && !failedDeployment && !input.viewOnly,
    // Only a domain whose DNS and HTTPS both work opens the docs; one still connecting
    // (or broken) would greet the owner with a browser error, so link the default address.
    liveDomain,
    connectingDomain: domains && (liveDomain ? null : (domains[0]?.domain ?? null)),
  };
}
