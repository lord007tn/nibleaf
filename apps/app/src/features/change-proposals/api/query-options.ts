import type { RedirectValidationIssue } from '@nibleaf/shared/redirects';
import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { getData } from '@/hooks/api/client-helpers';
import type { PendingChange, PublishCheck } from '@/hooks/api/types';
import { api } from '@/services/api';
import type { ProposalState, ProposalText } from '../model/proposals';
import { proposalKeys } from './keys';

interface Person {
  id: string;
  name: string;
}

interface ProposalListItem {
  id: string;
  title: string;
  state: ProposalState;
  author: Person | null;
  reviewer: Person | null;
}

interface ProposalPage {
  items: ProposalListItem[];
  nextCursor: string | null;
}

/** The published page a new proposal starts from. */
interface ProposalBase extends ProposalText {
  pageId: string;
  direction: 'LTR' | 'RTL';
  languageCode: string;
}

export interface ProposalEvent {
  id: string;
  type: 'submitted' | 'revised' | 'commented' | 'returned' | 'approved' | 'withdrawn';
  body: string | null;
  createdAt: string;
  user: Person | null;
}

export interface Proposal {
  id: string;
  pageId: string;
  direction: 'LTR' | 'RTL';
  state: ProposalState;
  revision: number;
  note: string | null;
  author: Person | null;
  reviewer: Person | null;
  /** The publish that carries the approved change. None when that one failed and a later one did. */
  deployment: { id: string; version: number } | null;
  /** The proposed text as written, for the author's form. */
  text: ProposalText;
  before: Pick<ProposalText, 'title' | 'description'>;
  after: Pick<ProposalText, 'title' | 'description'>;
  diff: Pick<PendingChange, 'path' | 'languageCode' | 'lines' | 'truncated'>;
  /** The changed lines, as written, whose variables differ: `diff` can't show those. */
  variableLines: PendingChange['lines'];
  /** The page's documentation version, when the site has several. */
  version: string | null;
  /** Names the exact site version approving would publish. */
  scopeHash: string | null;
  blocker: 'page_not_live' | 'page_deleted' | 'live_changed' | 'draft_conflict' | 'publish_in_progress' | 'checks' | null;
  checks: PublishCheck[];
  redirectIssues: RedirectValidationIssue[];
  /** The page comes from a file in Git, where the change is not made. */
  fromGit: boolean;
  can: { approve: boolean; return: boolean; edit: boolean; withdraw: boolean };
  events: ProposalEvent[];
}

/** While this change or another one is being published, re-read until it settles. */
const POLL_MS = 3000;

export const proposalsQueryOptions = (projectId: string, status: 'open' | 'closed') =>
  infiniteQueryOptions({
    queryKey: proposalKeys.list(projectId, status),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) =>
      getData<ProposalPage>(
        await api.app.projects[':projectId']['change-proposals'].$get({
          param: { projectId },
          query: { status, ...(pageParam ? { cursor: pageParam } : {}) },
        }),
        'proposals',
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

export const proposalBaseQueryOptions = (projectId: string, pageId: string) =>
  queryOptions({
    queryKey: proposalKeys.base(projectId, pageId),
    queryFn: async () =>
      getData<ProposalBase>(
        await api.app.projects[':projectId']['change-proposals'].base.$get({ param: { projectId }, query: { pageId } }),
        'the published page',
      ),
    // The author writes on top of this text: read it again for every new form,
    // and never replace it under one that is open.
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
  });

export const proposalQueryOptions = (projectId: string, id: string) =>
  queryOptions({
    queryKey: proposalKeys.detail(projectId, id),
    queryFn: async () =>
      getData<Proposal>(await api.app.projects[':projectId']['change-proposals'][':id'].$get({ param: { projectId, id } }), 'the proposal'),
    // An approver decides on what this shows, so never open on an old copy.
    staleTime: 0,
    refetchInterval: ({ state: { data } }) => (data?.state === 'publishing' || data?.blocker === 'publish_in_progress' ? POLL_MS : false),
  });
