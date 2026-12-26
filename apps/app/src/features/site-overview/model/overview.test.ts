import { describe, expect, it } from 'vitest';
import { type OverviewDeployment, type OverviewDomain, type SiteOverviewInput, siteOverview } from './overview';

type Attempt = OverviewDeployment & { id: string };

const attempt = (id: string, status: Attempt['status']): Attempt => ({ id, status });

/** Everything loaded: a live site with one publish and one member. */
const loaded = (overrides: Partial<SiteOverviewInput<Attempt>> = {}): SiteOverviewInput<Attempt> => ({
  project: { readyPublishes: 1 },
  projectPending: false,
  members: { members: [{}] },
  membersError: false,
  deployments: [attempt('v1', 'READY')],
  deploymentsPending: false,
  deploymentsError: false,
  domains: [],
  viewOnly: false,
  ...overrides,
});

/** Nothing has answered yet. */
const loading: Partial<SiteOverviewInput<Attempt>> = {
  project: undefined,
  projectPending: true,
  members: undefined,
  deployments: undefined,
  deploymentsPending: true,
  domains: undefined,
};

const domain = (name: string, state: Partial<OverviewDomain> = {}): OverviewDomain => ({
  domain: name,
  isPrimary: false,
  verified: true,
  dnsStatus: 'VERIFIED',
  sslStatus: 'ACTIVE',
  ...state,
});
const connecting = { verified: false, dnsStatus: 'PENDING', sslStatus: 'PENDING' };

describe('siteOverview: publishing state', () => {
  it('reads a never-published site as never published only once the site says 0, and offers its reserved address', () => {
    const overview = siteOverview(loaded({ project: { readyPublishes: 0 }, deployments: [] }));
    expect(overview).toMatchObject({ publishing: 'neverPublished', showFirstPublishNudge: true });
  });

  it('says the answer is loading, not "never published", while the site loads', () => {
    const overview = siteOverview(loaded(loading));
    expect(overview).toMatchObject({ publishing: 'loading', showFirstPublishNudge: false });
  });

  it('stays unknown, with no checklist, when the site fails to load', () => {
    const overview = siteOverview(loaded({ project: undefined, deployments: [] }));
    expect(overview).toMatchObject({ publishing: 'unknown', showFirstPublishNudge: false });
  });

  it('treats an older live publish beyond the attempt list as live', () => {
    const overview = siteOverview(loaded({ project: { readyPublishes: 12 }, deployments: [attempt('v60', 'FAILED')] }));
    expect(overview.publishing).toBe('live');
  });

  it('goes live as soon as the polled list shows READY, before the site is read again', () => {
    const overview = siteOverview(loaded({ project: { readyPublishes: 0 }, deployments: [attempt('v1', 'READY')] }));
    expect(overview).toMatchObject({ publishing: 'live', showFirstPublishNudge: false });
  });

  it('goes live from a READY attempt even while the site itself is still loading', () => {
    const overview = siteOverview(loaded({ ...loading, deployments: [attempt('v1', 'READY')], deploymentsPending: false }));
    expect(overview.publishing).toBe('live');
  });

  it('reserves the address for a never-published site while its attempt list still loads', () => {
    const overview = siteOverview(loaded({ project: { readyPublishes: 0 }, deployments: undefined, deploymentsPending: true }));
    expect(overview.publishing).toBe('neverPublished');
    // The checklist waits for the attempt list: the last attempt may have failed.
    expect(overview.showFirstPublishNudge).toBe(false);
  });

  it('shows a placeholder, not an error, while a known-published state still waits on the attempt list', () => {
    const overview = siteOverview(loaded({ project: undefined, projectPending: false, deployments: undefined, deploymentsPending: true }));
    expect(overview.publishing).toBe('loading');
  });
});

describe('siteOverview: failure and first-publish messages', () => {
  it('explains a failed recent attempt while an older publish stays live', () => {
    const failed = attempt('v8', 'FAILED');
    const overview = siteOverview(loaded({ project: { readyPublishes: 7 }, deployments: [failed, attempt('v7', 'READY')] }));
    expect(overview).toMatchObject({ publishing: 'live', showFirstPublishNudge: false });
    expect(overview.failedDeployment).toBe(failed);
    expect(overview.latestDeployment).toBe(failed);
  });

  it('only explains the newest attempt: an older failure that a later publish replaced is not shown', () => {
    const overview = siteOverview(loaded({ deployments: [attempt('v2', 'READY'), attempt('v1', 'FAILED')] }));
    expect(overview.failedDeployment).toBeUndefined();
    expect(overview.latestDeployment?.id).toBe('v2');
  });

  it('lets the failure card lead instead of the checklist when the first publish failed', () => {
    const failed = attempt('v1', 'FAILED');
    const overview = siteOverview(loaded({ project: { readyPublishes: 0 }, deployments: [failed] }));
    expect(overview).toMatchObject({ publishing: 'neverPublished', failedDeployment: failed, showFirstPublishNudge: false });
  });

  it('keeps the checklist for an in-flight first attempt', () => {
    const overview = siteOverview(loaded({ project: { readyPublishes: 0 }, deployments: [attempt('v1', 'BUILDING')] }));
    expect(overview).toMatchObject({ publishing: 'neverPublished', failedDeployment: undefined, showFirstPublishNudge: true });
  });

  it('never offers Viewers the first-publish checklist', () => {
    const overview = siteOverview(loaded({ project: { readyPublishes: 0 }, deployments: [], viewOnly: true }));
    expect(overview.showFirstPublishNudge).toBe(false);
  });

  it('reports a failed attempt list with nothing cached, but keeps a cached one after a background failure', () => {
    expect(siteOverview(loaded({ deployments: undefined, deploymentsError: true })).deploymentsFailed).toBe(true);
    expect(siteOverview(loaded({ deploymentsError: true })).deploymentsFailed).toBe(false);
  });

  it('still reads the site as live when the attempt list fails to load', () => {
    const overview = siteOverview(loaded({ deployments: undefined, deploymentsError: true }));
    expect(overview).toMatchObject({ publishing: 'live', latestDeployment: undefined, failedDeployment: undefined });
  });
});

describe('siteOverview: address', () => {
  it('falls back to the default address, naming the domain still connecting, when no custom domain is live', () => {
    const overview = siteOverview(loaded({ domains: [domain('docs.acme.test', { isPrimary: true, ...connecting })] }));
    expect(overview).toMatchObject({ liveDomain: undefined, connectingDomain: 'docs.acme.test' });
  });

  it('uses the live primary domain', () => {
    const overview = siteOverview(loaded({ domains: [domain('old.acme.test'), domain('docs.acme.test', { isPrimary: true })] }));
    expect(overview.liveDomain).toBe('docs.acme.test');
  });

  it('prefers any live domain over a primary that is still connecting', () => {
    const overview = siteOverview(loaded({ domains: [domain('new.acme.test', { isPrimary: true, ...connecting }), domain('docs.acme.test')] }));
    expect(overview).toMatchObject({ liveDomain: 'docs.acme.test', connectingDomain: null });
  });

  it('treats DNS that works without HTTPS as still connecting', () => {
    const overview = siteOverview(loaded({ domains: [domain('docs.acme.test', { sslStatus: 'PROVISIONING' })] }));
    expect(overview).toMatchObject({ liveDomain: undefined, connectingDomain: 'docs.acme.test' });
  });

  it('uses the default address when there are no domains, or they are not loaded yet, and tells the two apart', () => {
    expect(siteOverview(loaded({ domains: [] }))).toMatchObject({ liveDomain: undefined, connectingDomain: null });
    expect(siteOverview(loaded({ domains: undefined }))).toMatchObject({ liveDomain: undefined, connectingDomain: undefined });
  });
});

describe('siteOverview: team', () => {
  it('reports a failed team with nothing cached, but keeps a cached one after a background failure', () => {
    expect(siteOverview(loaded({ members: undefined, membersError: true })).membersFailed).toBe(true);
    expect(siteOverview(loaded({ membersError: true })).membersFailed).toBe(false);
  });
});
