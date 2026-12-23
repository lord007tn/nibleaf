// @vitest-environment jsdom

import { computeAccessibleName } from 'dom-accessibility-api';
import { act, type ComponentType, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const pending = { data: undefined, isPending: true };
const analytics = vi.hoisted(() => ({ hook: vi.fn(), chart: vi.fn() }));
const readerProblems = vi.hoisted(() => vi.fn());
const queries = vi.hoisted(() => ({}) as Record<'project' | 'pages' | 'members' | 'deployments' | 'domains' | 'session' | 'content', unknown>);
const clipboard = vi.hoisted(() => ({ copy: vi.fn(), success: vi.fn(), error: vi.fn() }));
const translation = vi.hoisted(() => ({ real: false }));
const routeParams = vi.hoisted(() => ({ projectId: 'project-1' }));
/** The settings-access tests' name for the same mocked members and publishes. */
const navigation = queries;
/** Signed in as the `viewer` the settings-access tests give a role to. */
const viewer = { data: { user: { id: 'viewer' } }, isPending: false };
/** A site the server says has never gone live. */
const neverPublishedSite = { data: { id: 'project-1', name: 'Docs', slug: 'docs', readyPublishes: 0 }, isPending: false };

vi.mock('@nibleaf/i18n/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@nibleaf/i18n/react')>();
  return {
    ...actual,
    useT: () => (key: Parameters<typeof actual.translateFn>[0], variables?: Record<string, string | number>) =>
      translation.real ? actual.translateFn(key, variables, 'en') : key,
  };
});
vi.mock('@/lib/invitations', () => ({ copyToClipboard: clipboard.copy }));
vi.mock('sonner', () => ({ toast: { success: clipboard.success, error: clipboard.error } }));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  createFileRoute: () => (options: Record<string, unknown>) => ({ options, useParams: () => ({ projectId: routeParams.projectId }) }),
  Link: ({
    children,
    className,
    search,
    to,
    params,
    'aria-label': ariaLabel,
    'data-testid': testId,
  }: {
    children?: ReactNode;
    className?: string;
    search?: { section?: string };
    to?: string;
    params?: Record<string, string>;
    'aria-label'?: string;
    'data-testid'?: string;
  }) => (
    <a
      aria-label={ariaLabel}
      className={className}
      data-params={params ? JSON.stringify(params) : undefined}
      data-testid={testId}
      data-to={to}
      href={search?.section ? `/settings?section=${search.section}` : '/link'}
    >
      {children}
    </a>
  ),
}));
vi.mock('@/env', () => ({ env: {} }));
vi.mock('@/services/auth-client', () => ({ useSession: () => queries.session }));
vi.mock('@/hooks/api', async () => ({
  ...(await vi.importActual<object>('@/hooks/api/domain-state')),
  friendlyErrorMessage: (_t: unknown, _error: unknown, key: string) => key,
  useDeployments: () => queries.deployments,
  useDomains: () => queries.domains,
  useLanguages: () => ({ data: [] }),
  usePages: () => queries.pages,
  usePendingChanges: () => queries.content ?? pending,
  useProject: () => queries.project,
  useProjectMembers: () => queries.members,
  usePublishAnyway: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('@/features/site-overview/api/hooks', () => ({
  useReaderProblems: (_projectId: string, enabled: boolean) => readerProblems(enabled),
  useDismissReaderProblem: () => ({ mutate: vi.fn() }),
  useRestoreReaderProblem: () => ({ mutate: vi.fn() }),
}));
vi.mock('@/features/site-overview/api/query-options', () => ({
  readerProblemsQueryOptions: (projectId: string) => ({ queryKey: ['reader-problems', projectId] }),
}));
vi.mock('@/hooks/api/mutations', () => ({ useCreatePage: () => ({ mutate: vi.fn(), isPending: false }) }));
vi.mock('@/hooks/api/analytics', () => ({ useProjectAnalytics: analytics.hook }));
vi.mock('@/hooks/api/analytics/query-options', () => ({
  analyticsTimezone: () => 'Asia/Riyadh',
  // Same key as the real factory (queryKeys.analytics.project).
  projectAnalyticsQueryOptions: (projectId: string, range: string, timezone: string) => ({
    queryKey: ['analytics', 'project', projectId, range, timezone],
  }),
}));
vi.mock('@/hooks/api/query-options', () => ({
  domainsQueryOptions: vi.fn(),
  projectMembersQueryOptions: vi.fn(),
  projectQueryOptions: (projectId: string) => ({ queryKey: ['project', projectId] }),
}));
vi.mock('@/integrations/tanstack-query/query-client', () => ({ prefetchRouteData: vi.fn() }));
vi.mock('@/components/analytics/views-area-chart', () => ({
  ViewsAreaChart: (props: { unavailable?: boolean }) => {
    analytics.chart(props);
    return <div data-testid="chart" />;
  },
}));

import { prefetchRouteData } from '@/integrations/tanstack-query/query-client';
import { canonicalSiteBase } from '@/lib/site-seo';
import { Route } from './index';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
const SiteOverviewPage = Route.options.component as unknown as ComponentType;

describe('site overview first load', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    navigation.members = pending;
    navigation.deployments = pending;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  beforeEach(() => {
    analytics.hook.mockReturnValue(pending);
    readerProblems.mockReturnValue(pending);
    Object.assign(queries, { project: pending, pages: pending, members: pending, deployments: pending, domains: pending, session: viewer });
  });

  it('keeps checklist steps 1 and 2 usable while permissions load, gating only the optional domain step', async () => {
    navigation.deployments = { data: [], isPending: false };
    navigation.project = neverPublishedSite;
    navigation.members = pending;
    await act(async () => root.render(<SiteOverviewPage />));
    const checklist = container.querySelector('ol');
    expect(checklist).not.toBeNull();
    expect(checklist?.querySelector('a[aria-label="overview.nudge.step1"]')).not.toBeNull();
    expect(checklist?.querySelector('a[aria-label="overview.nudge.step2"]')).not.toBeNull();
    expect(checklist?.querySelector('a[aria-label="overview.nudge.step3"]')).toBeNull();
    expect(checklist?.textContent).toContain('overview.nudge.step3Desc');
    expect(checklist?.textContent).not.toContain('overview.settings.askAdmin');
    navigation.members = { data: { members: [{ role: 'admin', user: { id: 'viewer' } }] }, isPending: false };
    await act(async () => root.render(<SiteOverviewPage />));
    expect(container.querySelector('ol a[href="/settings?section=domain"]')).not.toBeNull();
  });

  it('keeps checklist steps 1 and 2 usable after a permission failure and offers Retry inside step 3', async () => {
    const retry = vi.fn();
    navigation.deployments = { data: [], isPending: false };
    navigation.project = neverPublishedSite;
    navigation.members = { isPending: false, isError: true, refetch: retry };
    await act(async () => root.render(<SiteOverviewPage />));
    const checklist = container.querySelector('ol');
    expect(checklist?.querySelector('a[aria-label="overview.nudge.step1"]')).not.toBeNull();
    expect(checklist?.querySelector('a[aria-label="overview.nudge.step2"]')).not.toBeNull();
    expect(checklist?.querySelector('a[aria-label="overview.nudge.step3"]')).toBeNull();
    const step3 = checklist?.querySelectorAll('li')[2];
    // Announced once, where the step waits for it.
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(step3?.querySelector('[role="alert"]')).not.toBeNull();
    expect(step3?.textContent).toContain('overview.nudge.step3Desc');
    expect(step3?.textContent).toContain('overview.nudge.permissionsError');
    expect(step3?.textContent).not.toContain('error.title');
    expect(step3?.textContent).not.toContain('error.unexpected');
    const retryButton = step3?.querySelector('button');
    expect(retryButton?.classList.contains('text-xs')).toBe(true);
    expect(retryButton?.classList.contains('px-0')).toBe(true);
    await act(async () => retryButton?.click());
    expect(retry).toHaveBeenCalledOnce();
    navigation.members = { data: { members: [{ role: 'admin', user: { id: 'viewer' } }] }, isPending: false };
    await act(async () => root.render(<SiteOverviewPage />));
    expect(container.querySelector('ol [role="alert"]')).toBeNull();
    expect(container.querySelector('ol')?.textContent).not.toContain('overview.nudge.permissionsError');
    expect(container.querySelector('ol a[href="/settings?section=domain"]')).not.toBeNull();
  });

  const load = async (project: { readyPublishes: number } | Error) => {
    const queryClient = { ensureQueryData: vi.fn(async () => (project instanceof Error ? Promise.reject(project) : project)) };
    await act(async () =>
      (Route.options.loader as (context: { context: { queryClient: unknown }; params: { projectId: string } }) => void)({
        context: { queryClient },
        params: { projectId: 'project-1' },
      }),
    );
    expect(queryClient.ensureQueryData).toHaveBeenCalledWith({ queryKey: ['project', 'project-1'] });
    return queryClient;
  };

  it.each([
    ['a site that was never published', { readyPublishes: 0 }],
    ['a site that did not load', new Error('offline')],
  ])('does not prefetch reader problems for %s', async (_label, project) => {
    const queryClient = await load(project);
    expect(prefetchRouteData).toHaveBeenCalledWith(queryClient, { queryKey: ['analytics', 'project', 'project-1', '30d', 'Asia/Riyadh'] });
    expect(prefetchRouteData).not.toHaveBeenCalledWith(queryClient, { queryKey: ['reader-problems', 'project-1'] });
  });

  it('prefetches the reader problems and the page views the overview opens with, in the loader', async () => {
    const queryClient = await load({ readyPublishes: 1 });
    expect(prefetchRouteData).toHaveBeenCalledWith(queryClient, { queryKey: ['analytics', 'project', 'project-1', '30d', 'Asia/Riyadh'] });
    expect(prefetchRouteData).toHaveBeenCalledWith(queryClient, { queryKey: ['reader-problems', 'project-1'] });
    await act(async () => root.render(<SiteOverviewPage />));
    expect(analytics.hook).toHaveBeenCalledWith('project-1', '30d');
  });

  it('announces loading once for the page and keeps the heading free of block elements', async () => {
    await act(async () => root.render(<SiteOverviewPage />));

    expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
    // One skeleton for the page's one region.
    expect(container.querySelectorAll('[aria-busy="true"]')).toHaveLength(1);
    const heading = container.querySelector('h1');
    expect(heading?.textContent).toBe('overview.title');
    expect(heading?.querySelector('div')).toBeNull();
    expect(heading?.querySelector('[data-slot="skeleton"]')?.tagName).toBe('SPAN');
  });
});

const failed = () => ({ data: undefined, isPending: false, isError: true, isFetching: false, refetch: vi.fn() });
const loaded = (data: unknown) => ({ data, isPending: false, isError: false, isFetching: false, refetch: vi.fn() });
const readyDeployment = { id: 'dep-1', version: 3, status: 'READY', createdAt: '2026-11-01T00:00:00Z', completedAt: '2026-11-01T00:01:00Z' };
const domain = (patch: Record<string, unknown>) => ({
  id: 'domain-1',
  domain: 'docs.example.com',
  verified: true,
  isPrimary: true,
  dnsStatus: 'VERIFIED',
  sslStatus: 'ACTIVE',
  ...patch,
});

describe('first-publish checklist and reserved address', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    translation.real = true;
    vi.stubEnv('VITE_SITE_BASE_DOMAIN', '');
    window.localStorage.clear();
    clipboard.copy.mockResolvedValue(true);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    analytics.hook.mockReturnValue(pending);
    readerProblems.mockReturnValue(pending);
    Object.assign(queries, {
      project: neverPublishedSite,
      pages: loaded([]),
      content: loaded({ hasRealContent: false }),
      members: loaded({ members: [{ role: 'admin', user: { id: 'viewer' } }] }),
      deployments: loaded([]),
      domains: loaded([]),
      session: viewer,
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    translation.real = false;
    queries.content = undefined;
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it.each([
    { label: 'no pages', pages: [], edited: false, domains: [], done: 0 },
    { label: 'two starter pages', pages: [{ kind: 'PAGE' }, { kind: 'PAGE' }], edited: false, domains: [], done: 0 },
    { label: 'an edited page', pages: [{ kind: 'PAGE' }], edited: true, domains: [], done: 1 },
    {
      label: 'a connecting domain',
      pages: [{ kind: 'PAGE' }],
      edited: true,
      domains: [domain({ dnsStatus: 'PENDING', sslStatus: 'PENDING' })],
      done: 2,
    },
    { label: 'a live domain', pages: [{ kind: 'PAGE' }], edited: true, domains: [domain({})], done: 2 },
  ])('shows accessible completed steps and progress for $label', async (fixture) => {
    Object.assign(queries, {
      pages: loaded(fixture.pages.map((page, index) => ({ ...page, id: `page-${index}`, updatedAt: '2026-11-01T00:00:00Z' }))),
      content: loaded({ hasRealContent: fixture.edited }),
      domains: loaded(fixture.domains),
    });
    await act(async () => root.render(<SiteOverviewPage />));
    const steps = container.querySelectorAll('ol li');
    expect(steps).toHaveLength(3);
    expect(steps[0]?.querySelector('[role="img"]') !== null).toBe(fixture.edited);
    expect(steps[1]?.querySelector('[role="img"]')).toBeNull();
    expect(steps[2]?.querySelector('[role="img"]') !== null).toBe(fixture.domains.length > 0);
    // Each check names its own step, so a screen reader can tell which ones finished.
    for (const step of steps) {
      const check = step.querySelector('[role="img"]');
      if (check) expect(computeAccessibleName(check)).toBe(`Done: ${step.querySelector('.font-medium')?.textContent}`);
    }
    expect(steps[fixture.edited ? 1 : 0]?.getAttribute('aria-current')).toBe('step');
    expect(container.querySelector('ol a[aria-label="Edit a page"]')).not.toBeNull();
    expect(container.querySelector('ol a[aria-label="Connect a custom domain"]')).not.toBeNull();
    const progress = [...container.querySelectorAll('[role="status"]')].find((node) => node.textContent?.includes('of 3 done'));
    expect(progress?.textContent).toBe(`${fixture.done} of 3 done`);
    expect(progress?.getAttribute('aria-atomic')).toBe('true');
    expect(container.textContent?.includes('Connecting — finish domain setup.')).toBe(fixture.label === 'a connecting domain');
    // Re-rendering unchanged query data leaves the live-region text unchanged.
    const observer = vi.fn();
    const mutations = new MutationObserver(observer);
    if (progress) mutations.observe(progress, { childList: true, subtree: true, characterData: true });
    await act(async () => root.render(<SiteOverviewPage />));
    expect(observer).not.toHaveBeenCalled();
    mutations.disconnect();
  });

  it.each([
    { base: '', domains: [], expected: 'http://localhost:3000/sites/project-1' },
    { base: '*.docs.example.test.', domains: [], expected: 'https://docs.docs.example.test' },
    { base: 'docs.example.test', domains: [domain({ sslStatus: 'PROVISIONING' })], expected: 'https://docs.docs.example.test' },
    { base: 'docs.example.test', domains: [domain({})], expected: 'https://docs.example.com' },
  ])('uses the publish dialog address $expected without a premature live link, and copies it', async ({ base, domains, expected }) => {
    vi.stubEnv('VITE_SITE_BASE_DOMAIN', base);
    queries.domains = loaded(domains);
    await act(async () => root.render(<SiteOverviewPage />));
    // This is the resolver and input selection used by PublishModal.
    const primary = domains.find((item) => item.sslStatus === 'ACTIVE');
    expect(canonicalSiteBase('project-1', { slug: 'docs', primaryDomain: primary?.domain })).toBe(expected);
    expect(container.textContent).toContain(`Will be live at ⁨${expected}⁩`);
    expect(container.textContent).toContain('This address opens after the first publish.');
    expect(container.querySelector(`a[href="${expected}"]`)).toBeNull();
    const copy = container.querySelector<HTMLButtonElement>('button[aria-label="Copy address"]');
    expect(copy).not.toBeNull();
    await act(async () => copy?.click());
    expect(clipboard.copy).toHaveBeenCalledWith(expected);
    expect(clipboard.success).toHaveBeenCalledWith('URL copied');
  });

  it('draws the checklist in the first paint, so it never pops in and pushes the page down', () => {
    // The server render (and the first client render) used to omit it until an effect read the dismissal.
    const html = renderToString(<SiteOverviewPage />);
    expect(html).toContain('Your docs are not live yet');
  });

  // Storage-blocked dismissals are kept in memory for the whole visit (module scope), so
  // these tests use their own site ids and never touch project-1's checklist.
  it('closes the checklist for the visit even when storage writes fail', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    routeParams.projectId = 'blocked-only';
    try {
      await act(async () => root.render(<SiteOverviewPage />));
      const dismiss = container.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]');
      expect(dismiss).not.toBeNull();
      await act(async () => dismiss?.click());
      expect(container.textContent).not.toContain('Your docs are not live yet');
    } finally {
      routeParams.projectId = 'project-1';
      setItem.mockRestore();
    }
  });

  it('keeps a storage-blocked dismissal when the checklist unmounts while another site loads', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    routeParams.projectId = 'blocked-loading-a';
    try {
      await act(async () => root.render(<SiteOverviewPage />));
      await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')?.click());
      // Site B opens and its site and publishes are still loading: no checklist is mounted at all.
      routeParams.projectId = 'blocked-loading-b';
      queries.project = { data: undefined, isPending: true };
      queries.deployments = { data: undefined, isPending: true };
      await act(async () => root.render(<SiteOverviewPage />));
      expect(container.querySelector('ol')).toBeNull();
      // Back to A once loaded: still dismissed.
      routeParams.projectId = 'blocked-loading-a';
      queries.project = neverPublishedSite;
      queries.deployments = loaded([]);
      await act(async () => root.render(<SiteOverviewPage />));
      expect(container.textContent).not.toContain('Your docs are not live yet');
    } finally {
      routeParams.projectId = 'project-1';
      setItem.mockRestore();
    }
  });

  it('keeps a dismissed checklist hidden', async () => {
    window.localStorage.setItem('nibleaf.publishNudge.project-1', '1');
    await act(async () => root.render(<SiteOverviewPage />));
    expect(container.textContent).not.toContain('Your docs are not live yet');
    expect(container.querySelector('ol')).toBeNull();
  });

  it('keeps a dismissal to its own site when another site opens in the same page', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    routeParams.projectId = 'blocked-a';
    try {
      await act(async () => root.render(<SiteOverviewPage />));
      await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')?.click());
      expect(container.textContent).not.toContain('Your docs are not live yet');
      routeParams.projectId = 'blocked-b';
      await act(async () => root.render(<SiteOverviewPage />));
      expect(container.textContent).toContain('Your docs are not live yet');
      // Dismiss B too, then go back to A: both stay dismissed for the visit.
      await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')?.click());
      expect(container.textContent).not.toContain('Your docs are not live yet');
      routeParams.projectId = 'blocked-a';
      await act(async () => root.render(<SiteOverviewPage />));
      expect(container.textContent).not.toContain('Your docs are not live yet');
      routeParams.projectId = 'blocked-b';
      await act(async () => root.render(<SiteOverviewPage />));
      expect(container.textContent).not.toContain('Your docs are not live yet');
    } finally {
      routeParams.projectId = 'project-1';
      setItem.mockRestore();
    }
  });

  it('reports a failed copy without a success toast', async () => {
    clipboard.copy.mockResolvedValue(false);
    await act(async () => root.render(<SiteOverviewPage />));
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Copy address"]')?.click());
    expect(clipboard.error).toHaveBeenCalledWith('Could not copy the link');
    expect(clipboard.success).not.toHaveBeenCalled();
  });

  it('withholds progress while content or domains are unknown, including failed requests', async () => {
    for (const state of [{ content: pending }, { content: failed() }, { content: loaded({ hasRealContent: false }), domains: failed() }]) {
      Object.assign(queries, state);
      await act(async () => root.render(<SiteOverviewPage />));
      expect(container.textContent).not.toContain('of 3 done');
    }
  });

  it('keeps the nudge hidden for viewers and asks non-admins to contact an admin', async () => {
    queries.members = loaded({ members: [{ role: 'member', user: { id: 'viewer' } }] });
    await act(async () => root.render(<SiteOverviewPage />));
    expect(container.querySelector('ol')?.textContent).toContain('Ask a site owner or Admin');
    expect(container.querySelector('ol a[aria-label="Connect a custom domain"]')).toBeNull();
    queries.members = loaded({ members: [{ role: 'viewer', user: { id: 'viewer' } }] });
    await act(async () => root.render(<SiteOverviewPage />));
    expect(container.querySelector('ol')).toBeNull();
  });

  it('hides the nudge after the first READY publish', async () => {
    queries.deployments = loaded([readyDeployment]);
    await act(async () => root.render(<SiteOverviewPage />));
    expect(container.querySelector('ol')).toBeNull();
  });
});

describe('site overview when something fails or is still connecting', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    analytics.hook.mockReturnValue({ isPending: false, data: { availability: 'available', totalViews: 0, timeseries: [] } });
    readerProblems.mockReturnValue(loaded({ problems: [], sources: { search: 'available', questions: 'available', feedback: 'available' } }));
    Object.assign(queries, {
      project: loaded({ id: 'project-1', name: 'Docs', slug: 'docs' }),
      pages: loaded([]),
      members: loaded({ members: [] }),
      deployments: loaded([readyDeployment]),
      domains: loaded([]),
      session: { data: { user: { id: 'user-1' } }, isPending: false },
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  const liveLink = () => container.querySelector<HTMLAnchorElement>('a[target="_blank"][href]');

  it('does not claim the site is unpublished when publishes fail to load, and retries both reads', async () => {
    const project = loaded({ id: 'project-1', name: 'Docs', slug: 'docs' });
    const deployments = failed();
    Object.assign(queries, { project, deployments });
    await act(async () => root.render(<SiteOverviewPage />));
    expect(container.textContent).toContain('overview.live.loadError');
    expect(container.textContent).not.toContain('overview.live.willBeLiveAt');
    expect(container.textContent).not.toContain('overview.attention.empty');
    const alerts = container.querySelectorAll('[role="alert"]');
    expect(alerts).toHaveLength(1);
    await act(async () => alerts[0]?.querySelector('button')?.click());
    expect(project.refetch).toHaveBeenCalledOnce();
    expect(deployments.refetch).toHaveBeenCalledOnce();
  });

  describe('the one main region', () => {
    const problem = {
      id: 'page:a',
      recurring: true,
      subject: { kind: 'page', text: 'Exports', language: 'en' },
      evidence: [{ type: 'page_not_helpful', count: 6 }],
      pages: [{ id: 'page-a', title: 'Exports', language: 'en', match: 'rated' }],
      pagePath: 'exports',
      conversationId: null,
      signals: [{ kind: 'page', key: 'a'.repeat(24) }],
    };
    const sources = { search: 'available', questions: 'available', feedback: 'available' };
    const chart = () => container.querySelector('[data-testid="chart"]');

    it('is the list on a live site with problems: no traffic, tiles, recent pages or quick links', async () => {
      readerProblems.mockReturnValue(loaded({ problems: [problem], sources }));
      await act(async () => root.render(<SiteOverviewPage />));
      expect([...container.querySelectorAll('h2')].map((heading) => heading.textContent)).toEqual(['overview.attention.title']);
      expect(chart()).toBeNull();
      expect(container.querySelector('table, [data-slot="card"]')).toBeNull();
      // The header offers the live address and the analytics, and nothing else.
      const header = container.querySelector('h1')?.parentElement;
      expect([...(header?.querySelectorAll('a, button') ?? [])].map((item) => item.textContent)).toEqual([
        'localhost:3000/sites/project-1',
        'overview.viewAnalytics',
      ]);
    });

    it('tells an Admin of a live site that its domain is not connected yet', async () => {
      Object.assign(queries, {
        members: loaded({ members: [{ role: 'admin', user: { id: 'viewer' } }] }),
        domains: loaded([domain({ sslStatus: 'PROVISIONING' })]),
        session: viewer,
      });
      await act(async () => root.render(<SiteOverviewPage />));
      expect(container.querySelector('li a[href="/settings?section=domain"]')?.textContent).toContain('docs.example.com');
      expect(container.querySelector('h1')?.parentElement?.textContent).toContain('localhost:3000/sites/project-1');
    });

    it('is the traffic chart on a live site with nothing to fix', async () => {
      await act(async () => root.render(<SiteOverviewPage />));
      expect(chart()).not.toBeNull();
      expect(container.textContent).toContain('overview.attention.empty');
      expect(container.querySelector('h2')).toBeNull();
    });

    it('never lists problems, nor asks for them, before the first publish', async () => {
      readerProblems.mockReturnValue(loaded({ problems: [problem], sources }));
      const members = loaded({ members: [{ role: 'admin', user: { id: 'viewer' } }] });
      Object.assign(queries, { project: neverPublishedSite, deployments: loaded([]), members, session: viewer });
      await act(async () => root.render(<SiteOverviewPage />));
      expect(readerProblems.mock.calls.every(([enabled]) => enabled === false)).toBe(true);
      expect(container.textContent).not.toContain('overview.attention');
      expect(container.textContent).toContain('overview.nudge.title');
      expect(container.textContent).toContain('overview.live.willBeLiveAt');
      expect(chart()).not.toBeNull();
    });
  });

  describe('publish facts come from the site, not the newest 50 attempts', () => {
    const failedAttempts = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ ...readyDeployment, id: `dep-f${index}`, version: 100 - index, status: 'FAILED' }));

    it('stays live when the live one is older than the list reaches', async () => {
      Object.assign(queries, {
        project: loaded({ id: 'project-1', name: 'Docs', slug: 'docs', readyPublishes: 2 }),
        deployments: loaded(failedAttempts(50)),
      });
      await act(async () => root.render(<SiteOverviewPage />));
      expect(liveLink()?.getAttribute('href')).toBe('http://localhost:3000/sites/project-1');
      expect(container.textContent).not.toContain('overview.nudge.title');
    });

    it('offers no live link when every attempt failed', async () => {
      Object.assign(queries, {
        project: loaded({ id: 'project-1', name: 'Docs', slug: 'docs', readyPublishes: 0 }),
        deployments: loaded(failedAttempts(3)),
      });
      await act(async () => root.render(<SiteOverviewPage />));
      expect(liveLink()).toBeNull();
      expect(container.textContent).toContain('overview.live.willBeLiveAt');
    });

    it('still links the live site when the publish list fails to load', async () => {
      Object.assign(queries, {
        project: loaded({ id: 'project-1', name: 'Docs', slug: 'docs', readyPublishes: 4 }),
        deployments: failed(),
      });
      await act(async () => root.render(<SiteOverviewPage />));
      expect(liveLink()?.getAttribute('href')).toBe('http://localhost:3000/sites/project-1');
      expect(container.textContent).not.toContain('overview.live.loadError');
    });

    it('tells a live site with no visits to share its address, not to publish', async () => {
      queries.project = loaded({ id: 'project-1', name: 'Docs', slug: 'docs', readyPublishes: 1 });
      queries.deployments = loaded([{ ...readyDeployment, version: 1 }]);
      await act(async () => root.render(<SiteOverviewPage />));
      expect(analytics.chart).toHaveBeenLastCalledWith(expect.objectContaining({ empty: 'overview.viewsEmptyLive' }));
    });

    it('keeps the generic empty message before the first publish', async () => {
      queries.project = loaded({ id: 'project-1', name: 'Docs', slug: 'docs', readyPublishes: 0 });
      queries.deployments = loaded([]);
      await act(async () => root.render(<SiteOverviewPage />));
      expect(analytics.chart).toHaveBeenLastCalledWith(expect.objectContaining({ empty: undefined }));
    });

    it('links each Activity line to its version and offers the full publish history', async () => {
      Object.assign(queries, {
        project: neverPublishedSite,
        deployments: loaded([
          { ...readyDeployment, id: 'dep-b', version: 4, status: 'BUILDING' },
          { ...readyDeployment, id: 'dep-f', status: 'FAILED' },
        ]),
      });
      await act(async () => root.render(<SiteOverviewPage />));
      const rows = [...container.querySelectorAll('[data-testid="activity-row"]')];
      expect(rows.map((row) => [row.getAttribute('data-to'), JSON.parse(row.getAttribute('data-params') ?? '{}')])).toEqual([
        ['/app/projects/$projectId/publishes/$deploymentId', { projectId: 'project-1', deploymentId: 'dep-b' }],
        ['/app/projects/$projectId/publishes/$deploymentId', { projectId: 'project-1', deploymentId: 'dep-f' }],
      ]);
      expect(rows[0]?.textContent).toContain('v4');
      const viewAll = container.querySelector('[data-testid="activity-view-all"]');
      expect(viewAll?.getAttribute('data-to')).toBe('/app/projects/$projectId/publishes');
      expect(viewAll?.textContent).toBe('overview.activity.viewAll');
    });

    it('shows a publish that just went live before the site is read again', async () => {
      Object.assign(queries, {
        project: loaded({ id: 'project-1', name: 'Docs', slug: 'docs', readyPublishes: 0 }),
        deployments: loaded([readyDeployment]),
      });
      await act(async () => root.render(<SiteOverviewPage />));
      expect(liveLink()?.getAttribute('href')).toBe('http://localhost:3000/sites/project-1');
      expect(container.textContent).not.toContain('overview.nudge.title');
    });
  });

  it('links a custom domain only once its DNS and HTTPS both work', async () => {
    queries.domains = loaded([domain({})]);
    await act(async () => root.render(<SiteOverviewPage />));
    expect(liveLink()?.getAttribute('href')).toBe('https://docs.example.com');
    expect(liveLink()?.textContent).toBe('docs.example.com');
  });

  it.each([
    { dnsStatus: 'ERROR', sslStatus: 'PENDING' },
    { dnsStatus: 'VERIFIED', sslStatus: 'PROVISIONING' },
  ])('keeps readers on the default address while the domain is not ready: %o', async (status) => {
    queries.domains = loaded([domain(status)]);
    await act(async () => root.render(<SiteOverviewPage />));
    expect(liveLink()?.getAttribute('href')).toBe('http://localhost:3000/sites/project-1');
  });

  it('explains a failed publish in plain words and keeps the raw reason folded away', async () => {
    queries.deployments = loaded([
      { ...readyDeployment, id: 'dep-2', version: 4, status: 'FAILED', error: 'Published revision exceeds export limits.' },
    ]);
    await act(async () => root.render(<SiteOverviewPage />));
    expect(container.textContent).toContain('overview.publishFailed.unknown');
    const details = container.querySelector('details');
    expect(details?.querySelector('summary')?.textContent).toBe('overview.publishFailed.technicalDetails');
    expect(details?.textContent).toContain('Published revision exceeds export limits.');
  });
});
