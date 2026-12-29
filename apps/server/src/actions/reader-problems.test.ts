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
  cache: new Map<string, unknown>(),
  dismissals: [] as Dismissal[],
}));
vi.mock('./projects', () => ({ assertProjectInOrg: mocks.project }));
vi.mock('@/lib/ai-search/conversation-archive', () => ({ aiConversationCaptureReady: () => mocks.ready }));
vi.mock('@/lib/relational-analytics', () => ({ relationalPageFeedbackVotes: mocks.relationalVotes }));
vi.mock('@nibleaf/logger', () => ({ createLogger: () => ({ warn: mocks.warn }) }));
vi.mock('@nibleaf/clickhouse', async (original) => ({
  ...(await original<object>()),
  keys: () => ({ ANALYTICS_MODE: mocks.mode }),
  withInsightsCache: async (scope: { projectId: string }, key: string, load: (scope: unknown) => unknown) => {
    const entry = `${scope.projectId} ${key}`;
    if (!mocks.cache.has(entry)) mocks.cache.set(entry, await load(scope));
    return mocks.cache.get(entry);
  },
  withAiConversationCache: async (scope: { projectId: string }, key: string, load: () => unknown) => {
    const entry = `${scope.projectId} ${key}`;
    if (!mocks.cache.has(entry)) mocks.cache.set(entry, await load());
    return mocks.cache.get(entry);
  },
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
  mocks.cache.clear();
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
      visitors: 2,
      conversationId: 'conversation',
      citedPageIds: [],
    },
  ]);
  const votes = [{ path: PATH, helpful: 0, notHelpful: 2, voters: 2 }];
  mocks.votes.mockResolvedValue({ meta, pages: votes });
  mocks.relationalVotes.mockResolvedValue(votes);
  mocks.groupPages.mockResolvedValue([{ path: PATH, _count: { _all: 1 }, _min: { id: 'install' } }]);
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
    expect(mocks.terms).toHaveBeenCalledWith(expect.objectContaining({ ...partition, visibility: 'visible' }), 551);
    expect(mocks.questions).toHaveBeenCalledWith(partition, 551);
    expect(mocks.votes).toHaveBeenCalledWith(expect.objectContaining(partition), [PATH], 551);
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
    const [siteId, { since, until }, limit] = mocks.relationalVotes.mock.calls[0] ?? [];
    expect([siteId, limit]).toEqual(['site', 551]);
    expect(until.getTime() - since.getTime()).toBe(30 * 86_400_000);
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

describe('votes', () => {
  const rated = async () => (await list()).problems.find(({ subject }) => subject.kind === 'page');
  const row = (path: string, voters: number) => ({ path, helpful: 0, notHelpful: voters, voters });
  it.each([
    ['the default language and version', [{ id: 'main', title: 'Install Nibleaf', path: PATH, language: { code: 'en' } }], 'Install Nibleaf', 'en'],
    ['any of its pages when those have none there', [], 'تثبيت', 'ar'],
  ])('offers no page when several share the path, and takes the title from %s', async (_label, defaults, text, language) => {
    mocks.groupPages.mockResolvedValue([{ path: PATH, _count: { _all: 2 }, _min: { id: 'install' } }]);
    mocks.findPages.mockImplementation(async ({ where }: { where: { language?: unknown; branch?: unknown } }) =>
      where.language ? defaults : [{ ...PAGE, title: 'تثبيت', language: { code: 'ar' } }],
    );
    expect(await rated()).toMatchObject({ subject: { text, language }, pages: [], pagePath: PATH });
    expect(mocks.findPages).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { projectId: 'site', kind: 'PAGE', path: { in: [PATH] }, branch: { isDefault: true }, language: { isDefault: true } },
        distinct: ['path'],
        orderBy: { id: 'asc' },
      }),
    );
  });
  it('is not emptied by votes for pages that do not exist', async () => {
    const stored = [...Array.from({ length: 600 }, (_, index) => row(`made-up-${index}`, 5)), row(PATH, 2)];
    // As the query does: known paths first, then the limit.
    mocks.votes.mockImplementation(async (_scope: unknown, paths: string[], limit: number) => ({
      meta,
      pages: stored.filter(({ path }) => paths.includes(path)).slice(0, limit),
    }));
    expect((await rated())?.pagePath).toBe(PATH);
    expect((await list()).sources.feedback).toBe('available');
  });
  it('says the list is incomplete when the website has more pages than it checks', async () => {
    mocks.groupPages.mockResolvedValue(Array.from({ length: 10_001 }, (_, index) => ({ path: `p${index}`, _count: { _all: 1 }, _min: { id: 'x' } })));
    mocks.votes.mockResolvedValue({ meta, pages: [] });
    const result = await list();
    expect(result.sources.feedback).toBe('partial');
    expect(mocks.votes.mock.calls[0]?.[1]).toHaveLength(10_000);
  });
  it('are read once for repeated visits, and a dismissal still shows at once', async () => {
    const signals = (await rated())?.signals ?? [];
    await list();
    expect(mocks.votes).toHaveBeenCalledOnce();
    await dismissReaderProblem('org', 'site', signals);
    expect(await rated()).toBeUndefined();
    expect(mocks.votes).toHaveBeenCalledOnce();
  });
});

describe('questions', () => {
  const asked = async () => (await list()).problems.find(({ subject }) => subject.kind === 'question');
  it.each([
    [2, 2, true],
    [5, 1, false],
    // Saved before visitors were known.
    [5, 0, false],
  ])('from %s conversations and %s visitors are repeated: %s', async (conversations, visitors, recurring) => {
    const [row] = await mocks.questions();
    mocks.questions.mockResolvedValue([{ ...row, conversations, visitors }]);
    expect((await asked())?.recurring).toBe(recurring);
  });
  it('are read once for repeated visits, and a dismissal still shows at once', async () => {
    const signals = (await asked())?.signals ?? [];
    await list();
    expect(mocks.questions).toHaveBeenCalledOnce();
    await dismissReaderProblem('org', 'site', signals);
    expect(await asked()).toBeUndefined();
    expect(mocks.questions).toHaveBeenCalledOnce();
  });
});

describe('more than is considered', () => {
  const many = (length: number) => Array.from({ length }, (_, index) => index);
  const key = (index: number, size: number) => index.toString(16).padStart(size, '0');
  it.each([
    [50, 'available'],
    [51, 'partial'],
  ])('reports %s signals per source as %s', async (length, status) => {
    mocks.terms.mockResolvedValue({
      meta,
      terms: many(length).map((index) => ({ termId: key(index, 24), term: `term${index}`, visits: 2, zeroResults: 2, noClicks: 0 })),
    });
    const [asked] = await mocks.questions();
    mocks.questions.mockResolvedValue(many(length).map((index) => ({ ...asked, key: key(index, 64), question: `question${index}` })));
    mocks.votes.mockResolvedValue({ meta, pages: many(length).map((index) => ({ path: `p${index}`, helpful: 0, notHelpful: 2, voters: 2 })) });
    expect((await list()).sources).toEqual({ search: status, questions: status, feedback: status });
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
  it('never lets dismissed problems hide the rest', async () => {
    const terms = Array.from({ length: 60 }, (_, index) => ({
      termId: index.toString(16).padStart(24, '0'),
      term: `term${index}`,
      visits: 2,
      zeroResults: 100 - index,
      noClicks: 0,
    }));
    mocks.terms.mockResolvedValue({ meta, terms });
    for (const { termId } of terms.slice(0, 59)) await dismissReaderProblem('org', 'site', [{ kind: 'search', key: termId }]);
    expect((await list()).problems.filter(({ subject }) => subject.kind === 'search').map(({ subject }) => subject.text)).toEqual(['term59']);
  });
  it('gives the same question a different key on each website, and dismisses either', async () => {
    const questionSignals = async (projectId: string) => {
      mocks.project.mockResolvedValue(project({ id: projectId }));
      return (await listReaderProblems('org', projectId)).problems.find(({ subject }) => subject.kind === 'question')?.signals ?? [];
    };
    const here = await questionSignals('site');
    const there = await questionSignals('other-site');
    expect(here).toHaveLength(1);
    expect(here[0]?.key).not.toBe(there[0]?.key);
    // The stored key is the same everywhere, so it must not leave the server.
    expect([here[0]?.key, there[0]?.key]).not.toContain('b'.repeat(64));
    await dismissReaderProblem('org', 'other-site', there);
    expect(await questionSignals('other-site')).toEqual([]);
    expect(await questionSignals('site')).toEqual(here);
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
