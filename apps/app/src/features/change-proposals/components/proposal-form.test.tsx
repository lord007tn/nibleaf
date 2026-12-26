// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiResponseError } from '@/hooks/api/client-helpers';

const mocks = vi.hoisted(() => ({
  base: { value: {} as Record<string, unknown> },
  members: { value: {} as Record<string, unknown> },
  create: vi.fn(),
  navigate: vi.fn(),
  confirm: vi.fn(),
  toast: vi.fn(),
  blocker: { value: undefined as undefined | { shouldBlockFn: () => Promise<boolean>; enableBeforeUnload: () => boolean } },
}));

vi.mock('@nibleaf/i18n/react', () => ({ useT: () => (key: string) => key }));
vi.mock('@tanstack/react-router', () => ({
  useParams: () => ({ projectId: 'site-1' }),
  useSearch: () => ({ pageId: 'page-1' }),
  useNavigate: () => mocks.navigate,
  useBlocker: (options: typeof mocks.blocker.value) => {
    mocks.blocker.value = options;
  },
  Link: ({ children, to, search, params: _, ...rest }: { children?: ReactNode; to: string; search?: object; params?: object }) => (
    <a {...rest} data-search={JSON.stringify(search ?? {})} href={to}>
      {children}
    </a>
  ),
}));
vi.mock('@tanstack/react-query', async (actual) => ({
  ...(await actual<typeof import('@tanstack/react-query')>()),
  useQuery: () => mocks.base.value,
}));
vi.mock('../api/query-options', () => ({ proposalBaseQueryOptions: () => ({}) }));
vi.mock('../api/mutations', () => ({ useCreateProposal: () => ({ mutateAsync: mocks.create }) }));
vi.mock('@/hooks/api', () => ({
  friendlyErrorMessage: (_t: unknown, error: { code?: string }, fallback: string) => error.code ?? fallback,
  useProjectMembers: () => mocks.members.value,
}));
vi.mock('@/services/auth-client', () => ({ useSession: () => ({ data: { user: { id: 'me' } } }) }));
vi.mock('@/components/project-settings/shared', () => ({ useConfirmSettingsDiscard: () => mocks.confirm }));
vi.mock('sonner', () => ({ toast: { error: mocks.toast } }));
// The editor holds an edit until it is asked to serialize it, as the real one does.
vi.mock('@/components/editor/tiptap-editor', () => ({
  TiptapEditor: ({
    value,
    onChange,
    draftRef,
    onUpload,
    dir,
  }: {
    value: string;
    onChange: (value: string) => void;
    draftRef: { current: unknown };
    onUpload?: unknown;
    dir: string;
  }) => {
    draftRef.current = { flush: () => typed.value !== null && onChange(typed.value), pending: () => typed.value !== null };
    return (
      <div data-dir={dir} data-testid="visual-editor" data-uploads={String(Boolean(onUpload))}>
        {value}
      </div>
    );
  },
}));
vi.mock('@/components/editor/markdown-source-editor', () => ({
  MarkdownSourceEditor: ({ value }: { value: string }) => <div data-testid="markdown-editor">{value}</div>,
}));
const typed = vi.hoisted(() => ({ value: null as string | null }));

import NewProposalPage from './new-proposal-page';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const live = { title: 'Refunds', description: 'How refunds work', content: 'Refunds take 5 days.' };
const member = (id: string, role: string) => ({ user: { id, name: id, email: `${id}@example.test` }, role });

let host: HTMLDivElement;
let root: Root;
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
const render = async () => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<NewProposalPage />));
  await settle();
};
const button = (name: string) => [...document.querySelectorAll('button')].find((item) => item.textContent === name);
const send = async () => {
  await act(async () => button('proposals.send')?.click());
  await settle();
};

beforeEach(() => {
  typed.value = null;
  mocks.base.value = { data: { pageId: 'page-1', direction: 'RTL', languageCode: 'ar', ...live }, isError: false };
  mocks.members.value = { data: { members: [member('me', 'owner'), member('mona', 'member'), member('viewer', 'viewer')] }, isError: false };
  mocks.create.mockResolvedValue({ id: 'proposal-1' });
  mocks.confirm.mockResolvedValue(false);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('Propose a change', () => {
  it('sends the live text it started from, the last typed text and the approver, then opens the proposal', async () => {
    await render();
    typed.value = 'Refunds take 3 days.';
    await send();
    expect(mocks.create).toHaveBeenCalledWith({
      pageId: 'page-1',
      base: live,
      title: 'Refunds',
      description: 'How refunds work',
      content: 'Refunds take 3 days.',
      reviewerId: 'mona',
    });
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: '/app/projects/$projectId/proposals/$proposalId',
      params: { projectId: 'site-1', proposalId: 'proposal-1' },
    });
  });

  it('edits in the direction of the page, not the dashboard, and offers no image upload', async () => {
    await render();
    const editor = host.querySelector<HTMLElement>('[data-testid="visual-editor"]');
    expect(editor?.dataset).toMatchObject({ dir: 'rtl', uploads: 'false' });
    expect(host.querySelector('input')?.dir).toBe('rtl');
  });

  it('switches to Markdown', async () => {
    await render();
    await act(async () => button('editor.editSource')?.click());
    await settle();
    expect(host.querySelector('[data-testid="markdown-editor"]')?.textContent).toBe(live.content);
  });

  it('asks for an approver when more than one person could approve, and never offers the author or a Viewer', async () => {
    mocks.members.value = {
      data: { members: [member('me', 'owner'), member('mona', 'member'), member('omar', 'admin'), member('viewer', 'viewer')] },
      isError: false,
    };
    await render();
    await send();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(host.textContent).toContain('proposals.approverRequired');
    const trigger = host.querySelector<HTMLElement>('[data-slot="select-trigger"]');
    expect(document.activeElement).toBe(trigger);
    await act(async () => trigger?.click());
    await settle();
    expect([...document.querySelectorAll('[data-slot="select-item"]')].map((item) => item.textContent)).toEqual(['mona', 'omar']);
  });

  it('says who to ask when nobody can approve', async () => {
    mocks.members.value = { data: { members: [member('me', 'owner'), member('viewer', 'viewer')] }, isError: false };
    await render();
    expect(host.textContent).toContain('proposals.noApprovers');
    expect(button('proposals.send')?.disabled).toBe(true);
  });

  it('keeps the text when sending fails, and guards it when leaving', async () => {
    mocks.create.mockRejectedValue(new ApiResponseError('changed', 409, 'proposal:live_changed'));
    await render();
    typed.value = 'Refunds take 3 days.';
    await send();
    expect(mocks.toast).toHaveBeenCalledWith('proposal:live_changed');
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="visual-editor"]')?.textContent).toBe('Refunds take 3 days.');
    expect(mocks.blocker.value?.enableBeforeUnload()).toBe(true);
    expect(await mocks.blocker.value?.shouldBlockFn()).toBe(true);
    expect(mocks.confirm).toHaveBeenCalled();
  });

  it('leaves without asking when nothing was written or the proposal was sent', async () => {
    await render();
    expect(await mocks.blocker.value?.shouldBlockFn()).toBe(false);
    typed.value = 'Refunds take 3 days.';
    await send();
    expect(await mocks.blocker.value?.shouldBlockFn()).toBe(false);
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it('says so when the page is not published', async () => {
    mocks.base.value = { isError: true, error: new ApiResponseError('no', 409, 'proposal:page_not_live') };
    await render();
    expect(host.textContent).toContain('proposals.notPublished');
    expect(host.querySelector('form')).toBeNull();
  });
});
