import { beforeEach, describe, expect, it, vi } from 'vitest';

interface Dismissal {
  projectId: string;
  kind: string;
  signalKey: string;
  expiresAt: Date;
}
const mocks = vi.hoisted(() => ({
  mode: 'clickhouse',
  ready: true,
  project: vi.fn(),
  terms: vi.fn(),
  questions: vi.fn(),
  votes: vi.fn(),
  relationalVotes: vi.fn(),
  findPages: vi.fn(),
  groupPages: vi.fn(),
  writePage: vi.fn(),
  warn: vi.fn(),
  dismissals: [] as Dismissal[],
}));
vi.mock('./projects', () => ({ assertProjectInOrg: mocks.project }));
vi.mock('@/lib/ai-search/conversation-archive', () => ({ aiConversationCaptureReady: () => mocks.ready }));
vi.mock('@/lib/relational-analytics', () => ({ relationalPageFeedbackVotes: mocks.relationalVotes }));
vi.mock('@nibleaf/logger', () => ({ createLogger: () => ({ warn: mocks.warn }) }));
vi.mock('@nibleaf/clickhouse', async (original) => ({
  ...(await original<object>()),
  keys: () => ({ ANALYTICS_MODE: mocks.mode }),
  withInsightsCache: (scope: unknown, _key: string, load: (scope: unknown) => unknown) => load(scope),
  queryFailedSearchTerms: mocks.terms,
  queryAiQuestionProblems: mocks.questions,
  queryPageFeedbackVotes: mocks.votes,
}));
vi.mock('@nibleaf/database', () => {
  // Enough of the dismissal table to run the real queries' filters against rows.
  interface Where {
    projectId: string;
    expiresAt?: { gt?: Date; lte?: Date };
    OR?: { kind: string; signalKey: string }[];
  }
  const matches = (where: Where) => (row: Dismissal) =>
    row.projectId === where.projectId &&
    (!where.expiresAt?.gt || row.expiresAt > where.expiresAt.gt) &&
    (!where.expiresAt?.lte || row.expiresAt <= where.expiresAt.lte) &&
    (!where.OR || where.OR.some(({ kind, signalKey }) => row.kind === kind && row.signalKey === signalKey));
  const readerProblemDismissal = {
    findMany: async ({ where }: { where: Where }) => mocks.dismissals.filter(matches(where)),
    count: async ({ where }: { where: Where }) => mocks.dismissals.filter(matches(where)).length,
    deleteMany: async ({ where }: { where: Where }) => {
      const match = matches(where);
      mocks.dismissals = mocks.dismissals.filter((row) => !match(row));
    },
    createMany: async ({ data }: { data: Dismissal[] }) => {
      mocks.dismissals.push(...data);
    },
  };
  const prisma = {
    readerProblemDismissal,
    page: { findMany: mocks.findPages, groupBy: mocks.groupPages, create: mocks.writePage, update: mocks.writePage, upsert: mocks.writePage },
    $queryRaw: async () => [],
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => {
      const before = [...mocks.dismissals];
      try {
        return await work(prisma);
      } catch (error) {
        mocks.dismissals = before;
        throw error;
      }
    },
  };
  return { prisma };
});

import { dismissReaderProblem, listReaderProblems, restoreReaderProblem } from './reader-problems';

const TERM = 'reset password';
const QUESTION = 'Why was my invoice rejected?';
const PATH = 'guides/install';
const meta = { availability: 'complete' };
const publicConfig = { analytics: { storePublicSearchTerms: true } };
const project = (extra: object = {}) => ({ id: 'site', dataTenantId: 'original-partition', accessMode: 'PUBLIC', config: publicConfig, ...extra });
const PAGE = { id: 'install', title: 'Install', path: PATH, language: { code: 'en' } };

beforeEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  mocks.mode = 'clickhouse';
  mocks.ready = true;
  mocks.dismissals = [];
  mocks.project.mockResolvedValue(project());
  mocks.terms.mockResolvedValue({ meta, terms: [{ termId: 'a'.repeat(24), term: TERM, visits: 3, zeroResults: 3, noClicks: 0 }] });
  mocks.questions.mockResolvedValue([
    {
      key: 'b'.repeat(64),
      question: QUESTION,
      language: 'en',
      unanswered: 2,
      notHelpful: 0,
      conversations: 2,
      conversationId: 'conversation',
      citedPageIds: [],
    },
  ]);
  const votes = [{ path: PATH, helpful: 0, notHelpful: 2, voters: 2 }];
  mocks.votes.mockResolvedValue({ meta, pages: votes });
  mocks.relationalVotes.mockResolvedValue(votes);
  mocks.groupPages.mockImplementation(async ({ where }: { where: { path: { in: string[] } } }) =>
    where.path.in.includes(PATH) ? [{ path: PATH, _count: { _all: 1 }, _min: { id: 'install' } }] : [],
  );
  mocks.findPages.mockResolvedValue([PAGE]);
});
const list = () => listReaderProblems('org', 'site');
const kinds = async () => (await list()).problems.map(({ subject }) => subject.kind).sort();

describe('reading', () => {
  it('lists all three kinds, from the stored data partition, within fixed limits', async () => {
    const result = await list();
    expect(result.problems.map(({ subject }) => subject.text).sort()).toEqual(['Install', QUESTION, TERM].sort());
    expect(result.sources).toEqual({ search: 'available', questions: 'available', feedback: 'available' });
    expect(mocks.project).toHaveBeenCalledWith('org', 'site');
    const partition = { tenantId: 'original-partition', projectId: 'site' };
    expect(mocks.terms).toHaveBeenCalledWith(expect.objectContaining({ ...partition, visibility: 'visible' }), 50);
    expect(mocks.questions).toHaveBeenCalledWith(partition, 50);
    expect(mocks.votes).toHaveBeenCalledWith(expect.objectContaining(partition), 50);
    for (const [query] of [...mocks.findPages.mock.calls, ...mocks.groupPages.mock.calls]) {
      expect(query.where).toMatchObject({ projectId: 'site', kind: 'PAGE' });
      expect(JSON.stringify(query.select ?? {})).not.toContain('content');
    }
    expect(mocks.findPages).toHaveBeenCalledWith(expect.objectContaining({ take: 5000 }));
  });
  it('checks the website belongs to the organization before reading anything', async () => {
    mocks.project.mockRejectedValue(new Error('not found'));
    await expect(list()).rejects.toThrow('not found');
    await expect(dismissReaderProblem('org', 'site', [{ kind: 'page', key: 'a'.repeat(64) }])).rejects.toThrow('not found');
    await expect(restoreReaderProblem('org', 'site', [{ kind: 'page', key: 'a'.repeat(64) }])).rejects.toThrow('not found');
    expect(mocks.terms).not.toHaveBeenCalled();
    expect(mocks.dismissals).toEqual([]);
  });
  it('works from page feedback alone, in PostgreSQL, without ClickHouse', async () => {
    mocks.mode = 'disabled';
    const result = await list();
    expect(result.problems).toEqual([
      expect.objectContaining({
        recurring: true,
        evidence: [{ type: 'page_not_helpful', count: 2 }],
        pages: [{ id: 'install', title: 'Install', language: 'en', match: 'rated' }],
      }),
    ]);
    expect(result.sources).toEqual({ search: 'not_configured', questions: 'not_configured', feedback: 'available' });
    expect(mocks.relationalVotes).toHaveBeenCalledWith('site', expect.any(Date), 50);
    for (const query of [mocks.terms, mocks.questions, mocks.votes]) expect(query).not.toHaveBeenCalled();
  });
});

describe('privacy', () => {
  it('passes on no field a query returned beyond the documented ones', async () => {
    const extra = { session_hash: 'reader-session', comment: 'reader comment', answer: 'full answer' };
    mocks.terms.mockResolvedValue({ meta, terms: [{ termId: 'a'.repeat(24), term: TERM, visits: 3, zeroResults: 3, noClicks: 0, ...extra }] });
    mocks.votes.mockResolvedValue({ meta, pages: [{ path: PATH, helpful: 0, notHelpful: 2, voters: 2, ...extra }] });
    mocks.findPages.mockResolvedValue([{ ...PAGE, content: 'draft body' }]);
    const result = JSON.stringify(await list());
    for (const text of [...Object.values(extra), 'draft body', 'original-partition']) expect(result).not.toContain(text);
  });
  it('never writes a page, so a question cannot become a title or body', async () => {
    for (const problem of (await list()).problems) {
      await dismissReaderProblem('org', 'site', problem.signals);
      await restoreReaderProblem('org', 'site', problem.signals);
    }
    expect(mocks.writePage).not.toHaveBeenCalled();
  });
});

describe('sources that fail', () => {
  const failed = { meta: { availability: 'unavailable' }, terms: [], pages: [] };
  it.each([
    ['search', 'search', () => mocks.terms.mockResolvedValue(failed)],
    ['questions', 'question', () => mocks.questions.mockRejectedValue(new Error(QUESTION))],
    ['feedback', 'page', () => mocks.votes.mockResolvedValue(failed)],
  ] as const)('reports %s as unavailable and keeps the others', async (source, kind, fail) => {
    fail();
    const result = await list();
    expect(result.sources[source]).toBe('unavailable');
    expect(Object.values(result.sources).filter((status) => status === 'available')).toHaveLength(2);
    expect(result.problems.map(({ subject }) => subject.kind)).toHaveLength(2);
    expect(result.problems.map(({ subject }) => subject.kind)).not.toContain(kind);
    // Falling back to PostgreSQL would pass old or partial votes off as the real ones.
    expect(mocks.relationalVotes).not.toHaveBeenCalled();
  });
  it('never logs what readers wrote', async () => {
    mocks.questions.mockRejectedValue(new Error(QUESTION));
    await list();
    expect(mocks.warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain(QUESTION);
  });
});

describe('search terms follow the existing rules', () => {
  it.each([
    ['private', project({ accessMode: 'INVITED' })],
    ['private', project({ config: { ...publicConfig, visibility: 'private' } })],
    ['off', project({ config: {} })],
    ['off', project({ config: null })],
  ])('reads no terms when they are %s', async (status, site) => {
    mocks.project.mockResolvedValue(site);
    const result = await list();
    expect(result.sources.search).toBe(status);
    expect(mocks.terms).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain(TERM);
  });
  it('says when questions are no longer saved, and still lists the ones that were', async () => {
    mocks.project.mockResolvedValue(project({ config: { ...publicConfig, search: { aiConversationCapture: false } } }));
    expect((await list()).sources.questions).toBe('off');
    expect(await kinds()).toContain('question');
    mocks.project.mockResolvedValue(project());
    mocks.ready = false;
    expect((await list()).sources.questions).toBe('not_configured');
  });
});

describe('page paths', () => {
  const votes = (...paths: string[]) =>
    mocks.votes.mockResolvedValue({ meta, pages: paths.map((path) => ({ path, helpful: 0, notHelpful: 2, voters: 2 })) });
  const rated = async () => (await list()).problems.find(({ subject }) => subject.kind === 'page');
  it('offers no page when languages or versions share the path', async () => {
    mocks.groupPages.mockResolvedValue([{ path: PATH, _count: { _all: 2 }, _min: { id: 'install' } }]);
    expect(await rated()).toMatchObject({ pages: [], pagePath: PATH });
  });
  it('leaves out a deleted page', async () => {
    votes('guides/deleted');
    expect(await rated()).toBeUndefined();
  });
  it('counts one page once however its path was recorded, without adding up voters', async () => {
    votes(PATH, `/${PATH}/`);
    expect(await rated()).toMatchObject({ evidence: [{ type: 'page_not_helpful', count: 4 }] });
    mocks.votes.mockResolvedValue({ meta, pages: [PATH, `/${PATH}`].map((path) => ({ path, helpful: 0, notHelpful: 1, voters: 1 })) });
    expect((await rated())?.recurring).toBe(false);
  });
  it('ignores a path PostgreSQL cannot store instead of failing the list', async () => {
    votes('guides%00install', PATH);
    expect((await rated())?.pagePath).toBe(PATH);
    expect(JSON.stringify(mocks.groupPages.mock.calls)).not.toContain('\\u0000');
  });
});

describe('dismissing', () => {
  const dismissAll = async () => {
    for (const problem of (await list()).problems) await dismissReaderProblem('org', 'site', problem.signals);
  };
  it('hides a problem for 30 days, then lets it return', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime('2026-12-01T00:00:00Z');
    await dismissAll();
    expect(await kinds()).toEqual([]);
    vi.setSystemTime('2026-12-30T23:59:59Z');
    expect(await kinds()).toEqual([]);
    vi.setSystemTime('2026-12-31T00:00:01Z');
    expect(await kinds()).toEqual(['page', 'question', 'search']);
  });
  it('stores hashes and dates only: no term, question or path', async () => {
    await dismissAll();
    expect(mocks.dismissals).toHaveLength(3);
    for (const row of mocks.dismissals) {
      expect(Object.keys(row).sort()).toEqual(['expiresAt', 'kind', 'projectId', 'signalKey']);
      expect(row.signalKey).toMatch(/^[a-f0-9]{24,64}$/u);
    }
    const stored = JSON.stringify(mocks.dismissals);
    for (const text of [TERM, QUESTION, PATH, 'Install']) expect(stored).not.toContain(text);
  });
  it('undoes a dismissal, for this website only', async () => {
    const signals = (await list()).problems.find(({ subject }) => subject.kind === 'page')?.signals ?? [];
    await dismissReaderProblem('org', 'site', signals);
    mocks.project.mockResolvedValue(project({ id: 'other-site' }));
    await restoreReaderProblem('org', 'other-site', signals);
    expect(mocks.dismissals).toHaveLength(1);
    mocks.project.mockResolvedValue(project());
    expect(await kinds()).toEqual(['question', 'search']);
    await restoreReaderProblem('org', 'site', signals);
    expect(await kinds()).toEqual(['page', 'question', 'search']);
  });
  it("is not affected by another website's dismissals", async () => {
    await dismissAll();
    mocks.project.mockResolvedValue(project({ id: 'other-site' }));
    expect(await kinds()).toEqual(['question', 'search', 'page'].sort());
  });
  it('reads past dismissed signals, so they never hide the rest', async () => {
    await dismissAll();
    await list();
    expect(mocks.terms).toHaveBeenLastCalledWith(expect.anything(), 51);
    expect(mocks.questions).toHaveBeenLastCalledWith(expect.anything(), 51);
    expect(mocks.votes).toHaveBeenLastCalledWith(expect.anything(), 51);
  });
  it('drops expired rows, renews a repeated dismissal and refuses past the limit', async () => {
    const row = (index: number, expiresAt: Date) => ({ projectId: 'site', kind: 'page', signalKey: String(index).padStart(64, '0'), expiresAt });
    const later = new Date(Date.now() + 1000);
    mocks.dismissals = [row(0, new Date(Date.now() - 1000)), ...Array.from({ length: 499 }, (_, index) => row(index + 1, later))];
    const signal = (index: number) => [{ kind: 'page' as const, key: String(index).padStart(64, '0') }];
    await dismissReaderProblem('org', 'site', signal(1));
    expect(mocks.dismissals).toHaveLength(499);
    expect(mocks.dismissals.find(({ signalKey }) => signalKey === signal(1)[0]?.key)?.expiresAt).not.toEqual(later);
    await dismissReaderProblem('org', 'site', signal(1000));
    await expect(dismissReaderProblem('org', 'site', signal(1001))).rejects.toMatchObject({ status: 409 });
    expect(mocks.dismissals).toHaveLength(500);
  });
});
