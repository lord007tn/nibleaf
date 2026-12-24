// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiResponseError } from '@/hooks/api/client-helpers';

const mocks = vi.hoisted(() => ({
  query: { value: {} as Record<string, unknown> },
  search: { value: {} as { edit?: true } },
  approve: vi.fn(),
  sendBack: vi.fn(),
  withdraw: vi.fn(),
  comment: vi.fn(),
  update: vi.fn(),
  refetch: vi.fn(),
}));

vi.mock('@nibleaf/i18n/react', () => ({
  useT: () => (key: string, vars?: Record<string, unknown>) => (vars ? `${key}(${Object.values(vars).join('|')})` : key),
  useLocale: () => ({ locale: 'en' }),
}));
vi.mock('@nibleaf/i18n/locale-state', () => ({ getLocale: () => 'en', renderedLocale: () => 'en', subscribeLanguage: () => () => undefined }));
vi.mock('@tanstack/react-router', () => ({
  useParams: () => ({ projectId: 'site-1', proposalId: 'proposal-1' }),
  useSearch: () => mocks.search.value,
  Link: ({ children, to, search, params, ...rest }: { children?: ReactNode; to: string; search?: object; params?: object }) => (
    <a {...rest} data-params={JSON.stringify(params ?? {})} data-search={JSON.stringify(search ?? {})} href={to}>
      {children}
    </a>
  ),
}));
vi.mock('@tanstack/react-query', async (actual) => ({
  ...(await actual<typeof import('@tanstack/react-query')>()),
  useQuery: () => mocks.query.value,
}));
vi.mock('../api/query-options', () => ({ proposalQueryOptions: () => ({}) }));
vi.mock('../api/mutations', () => ({
  useApproveProposal: () => ({ mutateAsync: mocks.approve }),
  useReturnProposal: () => ({ mutateAsync: mocks.sendBack }),
  useWithdrawProposal: () => ({ mutateAsync: mocks.withdraw }),
  useCommentOnProposal: () => ({ mutateAsync: mocks.comment, isPending: false }),
  useUpdateProposal: () => ({ mutateAsync: mocks.update }),
}));
vi.mock('@/hooks/api', () => ({
  friendlyErrorMessage: (_t: unknown, _error: unknown, fallback: string) => fallback,
  useLanguages: () => ({ data: [{ code: 'en', label: 'English' }] }),
  useProjectMembers: () => ({ data: { members: [] } }),
}));
vi.mock('@/components/project/publish-checks', () => ({ PublishChecks: () => <div data-testid="publish-checks" /> }));
vi.mock('./proposal-form', () => ({
  ProposalForm: ({ initial, direction, onSend }: { initial: { content: string }; direction: string; onSend: (values: object) => void }) => (
    <button data-direction={direction} data-testid="form" onClick={() => onSend({ content: 'new', reviewerId: 'mona' })} type="button">
      {initial.content}
    </button>
  ),
}));

import ProposalPage from './proposal-page';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const HASH = 'a'.repeat(64);
const none = { approve: false, return: false, edit: false, withdraw: false };
const approver = { ...none, approve: true, return: true };
const author = { ...none, edit: true, withdraw: true };
const proposal = (extra: Record<string, unknown> = {}) => ({
  id: 'proposal-1',
  pageId: 'page-1',
  direction: 'LTR',
  state: 'open',
  revision: 1,
  note: null,
  author: { id: 'sara', name: 'Sara' },
  reviewer: { id: 'mona', name: 'Mona' },
  deployment: null,
  text: { title: 'Refunds', description: null, content: 'Refunds take 3 days.' },
  before: { title: 'Refunds', description: null },
  after: { title: 'Refunds', description: null },
  diff: {
    path: 'billing/refunds',
    languageCode: 'en',
    truncated: false,
    lines: [
      { type: 'removed', text: 'Refunds take 5 days.', oldLine: 1, newLine: null },
      { type: 'added', text: 'Refunds take 3 days.', oldLine: null, newLine: 1 },
    ],
  },
  variableLines: [],
  version: null,
  scopeHash: HASH,
  blocker: null,
  checks: [],
  redirectIssues: [],
  fromGit: false,
  can: none,
  events: [{ id: 'e1', type: 'submitted', body: null, createdAt: '2026-12-20T10:00:00.000Z', user: { id: 'sara', name: 'Sara' } }],
  ...extra,
});

let host: HTMLDivElement;
let root: Root;
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
const show = async (data: ReturnType<typeof proposal>) => {
  mocks.query.value = { data, isPending: false, refetch: mocks.refetch };
  await act(async () => root.render(<ProposalPage />));
  await settle();
};
const buttons = () => [...host.querySelectorAll('[data-testid="proposal-actions"] > *')].map((item) => item.textContent);
const click = async (name: string, inside: ParentNode = document) => {
  const target = [...inside.querySelectorAll<HTMLElement>('button, a')].filter((item) => item.textContent === name).at(-1);
  if (!target) throw new Error(`No button ${name}`);
  await act(async () => target.click());
  await settle();
};
const dialog = () => document.querySelector<HTMLElement>('[data-slot="action-dialog"]');
const type = async (field: HTMLTextAreaElement | null | undefined, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(field, value);
    field?.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.search.value = {};
  for (const action of [mocks.approve, mocks.sendBack, mocks.withdraw, mocks.comment, mocks.update]) action.mockResolvedValue({ id: 'proposal-1' });
  mocks.refetch.mockResolvedValue(undefined);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  vi.resetAllMocks();
});

describe('Proposal', () => {
  it('shows what changes and that only this page is published', async () => {
    await show(proposal({ can: approver, note: 'Finance changed it', before: { title: 'Refund', description: 'Old words' } }));
    expect(host.textContent).toContain('proposals.onlyThisPage');
    expect(host.textContent).toContain('/billing/refunds');
    expect(host.textContent).toContain('Refunds take 5 days.');
    expect(host.textContent).toContain('Refunds take 3 days.');
    expect(host.textContent).toContain('Old words');
    expect(host.textContent).toContain('Finance changed it');
    // Nothing unusual happened, so nothing is marked.
    expect(host.querySelector('[data-slot="status-badge"]')).toBeNull();
  });

  it('names the documentation version when the site has several', async () => {
    await show(proposal({ version: 'v2.0' }));
    expect(host.textContent).toContain('v2.0');
  });

  it('shows the lines whose variables differ, which the text alone does not', async () => {
    const variableLines = [
      { type: 'removed', text: 'Costs {{price}}.', oldLine: 4, newLine: null },
      { type: 'added', text: 'Costs 5 USD.', oldLine: null, newLine: 4 },
    ];
    await show(proposal({}));
    expect(host.textContent).not.toContain('settings.variables.title');
    await show(proposal({ variableLines }));
    expect(host.textContent).toContain('settings.variables.title');
    expect(host.textContent).toContain('Costs {{price}}.');
  });

  it('says who proposed the change once, and lists only what happened since', async () => {
    const sent = proposal().events[0];
    await show(proposal({}));
    expect(host.querySelectorAll('li')).toHaveLength(0);
    expect(host.textContent).not.toContain('proposals.event.submitted');
    await show(proposal({ events: [sent, { ...sent, id: 'e2', type: 'returned', body: 'Say business days' }] }));
    expect([...host.querySelectorAll('li')].map((item) => item.textContent)).toEqual([expect.stringContaining('proposals.event.returned')]);
  });

  it('gives each person only what the server allows them', async () => {
    await show(proposal({ can: approver }));
    expect(buttons()).toEqual(['proposals.approve', 'proposals.return']);
    // The author, an Owner included, and any Editor who is not the approver.
    await show(proposal({ can: author }));
    expect(buttons()).toEqual(['proposals.edit', 'proposals.withdraw']);
    await show(proposal({ can: none }));
    expect(buttons()).toEqual([]);
    expect([...host.querySelectorAll('button')].map((item) => item.textContent)).toEqual(['proposals.addComment']);
  });

  it('approves the exact revision and site version on screen, after asking', async () => {
    await show(proposal({ can: approver, revision: 3 }));
    await click('proposals.approve');
    expect(mocks.approve).not.toHaveBeenCalled();
    await click('proposals.approve', dialog() ?? document);
    expect(mocks.approve).toHaveBeenCalledWith({ revision: 3, scopeHash: HASH });
  });

  it('never approves a revision that arrived behind the open dialog', async () => {
    await show(proposal({ can: approver, revision: 1 }));
    await click('proposals.approve');
    await show(proposal({ can: approver, revision: 2, scopeHash: 'b'.repeat(64) }));
    await click('proposals.approve', dialog() ?? document);
    expect(mocks.approve).toHaveBeenCalledWith({ revision: 1, scopeHash: HASH });
  });

  it('says so when the proposal changed while it was being read', async () => {
    await show(proposal({ can: approver, revision: 1 }));
    expect(host.textContent).not.toContain('proposals.changed');
    await show(proposal({ can: approver, revision: 2 }));
    expect(host.textContent).toContain('proposals.changed');
  });

  it('reads the proposal again, closes the dialog and moves to the notice when approval is refused as outdated', async () => {
    mocks.approve.mockRejectedValue(new ApiResponseError('changed', 409, 'proposal:revision_changed'));
    await show(proposal({ can: approver }));
    await click('proposals.approve');
    await click('proposals.approve', dialog() ?? document);
    expect(mocks.refetch).toHaveBeenCalled();
    await vi.waitFor(() => expect(dialog()).toBeNull());
    await settle();
    expect(document.activeElement?.textContent).toContain('proposals.changed');
  });

  it('keeps the dialog open to try again when another publish is in the way, and never says the proposal changed', async () => {
    mocks.approve.mockRejectedValue(new ApiResponseError('busy', 409, 'publish:busy'));
    await show(proposal({ can: approver }));
    await click('proposals.approve');
    await click('proposals.approve', dialog() ?? document);
    expect(dialog()?.textContent).toContain('proposals.actionFailed');
    expect(host.textContent).not.toContain('proposals.changed');
    await click('proposals.approve', dialog() ?? document);
    expect(mocks.approve).toHaveBeenCalledTimes(2);
  });

  it('keeps the dialog open with the reason when the server could not be reached', async () => {
    mocks.approve.mockRejectedValue(new TypeError('fetch failed'));
    await show(proposal({ can: approver }));
    await click('proposals.approve');
    await click('proposals.approve', dialog() ?? document);
    expect(dialog()?.textContent).toContain('proposals.actionFailed');
    expect(mocks.refetch).not.toHaveBeenCalled();
  });

  it.each([
    ['page_not_live', 'proposals.notPublished'],
    ['page_deleted', 'proposals.pageDeleted'],
    ['live_changed', 'proposals.liveChanged'],
    ['draft_conflict', 'proposals.draftConflict'],
    ['publish_in_progress', 'proposals.publishRunning'],
  ])('blocks approval and says why: %s', async (blocker, message) => {
    await show(proposal({ can: approver, blocker }));
    expect(host.querySelector('[data-slot="callout"]')?.textContent).toContain(message);
    expect(host.querySelectorAll('[data-slot="callout"]')).toHaveLength(1);
    await click('proposals.approve');
    expect(dialog()).toBeNull();
  });

  it.each([
    ['the page is not published', { blocker: 'page_not_live' }],
    ['the page is deleted', { blocker: 'page_deleted' }],
    ['the published page changed since', { blocker: 'live_changed' }],
    ['its publish failed', { state: 'publish_failed', deployment: { id: 'dep-4', version: 4 } }],
    ['its publish failed and is gone', { state: 'publish_failed' }],
    ['it was withdrawn', { state: 'withdrawn' }],
  ])('does not promise to publish only this page when %s', async (_name, extra) => {
    await show(proposal({ can: approver, ...extra }));
    expect(host.textContent).not.toContain('proposals.onlyThisPage');
    expect(host.textContent).toContain('/billing/refunds');
  });

  it.each(['draft_conflict', 'publish_in_progress', 'checks'])('still says so when approval only has to wait: %s', async (blocker) => {
    await show(proposal({ can: approver, blocker }));
    expect(host.textContent).toContain('proposals.onlyThisPage');
  });

  it('lists the failed checks and blocks approval', async () => {
    await show(proposal({ can: approver, blocker: 'checks', checks: [{ code: 'broken-internal-link' }] }));
    expect(host.querySelector('[data-testid="publish-checks"]')).not.toBeNull();
    await click('proposals.approve');
    expect(dialog()).toBeNull();
  });

  it('returns the proposal only with a comment', async () => {
    await show(proposal({ can: approver }));
    await click('proposals.return');
    await click('proposals.return', dialog() ?? document);
    expect(mocks.sendBack).not.toHaveBeenCalled();
    const field = dialog()?.querySelector('textarea');
    const error = dialog()?.querySelector('[role="alert"]');
    expect(error?.textContent).toBe('proposals.returnCommentRequired');
    expect(dialog()?.querySelector('[data-slot="action-dialog-error"]')).toBeNull();
    expect(field?.getAttribute('aria-invalid')).toBe('true');
    expect(field?.getAttribute('aria-describedby')).toBe(error?.id);
    expect(document.activeElement).toBe(field);
    await type(dialog()?.querySelector('textarea'), 'Say business days');
    await click('proposals.return', dialog() ?? document);
    expect(mocks.sendBack).toHaveBeenCalledWith({ revision: 1, body: 'Say business days' });
  });

  it('says why a written request could not be sent', async () => {
    mocks.sendBack.mockRejectedValue(new TypeError('fetch failed'));
    await show(proposal({ can: approver }));
    await click('proposals.return');
    await click('proposals.return', dialog() ?? document);
    await type(dialog()?.querySelector('textarea'), 'Say business days');
    await click('proposals.return', dialog() ?? document);
    expect(dialog()?.querySelector('[data-slot="action-dialog-error"]')?.textContent).toBe('proposals.actionFailed');
    expect(dialog()?.querySelector('textarea')?.value).toBe('Say business days');
  });

  it('withdraws after asking', async () => {
    await show(proposal({ can: author }));
    await click('proposals.withdraw');
    await click('proposals.withdraw', dialog() ?? document);
    expect(mocks.withdraw).toHaveBeenCalled();
  });

  it('marks and explains what went wrong: returned, and a failed publish with a way to it', async () => {
    await show(proposal({ can: author, state: 'returned' }));
    expect(host.querySelector('[data-slot="status-badge"]')?.textContent).toBe('proposals.state.returned');
    await show(proposal({ can: { ...none, approve: true }, state: 'publish_failed', deployment: { id: 'dep-4', version: 4 } }));
    expect(host.querySelector('[data-slot="status-badge"]')?.textContent).toBe('proposals.state.publishFailed');
    expect(host.querySelector('[data-slot="callout"]')?.textContent).toContain('proposals.publishFailed');
    expect(host.querySelector('[data-slot="callout"] a')?.getAttribute('data-params')).toContain('dep-4');
    expect(buttons()).toEqual(['proposals.approve']);
  });

  it('links a published change to its publish and reminds about the file in Git while it is open', async () => {
    await show(proposal({ fromGit: true, can: approver }));
    expect(host.querySelector('[data-slot="callout"]')?.textContent).toContain('proposals.fromGit');
    await show(proposal({ state: 'published', deployment: { id: 'dep-5', version: 5 } }));
    expect(host.textContent).toContain('proposals.publishedIn(5)');
    expect(host.textContent).not.toContain('proposals.onlyThisPage');
  });

  it('says a change is published when a later publish carried it', async () => {
    await show(proposal({ state: 'published', deployment: null }));
    expect(host.textContent).toContain('proposals.published');
    expect(host.textContent).not.toContain('proposals.onlyThisPage');
    expect(host.querySelector('[data-slot="callout"]')).toBeNull();
  });

  it('adds a comment and clears the box', async () => {
    await show(proposal({}));
    const box = host.querySelector('textarea');
    await type(box, 'Looks right');
    await click('proposals.addComment');
    expect(mocks.comment).toHaveBeenCalledWith('Looks right');
    expect(host.querySelector('textarea')?.value).toBe('');
  });

  it('keeps the edit form, with the revision and direction it opened with, when the proposal closes meanwhile', async () => {
    mocks.search.value = { edit: true };
    await show(proposal({ can: author, revision: 2, direction: 'RTL' }));
    await show(proposal({ can: none, state: 'published', revision: 3 }));
    expect(host.querySelector<HTMLElement>('[data-testid="form"]')?.dataset.direction).toBe('RTL');
    await click('Refunds take 3 days.');
    expect(mocks.update).toHaveBeenCalledWith({ expectedRevision: 2, content: 'new', reviewerId: 'mona' });
  });

  it('starts the edit form again when another proposal is shown in its place', async () => {
    mocks.search.value = { edit: true };
    await show(proposal({ can: author, revision: 2 }));
    const other = { id: 'proposal-2', revision: 5, direction: 'RTL', text: { title: 'Prices', description: null, content: 'Other text.' } };
    await show(proposal({ can: author, ...other }));
    expect(host.querySelector<HTMLElement>('[data-testid="form"]')?.dataset.direction).toBe('RTL');
    await click('Other text.');
    expect(mocks.update).toHaveBeenCalledWith({ expectedRevision: 5, content: 'new', reviewerId: 'mona' });
  });

  it('does not keep the edit form for another proposal the person may not edit', async () => {
    mocks.search.value = { edit: true };
    await show(proposal({ can: author }));
    await show(proposal({ can: approver, id: 'proposal-2' }));
    expect(host.querySelector('[data-testid="form"]')).toBeNull();
    expect(buttons()).toContain('proposals.approve');
  });

  it('shows the approver’s latest request above the edit form, until it is answered', async () => {
    mocks.search.value = { edit: true };
    const event = { type: 'returned', createdAt: '2026-12-21T10:00:00.000Z', user: { id: 'mona', name: 'Mona' } };
    const events = [
      ...proposal().events,
      { ...event, id: 'e2', body: 'Too short' },
      { ...event, id: 'e3', type: 'revised', body: null },
      { ...event, id: 'e4', body: 'Say business days' },
      { ...event, id: 'e5', type: 'commented', body: 'I agree' },
    ];
    await show(proposal({ can: author, state: 'returned', events }));
    expect(host.textContent).toContain('Say business days');
    for (const other of ['Too short', 'I agree']) expect(host.textContent).not.toContain(other);
    const form = host.querySelector('[data-testid="form"]') as HTMLElement;
    const request = [...host.querySelectorAll('p')].find((item) => item.textContent === 'Say business days') as HTMLElement;
    expect(request.compareDocumentPosition(form)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('shows no answered request above the edit form', async () => {
    mocks.search.value = { edit: true };
    const events = [...proposal().events, { id: 'e2', type: 'returned', body: 'Too short', createdAt: '2026-12-21T10:00:00.000Z', user: null }];
    await show(proposal({ can: author, state: 'open', events }));
    expect(host.querySelector('[data-testid="form"]')).not.toBeNull();
    expect(host.textContent).not.toContain('Too short');
  });

  it('shows the proposal, not the form, to someone who may not edit it', async () => {
    mocks.search.value = { edit: true };
    await show(proposal({ can: approver }));
    expect(host.querySelector('[data-testid="form"]')).toBeNull();
    expect(buttons()).toContain('proposals.approve');
  });

  it('says an unknown proposal was not found, and offers a retry for any other failure', async () => {
    mocks.query.value = { isPending: false, isError: true, error: new ApiResponseError('no', 404), refetch: mocks.refetch };
    await act(async () => root.render(<ProposalPage />));
    expect(host.querySelector('h1')?.textContent).toBe('notFound.title');
    mocks.query.value = { ...mocks.query.value, error: new ApiResponseError('no', 500) };
    await act(async () => root.render(<ProposalPage />));
    expect(host.querySelector('[role="alert"] button')).not.toBeNull();
  });
});
