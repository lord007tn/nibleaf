// @vitest-environment jsdom

import type { ReaderProblem, ReaderProblemsResult } from '@nibleaf/validators';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  dismiss: vi.fn(),
  undo: vi.fn(),
  createPage: vi.fn(),
  navigate: vi.fn(),
  copy: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() },
  analytics: vi.fn(),
  access: {} as { status: string; edit: string; retrying?: boolean; retry?: () => void },
  pages: { data: [] as unknown[] | undefined, isPending: false, isError: false, isFetching: false, refetch: vi.fn() },
  languages: [] as { id: string; code: string; label: string }[],
}));
vi.mock('@/env', () => ({ env: {} }));
vi.mock('@/services/api', () => ({
  api: {
    app: {
      projects: {
        ':projectId': { 'reader-problems': { $get: mocks.list, dismissals: { $post: mocks.dismiss, undo: { $post: mocks.undo } } } },
      },
    },
  },
}));
vi.mock('@/hooks/api', () => ({
  friendlyErrorMessage: (t: (key: string) => string, _error: unknown, key: string) => t(key),
  useLanguages: () => ({ data: mocks.languages, isSuccess: true, isPending: false, isError: false, isFetching: false, refetch: vi.fn() }),
  usePages: () => mocks.pages,
}));
vi.mock('@/hooks/api/mutations', () => ({ useCreatePage: () => ({ mutate: mocks.createPage, isPending: false }) }));
vi.mock('@/hooks/api/analytics', () => ({ useProjectAnalytics: () => mocks.analytics() }));
vi.mock('@/hooks/use-project-admin-status', () => ({ useProjectAdminStatus: () => mocks.access }));
vi.mock('@/lib/invitations', () => ({ copyToClipboard: mocks.copy }));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('@/components/analytics/views-area-chart', () => ({
  ViewsAreaChart: ({ unavailable, empty }: { unavailable?: boolean; empty?: string }) => (
    <div data-empty={empty} data-testid="chart" data-unavailable={Boolean(unavailable)} />
  ),
}));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mocks.navigate,
  Link: ({
    to,
    params: _params,
    search,
    children,
    onClick,
    ...props
  }: {
    to: string;
    params?: unknown;
    search?: object;
    children?: ReactNode;
    onClick?: (event: React.MouseEvent) => void;
  }) => (
    <a
      {...props}
      href={`${to}?${new URLSearchParams((search ?? {}) as Record<string, string>)}`}
      onClick={(event) => {
        event.preventDefault();
        onClick?.(event);
      }}
    >
      {children}
    </a>
  ),
}));

import { createQueryClient } from '@/integrations/tanstack-query/query-client';
import { OverviewMain } from './overview-main';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
// The page list (cmdk) measures itself and scrolls to its selection; jsdom has neither.
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe = () => undefined;
    unobserve = () => undefined;
    disconnect = () => undefined;
  },
);
Element.prototype.scrollIntoView = () => undefined;

const key = (character: string) => character.repeat(24);
const search = (id: string, overrides: Partial<ReaderProblem> = {}): ReaderProblem => ({
  id: `search:${id}`,
  recurring: true,
  subject: { kind: 'search', text: `term ${id}`, language: null },
  evidence: [{ type: 'zero_results', count: 4 }],
  pages: [],
  pagePath: null,
  conversationId: null,
  signals: [{ kind: 'search', key: key(id) }],
  ...overrides,
});
const QUESTION = 'My card ending 4242 was refused, why?';
const question = (overrides: Partial<ReaderProblem> = {}): ReaderProblem =>
  search('b', {
    id: 'question:b',
    subject: { kind: 'question', text: QUESTION, language: 'ar' },
    evidence: [
      { type: 'unanswered', count: 1 },
      { type: 'answer_not_helpful', count: 2 },
    ],
    conversationId: 'chat-1',
    signals: [{ kind: 'question', key: key('b') }],
    ...overrides,
  });
const rated = (overrides: Partial<ReaderProblem> = {}): ReaderProblem =>
  search('c', {
    id: 'page:c',
    subject: { kind: 'page', text: 'Exports', language: 'en' },
    evidence: [{ type: 'page_not_helpful', count: 6 }],
    pages: [{ id: 'page-c', title: 'Exports', language: 'en', match: 'rated' }],
    pagePath: 'guide/exports',
    signals: [{ kind: 'page', key: key('c') }],
    ...overrides,
  });
const readable: ReaderProblemsResult['sources'] = { search: 'available', questions: 'available', feedback: 'available' };
const ok = (data: unknown) => Response.json({ data });
const answer = (problems: ReaderProblem[], sources = readable) => mocks.list.mockImplementation(async () => ok({ problems, sources }));

describe('the overview main region', () => {
  let container: HTMLDivElement;
  let root: Root;
  let client: ReturnType<typeof createQueryClient>;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    client = createQueryClient();
    client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.access = { status: 'admin', edit: 'edit' };
    mocks.languages = [{ id: 'lang-en', code: 'en', label: 'English' }];
    mocks.pages = { data: [], isPending: false, isError: false, isFetching: false, refetch: vi.fn() };
    mocks.copy.mockResolvedValue(true);
    mocks.analytics.mockReturnValue({ data: { timeseries: [] }, isPending: false, isError: false, isFetching: false, refetch: vi.fn() });
    mocks.dismiss.mockImplementation(async () => ok({ dismissedUntil: '2027-01-22T00:00:00.000Z' }));
    mocks.undo.mockImplementation(async () => ok({ restored: true }));
    answer([]);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    client.clear();
    container.remove();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  const show = async (
    live: boolean | undefined = true,
    domains: { connectingDomain: string | null | undefined; domainsPending: boolean } = { connectingDomain: null, domainsPending: false },
  ) => {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <OverviewMain {...domains} initialRange="30d" live={live} projectId="site-1" />
        </QueryClientProvider>,
      ),
    );
    await settle();
  };
  const chart = () => container.querySelector('[data-testid="chart"]');
  const rows = () => [...container.querySelectorAll<HTMLElement>('[data-slot="data-list"] > li')];
  const button = (name: string, within: ParentNode = document.body) =>
    [...within.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === name);
  const press = async (element: HTMLElement | null | undefined) => {
    if (!element) throw new Error('nothing to press');
    await act(async () => element.click());
    await settle();
  };
  const openMenu = async (index: number) => {
    await press(rows()[index]?.querySelector<HTMLElement>('[aria-haspopup="menu"]'));
    return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  };
  const type = async (value: string) => {
    const input = document.querySelector<HTMLInputElement>('[role="dialog"] input');
    if (!input) throw new Error('no field');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  describe('what it shows', () => {
    it('lists the problems and no traffic when there is something to fix', async () => {
      answer([search('a'), question(), rated()]);
      await show();
      expect(container.querySelector('h2')?.textContent).toBe('Needs attention');
      expect(rows()).toHaveLength(3);
      expect(chart()).toBeNull();
      expect(rows()[1]?.textContent).toContain('1 unanswered question');
      expect(rows()[1]?.textContent).toContain('2 answers marked not helpful');
      // Reader wording keeps its own direction.
      expect(rows()[1]?.querySelector('[dir="auto"]')?.textContent).toBe(QUESTION);
    });

    it('shows the traffic chart under "Nothing needs attention." when everything was read', async () => {
      await show();
      expect(container.textContent).toContain('Nothing needs attention.');
      expect(container.querySelector('h2')).toBeNull();
      expect(chart()?.getAttribute('data-empty')).toContain('No visits yet');
    });

    it('says the same on a site whose other sources are off or not set up', async () => {
      answer([], { search: 'private', questions: 'not_configured', feedback: 'available' });
      await show();
      expect(container.textContent).toContain('Nothing needs attention.');
      expect(container.textContent).not.toContain('Turn on search terms');
    });

    it('offers Admins alone to turn on search terms when they are off', async () => {
      answer([], { ...readable, search: 'off' });
      await show();
      const link = [...container.querySelectorAll('a')].find((item) => item.textContent === 'Turn on search terms');
      expect(link?.getAttribute('href')).toContain('/app/projects/$projectId/analytics/search');
      mocks.access = { status: 'notAdmin', edit: 'edit' };
      await show();
      expect(container.textContent).not.toContain('Turn on search terms');
    });

    it('never says nothing needs attention while a source could not be read, and tries again', async () => {
      answer([], { ...readable, questions: 'unavailable' });
      await show();
      expect(container.textContent).not.toContain('Nothing needs attention.');
      expect(container.textContent).toContain("Some reader activity couldn't be checked.");
      expect(chart()).not.toBeNull();
      answer([search('a')]);
      await press(button('Try again', container));
      expect(rows()).toHaveLength(1);
    });

    it('claims nothing when there was more than it checked', async () => {
      answer([], { ...readable, feedback: 'partial' });
      await show();
      expect(container.textContent).not.toContain('Nothing needs attention.');
      expect(container.textContent).not.toContain("couldn't be checked");
      expect(chart()).not.toBeNull();
    });

    it('keeps the list and says so when only some sources failed', async () => {
      answer([search('a')], { ...readable, questions: 'unavailable' });
      await show();
      expect(rows()).toHaveLength(1);
      expect(container.textContent).toContain("Some reader activity couldn't be checked.");
    });

    it('treats a failed request like an unread source, with the chart still there', async () => {
      mocks.list.mockImplementation(async () => new Response('{}', { status: 400 }));
      await show();
      expect(container.textContent).not.toContain('Nothing needs attention.');
      expect(container.textContent).toContain("Couldn't check reader activity.");
      expect(container.textContent).not.toContain('Some reader activity');
      expect(chart()).not.toBeNull();
      // The same under the domain row, which has nothing to do with readers.
      await show(true, { connectingDomain: 'docs.acme.test', domainsPending: false });
      expect(rows()).toHaveLength(1);
      expect(container.textContent).toContain("Couldn't check reader activity.");
      expect(container.textContent).not.toContain('Some reader activity');
    });

    it('shows one error, whose retry reads both, when traffic is unknown too', async () => {
      const refetch = vi.fn();
      mocks.analytics.mockReturnValue({
        data: { availability: 'unavailable', timeseries: [] },
        isPending: false,
        isError: false,
        isFetching: false,
        refetch,
      });
      answer([], { search: 'unavailable', questions: 'unavailable', feedback: 'unavailable' });
      await show();
      expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
      expect(container.textContent).not.toContain("couldn't be checked");
      expect(chart()?.getAttribute('data-unavailable')).toBe('true');
      const calls = mocks.list.mock.calls.length;
      await press(button('Try again', container));
      expect(refetch).toHaveBeenCalledOnce();
      expect(mocks.list.mock.calls.length).toBe(calls + 1);
    });

    it('keeps one skeleton until the outcome is known, never an empty state first', async () => {
      mocks.list.mockImplementation(() => new Promise(() => undefined));
      await show();
      expect(container.querySelectorAll('[aria-busy="true"]')).toHaveLength(1);
      expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
      expect(chart()).toBeNull();
      // As many rows as the list opens with: three problems, and the domain when there is one.
      const placeholders = () => container.querySelectorAll('[data-slot="attention-skeleton-row"]');
      expect(placeholders()).toHaveLength(3);
      await show(true, { connectingDomain: 'docs.acme.test', domainsPending: false });
      expect(placeholders()).toHaveLength(4);
      await show();
      expect(container.textContent).not.toContain('Nothing needs attention.');
    });

    it('waits for the traffic too when there is nothing to list', async () => {
      mocks.analytics.mockReturnValue({ data: undefined, isPending: true, isError: false, isFetching: true, refetch: vi.fn() });
      await show();
      expect(container.querySelectorAll('[aria-busy="true"]')).toHaveLength(1);
      expect(chart()).toBeNull();
    });

    it('waits for the role, so editing actions never flash at a Viewer', async () => {
      mocks.access = { status: 'pending', edit: 'pending' };
      answer([search('a')]);
      await show();
      expect(rows()).toHaveLength(0);
      expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    });

    it('shows only the chart, and asks for no problems, before the first publish', async () => {
      answer([search('a')]);
      await show(false);
      expect(mocks.list).not.toHaveBeenCalled();
      expect(rows()).toHaveLength(0);
      expect(container.textContent).not.toContain('Nothing needs attention.');
      expect(chart()?.hasAttribute('data-empty')).toBe(false);
    });
  });

  describe('rows', () => {
    it('shows three repeated problems, then the rest and the one-offs, and moves focus to the first new row', async () => {
      const once = [question({ recurring: false }), rated({ recurring: false })];
      answer([...['1', '2', '3', '4'].map((id) => search(id)), ...once]);
      await show();
      expect(rows()).toHaveLength(3);
      expect(container.textContent).not.toContain('Possibly from one reader');
      await press(button('Show more', container));
      expect(rows()).toHaveLength(6);
      expect(container.querySelector('h3')?.textContent).toBe('Possibly from one reader');
      expect(document.activeElement?.textContent).toContain('term 4');
      expect(button('Show more', container)).toBeUndefined();
    });

    it('never says "once" above several votes that may all be one reader', async () => {
      answer([rated({ recurring: false, evidence: [{ type: 'page_not_helpful', count: 4 }] })]);
      await show();
      expect(container.querySelector('h3')?.textContent).toBe('Possibly from one reader');
      expect(rows()).toHaveLength(1);
      expect(rows()[0]?.textContent).toContain('4 not helpful votes');
      expect(container.textContent).not.toMatch(/\bonce\b/i);
    });

    it('opens the similar page and copies the term a search did not find', async () => {
      answer([search('a', { pages: [{ id: 'page-a', title: 'Exports', language: 'en', match: 'similar_title' }] })]);
      await show();
      const link = rows()[0]?.querySelector('a');
      expect(link?.textContent).toContain('Add term to \u2068Exports\u2069');
      expect(link?.getAttribute('href')).toBe('/app/projects/$projectId/editor?page=page-a');
      expect(link?.querySelector('button')).toBeNull();
      await press(link);
      expect(mocks.copy).toHaveBeenCalledWith('term a');
      expect(mocks.toast.success).toHaveBeenCalledWith('“\u2068term a\u2069” copied. Add it to the page.');
    });

    it('never copies a reader question', async () => {
      answer([question({ pages: [{ id: 'page-a', title: 'Billing', language: 'en', match: 'cited' }] })]);
      await show();
      const link = rows()[0]?.querySelector('a');
      expect(link?.textContent).toContain('Improve \u2068Billing\u2069');
      await press(link);
      expect(mocks.copy).not.toHaveBeenCalled();
    });

    it('offers the other matching pages with their language, and the page views, in the menu', async () => {
      mocks.languages = [
        { id: 'lang-en', code: 'en', label: 'English' },
        { id: 'lang-ar', code: 'ar', label: 'العربية' },
      ];
      answer([
        rated({
          conversationId: 'chat-1',
          pages: [
            { id: 'page-c', title: 'Exports', language: 'en', match: 'rated' },
            { id: 'page-d', title: 'التصدير', language: 'ar', match: 'cited' },
          ],
        }),
      ]);
      await show();
      const items = await openMenu(0);
      expect(items.map((item) => item.textContent)).toEqual(['التصديرالعربية', 'View conversation', 'View page analytics', 'Dismiss for 30 days']);
      expect(items.slice(0, 3).map((item) => item.getAttribute('href'))).toEqual([
        '/app/projects/$projectId/editor?page=page-d',
        '/app/projects/$projectId/ai?tab=gaps&range=30d&conversation=chat-1',
        '/app/projects/$projectId/analytics/pages?path=guide%2Fexports',
      ]);
    });

    it('chooses any page from a searchable list', async () => {
      mocks.pages.data = [
        { id: 'group', kind: 'GROUP', title: 'Guides', slug: 'guides', languageId: 'lang-en' },
        { id: 'page-z', kind: 'PAGE', title: 'Start', slug: 'start', languageId: 'lang-en' },
      ];
      answer([search('a')]);
      await show();
      await press((await openMenu(0)).find((item) => item.textContent === 'Choose a page'));
      const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
      expect(options.map((option) => option.textContent)).toEqual(['Start']);
      await press(options[0]);
      expect(mocks.copy).toHaveBeenCalledWith('term a');
      expect(mocks.navigate).toHaveBeenCalledWith({
        to: '/app/projects/$projectId/editor',
        params: { projectId: 'site-1' },
        search: { page: 'page-z' },
      });
    });
  });

  it('gives Viewers the list with only the two views, and no way to write, edit or dismiss', async () => {
    mocks.access = { status: 'notAdmin', edit: 'viewOnly' };
    answer([search('a'), question(), rated({ conversationId: 'chat-2' })]);
    await show();
    const [term, asked, page] = rows();
    expect(term?.querySelector('a, button')).toBeNull();
    expect(asked?.querySelector('a')?.getAttribute('href')).toContain('conversation=chat-1');
    expect(asked?.querySelector('button')).toBeNull();
    expect(page?.querySelector('a')?.getAttribute('href')).toContain('/analytics/pages');
    expect((await openMenu(2)).map((item) => item.textContent)).toEqual(['View conversation']);
  });

  describe('when the role could not be read', () => {
    const PERMISSIONS = "Couldn't check your permissions.";

    it('offers nothing that changes the site, and unlocks the list once the role is known', async () => {
      const retry = vi.fn();
      mocks.access = { status: 'pending', edit: 'unknown', retrying: false, retry };
      answer([search('a'), question(), rated({ conversationId: 'chat-2' })]);
      await show();
      expect(rows()).toHaveLength(3);
      expect(rows()[0]?.querySelector('a, button')).toBeNull();
      expect((await openMenu(2)).map((item) => item.textContent)).toEqual(['View conversation']);
      expect(document.body.textContent).not.toMatch(/Write a page|Improve|Add term|Choose a page|Dismiss/);
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(PERMISSIONS);
      await press(button('Try again', container));
      expect(retry).toHaveBeenCalledOnce();
      // Asking again keeps the rows on screen, still locked.
      mocks.access = { status: 'pending', edit: 'pending', retrying: true, retry };
      await show();
      expect(rows()).toHaveLength(3);
      expect(rows()[0]?.querySelector('a, button')).toBeNull();
      mocks.access = { status: 'notAdmin', edit: 'edit', retrying: false, retry };
      await show();
      expect(rows()[0]?.textContent).toContain('Write a page');
      expect(container.textContent).not.toContain(PERMISSIONS);
    });

    it('offers the retry with nothing listed too, and folds it into the traffic error', async () => {
      const retry = vi.fn();
      mocks.access = { status: 'pending', edit: 'unknown', retrying: false, retry };
      await show();
      expect(container.textContent).toContain(PERMISSIONS);
      mocks.analytics.mockReturnValue({ data: undefined, isPending: false, isError: true, isFetching: false, refetch: vi.fn() });
      await show();
      expect(container.textContent).not.toContain(PERMISSIONS);
      expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
      await press(button('Try again', container));
      expect(retry).toHaveBeenCalledOnce();
    });
  });

  describe('a custom domain that is not connected yet', () => {
    const connecting = { connectingDomain: 'docs.acme.test', domainsPending: false };

    it('leads the list for Admins and opens the domain settings', async () => {
      answer([...['1', '2', '3', '4'].map((id) => search(id))]);
      await show(true, connecting);
      expect(rows()).toHaveLength(4);
      const link = rows()[0]?.querySelector('a');
      expect(link?.textContent).toBe('docs.acme.testDomain not connected yetFinish domain setup');
      expect(link?.getAttribute('href')).toBe('/app/projects/$projectId/settings?section=domain');
      expect(rows()[0]?.querySelector('button')).toBeNull();
      await press(button('Show more', container));
      expect(document.activeElement?.textContent).toContain('term 4');
    });

    it('is listed on its own when readers ran into nothing', async () => {
      await show(true, connecting);
      expect(container.querySelector('h2')?.textContent).toBe('Needs attention');
      expect(rows()).toHaveLength(1);
      expect(chart()).toBeNull();
      expect(container.textContent).not.toContain('Nothing needs attention.');
    });

    it('is not offered to anyone who cannot finish it, who is not told that all is well either', async () => {
      mocks.access = { status: 'notAdmin', edit: 'edit' };
      await show(true, connecting);
      expect(rows()).toHaveLength(0);
      expect(chart()).not.toBeNull();
      expect(container.textContent).not.toContain('Nothing needs attention.');
    });

    it('waits for the domains, and claims nothing when they could not be read', async () => {
      await show(true, { connectingDomain: undefined, domainsPending: true });
      expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
      await show(true, { connectingDomain: undefined, domainsPending: false });
      expect(chart()).not.toBeNull();
      expect(container.textContent).not.toContain('Nothing needs attention.');
    });
  });

  describe('dismissing', () => {
    it('hides the row at once, says so, and brings it back with Undo', async () => {
      answer([search('a'), rated()]);
      await show();
      answer([rated()]);
      await press((await openMenu(0)).find((item) => item.textContent === 'Dismiss for 30 days'));
      expect(mocks.dismiss).toHaveBeenCalledWith({ param: { projectId: 'site-1' }, json: { signals: [{ kind: 'search', key: key('a') }] } });
      expect(rows()).toHaveLength(1);
      const [message, options] = mocks.toast.success.mock.calls[0] as [string, { action: { label: string; onClick: () => void } }];
      expect([message, options.action.label]).toEqual(['Dismissed for 30 days', 'Undo']);
      answer([search('a'), rated()]);
      await act(async () => options.action.onClick());
      await settle();
      expect(mocks.undo).toHaveBeenCalledWith({ param: { projectId: 'site-1' }, json: { signals: [{ kind: 'search', key: key('a') }] } });
      expect(rows()).toHaveLength(2);
    });

    it('hides the row before the server answers, and puts it back in its place when it fails', async () => {
      let refuse: (response: Response) => void = () => undefined;
      mocks.dismiss.mockImplementation(
        () =>
          new Promise<Response>((resolve) => {
            refuse = resolve;
          }),
      );
      answer([search('1'), search('2'), search('3')]);
      await show();
      await press((await openMenu(1)).find((item) => item.textContent === 'Dismiss for 30 days'));
      expect(rows().map((row) => row.querySelector('[dir="auto"]')?.textContent)).toEqual(['term 1', 'term 3']);
      // The refetch never answers here, so what is shown is the rollback itself.
      mocks.list.mockImplementation(() => new Promise(() => undefined));
      await act(async () => refuse(new Response('{}', { status: 500 })));
      await settle();
      expect(rows().map((row) => row.querySelector('[dir="auto"]')?.textContent)).toEqual(['term 1', 'term 2', 'term 3']);
      expect(mocks.toast.error).toHaveBeenCalledWith("Couldn't dismiss it. Try again.");
      expect(mocks.toast.success).not.toHaveBeenCalled();
    });

    it('says the limit is reached, not to try again, when no more can be dismissed', async () => {
      mocks.dismiss.mockImplementation(async () => new Response('{}', { status: 409 }));
      answer([search('a')]);
      await show();
      await press((await openMenu(0)).find((item) => item.textContent === 'Dismiss for 30 days'));
      expect(rows()).toHaveLength(1);
      expect(mocks.toast.error.mock.calls).toEqual([['Your team has reached the limit for dismissed problems. Each dismissal ends after 30 days.']]);
    });

    it('swaps to the chart and keeps focus on the region when the last problem goes', async () => {
      answer([search('a')]);
      await show();
      answer([]);
      await press((await openMenu(0)).find((item) => item.textContent === 'Dismiss for 30 days'));
      expect(container.textContent).toContain('Nothing needs attention.');
      expect(chart()).not.toBeNull();
      expect(container.contains(document.activeElement)).toBe(true);
    });
  });

  describe('writing a page', () => {
    const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

    it('starts a search term as the title and opens the draft', async () => {
      answer([search('a')]);
      await show();
      await press(rows()[0]?.querySelector('button'));
      expect(dialog()?.querySelector('input')?.value).toBe('term a');
      mocks.createPage.mockImplementation((_draft, { onSuccess }: { onSuccess: (page: { id: string }) => void }) => onSuccess({ id: 'draft-1' }));
      await press(button('Create draft'));
      expect(mocks.createPage.mock.calls[0]?.[0]).toEqual({ title: 'term a' });
      expect(mocks.navigate).toHaveBeenCalledWith({
        to: '/app/projects/$projectId/editor',
        params: { projectId: 'site-1' },
        search: { page: 'draft-1' },
      });
    });

    it('shows a long question in full, with nothing cut or scrolling inside the dialog', async () => {
      const text = 'Why does the invoice show one total for the whole company? '.repeat(8).trim();
      answer([question({ subject: { kind: 'question', text, language: 'en' } })]);
      await show();
      await press(rows()[0]?.querySelector('button'));
      const shown = [...(dialog()?.querySelectorAll('p') ?? [])].find((item) => item.textContent === text);
      expect(shown?.className).not.toMatch(/max-h-|overflow-|line-clamp-/);
      expect(dialog()?.className).toContain('overflow-y-auto');
    });

    it('never makes a question the title or the body of a page', async () => {
      mocks.languages = [
        { id: 'lang-en', code: 'en', label: 'English' },
        { id: 'lang-ar', code: 'ar', label: 'العربية' },
      ];
      answer([question()]);
      await show();
      await press(rows()[0]?.querySelector('button'));
      expect(dialog()?.textContent).toContain(QUESTION);
      expect(dialog()?.querySelector('input')?.value).toBe('');
      await press(button('Create draft'));
      expect(dialog()?.textContent).toContain('Enter a page title.');
      await type(`  ${QUESTION.toUpperCase()} `);
      await press(button('Create draft'));
      expect(dialog()?.textContent).toContain('Use your own words.');
      expect(mocks.createPage).not.toHaveBeenCalled();
      await type('Refused payments');
      await press(button('Create draft'));
      // Only the typed title, in the question's language: no content at all.
      expect(mocks.createPage.mock.calls.map(([draft]) => draft)).toEqual([{ title: 'Refused payments', languageId: 'lang-ar' }]);
    });

    it('keeps the form open with the reason when the draft cannot be created', async () => {
      answer([search('a')]);
      await show();
      await press(rows()[0]?.querySelector('button'));
      mocks.createPage.mockImplementation((_draft, { onError }: { onError: (error: Error) => void }) => onError(new Error('offline')));
      await press(button('Create draft'));
      expect(dialog()?.textContent).toContain('Could not create the draft.');
      expect(mocks.navigate).not.toHaveBeenCalled();
    });
  });
});
