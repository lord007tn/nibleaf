import { READER_PROBLEM_MAX_SIGNALS } from '@nibleaf/validators';
import { describe, expect, it } from 'vitest';
import {
  feedbackSignals,
  mergeReaderProblems,
  needPageTitles,
  normalizePagePath,
  type PageRef,
  presentReaderProblems,
  questionSignals,
  searchSignals,
} from './reader-problems';

const search = (term: string, zeroResults = 2, termId = term) => ({ termId, term, zeroResults, noClicks: 0 });
const question = (text: string, extra: Partial<Parameters<typeof questionSignals>[0][number]> = {}) => ({
  key: text,
  question: text,
  language: 'en',
  unanswered: 2,
  notHelpful: 0,
  conversations: 2,
  conversationId: `conversation of ${text}`,
  citedPageIds: [],
  ...extra,
});
const vote = (path: string, extra: Partial<Parameters<typeof feedbackSignals>[0][number]> = {}) => ({
  key: path,
  path,
  helpful: 0,
  notHelpful: 2,
  voters: 2,
  ...extra,
});
const page = (id: string, title = id, language = 'en'): PageRef => ({ id, title, language });
const pages = (...refs: PageRef[]) => new Map(refs.map((ref) => [ref.id, ref]));

interface Input {
  searches?: ReturnType<typeof search>[];
  questions?: ReturnType<typeof question>[];
  votes?: ReturnType<typeof vote>[];
  known?: PageRef[];
  byPath?: [string, PageRef | null][];
  titles?: PageRef[];
}
const run = ({ searches = [], questions = [], votes = [], known = [], byPath = [], titles = [] }: Input) =>
  presentReaderProblems(
    mergeReaderProblems([...searchSignals(searches), ...questionSignals(questions, pages(...known)), ...feedbackSignals(votes, new Map(byPath))]),
    titles,
  );
const groups = (input: Input) => run(input).map((problem) => problem.signals.map(({ key }) => key));

describe('merging', () => {
  it('joins a failed search and an unanswered question about the same task, with both counts', () => {
    expect(run({ searches: [search('reset password', 4)], questions: [question('How do I reset my password?')] })).toEqual([
      expect.objectContaining({
        id: 'search:reset password',
        recurring: true,
        subject: { kind: 'search', text: 'reset password', language: null },
        evidence: [
          { type: 'zero_results', count: 4 },
          { type: 'unanswered', count: 2 },
        ],
        conversationId: 'conversation of How do I reset my password?',
      }),
    ]);
  });
  it('joins Arabic wordings across inflections and ignores Arabic filler words', () => {
    expect(groups({ searches: [search('إلغاء الاشتراك')], questions: [question('كيف يمكنني إلغاء اشتراك؟', { language: 'ar' })] })).toHaveLength(1);
    expect(groups({ searches: [search('كيف يمكن')], questions: [question('كيف يمكن حذف الموقع؟', { language: 'ar' })] })).toHaveLength(2);
  });
  it('never joins a one-word search by its word, nor filler words alone', () => {
    expect(groups({ searches: [search('export')], questions: [question('How do I export a PDF?')] })).toHaveLength(2);
    expect(groups({ searches: [search('how to')], questions: [question('How to invite a teammate?')] })).toHaveLength(2);
  });
  it('keeps partly similar wordings apart', () => {
    expect(groups({ searches: [search('import pages from github'), search('import pages from notion export')] })).toHaveLength(2);
  });
  it('joins questions only within one known language', () => {
    const ask = (key: string, language: string) => question('api token limits', { key, language });
    expect(groups({ questions: [ask('a', 'en'), ask('b', 'en')] })).toHaveLength(1);
    expect(groups({ questions: [ask('a', 'en'), ask('b', 'de')] })).toHaveLength(2);
    expect(groups({ questions: [ask('a', ''), ask('b', '')] })).toHaveLength(2);
  });
  it('compares with the leading signal only, so related items do not chain', () => {
    expect(groups({ searches: [search('custom domain', 9), search('custom domain dns records', 5), search('dns records', 2)] })).toEqual([
      ['custom domain', 'custom domain dns records'],
      ['dns records'],
    ]);
  });
  it('joins a question to the rated page only when its badly rated answers all cite that page first', () => {
    const install = page('install');
    const base = { known: [install, page('other')], votes: [vote('guides/install')], byPath: [['guides/install', install]] as [string, PageRef][] };
    const cites = (...citedPageIds: string[]) =>
      groups({ ...base, questions: [question('why does setup fail', { unanswered: 0, notHelpful: 2, citedPageIds })] });
    expect(cites('install')).toHaveLength(1);
    expect(cites('install', 'other')).toHaveLength(2);
    // One of the answers cited nothing.
    expect(cites('', 'install')).toHaveLength(2);
    expect(cites('')).toHaveLength(2);
    expect(cites()).toHaveLength(2);
  });
  it('does not join a search to a rated page because of the page title', () => {
    const reset = page('reset', 'Reset password');
    expect(groups({ searches: [search('reset password')], votes: [vote('reset')], byPath: [['reset', reset]] })).toHaveLength(2);
  });
  it('never puts more signals in a problem than one dismissal can name', () => {
    const many = Array.from({ length: READER_PROBLEM_MAX_SIGNALS + 3 }, (_, index) =>
      search('reset password', 2, `term-${String(index).padStart(2, '0')}`),
    );
    expect(groups({ searches: many }).map((keys) => keys.length)).toEqual([READER_PROBLEM_MAX_SIGNALS, 3]);
  });
});

describe('repeated problems and one-offs', () => {
  const rated = (extra: Partial<ReturnType<typeof vote>>) => run({ votes: [vote('p', extra)], byPath: [['p', page('p')]] })[0]?.recurring;
  it('needs two voters, or five votes from readers who cannot be told apart', () => {
    expect(rated({ voters: 2, notHelpful: 2 })).toBe(true);
    expect(rated({ voters: 1, notHelpful: 4 })).toBe(false);
    expect(rated({ voters: 1, notHelpful: 5 })).toBe(true);
  });
  it('does not call a page most readers find helpful a repeated problem', () => {
    expect(rated({ voters: 4, notHelpful: 4, helpful: 6 })).toBe(false);
    expect(rated({ voters: 4, notHelpful: 4, helpful: 5 })).toBe(true);
  });
  it('needs two conversations for a question, however often one reader asked', () => {
    expect(run({ questions: [question('a b', { conversations: 1 })] })[0]?.recurring).toBe(false);
    expect(run({ questions: [question('a b', { conversations: 2 })] })[0]?.recurring).toBe(true);
  });
  it('keeps two one-offs one-off when they merge', () => {
    const install = page('install');
    const [problem, ...rest] = run({
      known: [install],
      questions: [question('why does setup fail', { unanswered: 0, notHelpful: 1, conversations: 1, citedPageIds: ['install'] })],
      votes: [vote('install', { voters: 1, notHelpful: 1 })],
      byPath: [['install', install]],
    });
    expect(rest).toEqual([]);
    expect(problem).toMatchObject({ recurring: false, pages: [{ id: 'install', match: 'rated' }], pagePath: 'install' });
  });
});

describe('order', () => {
  it('puts repeated problems first, then more kinds of evidence, then counts', () => {
    const problems = run({
      searches: [search('dark mode', 50), search('reset password', 3)],
      questions: [question('reset password'), question('one off question', { conversations: 1 })],
    });
    expect(problems.map(({ id }) => id)).toEqual(['search:reset password', 'search:dark mode', 'question:one off question']);
  });
  it('counts distinct voters before votes', () => {
    const ids = run({
      votes: [vote('pressed-often', { voters: 1, notHelpful: 40 }), vote('two-readers', { voters: 2, notHelpful: 2 })],
      byPath: [
        ['pressed-often', page('pressed-often')],
        ['two-readers', page('two-readers')],
      ],
    }).map(({ id }) => id);
    expect(ids).toEqual(['page:two-readers', 'page:pressed-often']);
  });
  it('does not depend on the order rows arrive in, and stops at ten', () => {
    const searches = Array.from({ length: 14 }, (_, index) => search(`topic${index} word${index}`));
    const forward = run({ searches });
    expect(forward).toHaveLength(10);
    expect(run({ searches: [...searches].reverse() })).toEqual(forward);
  });
});

describe('pages', () => {
  it('offers no page when several share the rated path, and drops deleted ones', () => {
    const problems = run({ votes: [vote('shared'), vote('deleted')], byPath: [['shared', null]] });
    expect(problems).toEqual([expect.objectContaining({ subject: { kind: 'page', text: 'shared', language: null }, pages: [], pagePath: 'shared' })]);
  });
  it('lists cited pages that still exist', () => {
    const [problem] = run({
      known: [page('install', 'Install')],
      questions: [question('why does setup fail', { notHelpful: 2, citedPageIds: ['gone', 'install'] })],
    });
    expect(problem?.pages).toEqual([{ id: 'install', title: 'Install', language: 'en', match: 'cited' }]);
  });
  it('finds a page by title when nothing else points at one', () => {
    const titles = [page('reset', 'Reset your password'), page('policy', 'Password policy for large teams'), page('ar', 'Reset password', 'ar')];
    expect(run({ searches: [search('reset password')], titles })[0]?.pages.map(({ id, match }) => [id, match])).toEqual([
      ['ar', 'similar_title'],
      ['reset', 'similar_title'],
    ]);
    // A question has a language, so only pages in it are close.
    expect(run({ questions: [question('How to reset a password?')], titles })[0]?.pages.map(({ id }) => id)).toEqual(['reset']);
  });
  it('asks for titles only when a problem needs them', () => {
    expect(needPageTitles(mergeReaderProblems(searchSignals([search('reset password')])))).toBe(true);
    expect(needPageTitles(mergeReaderProblems(searchSignals([search('export')])))).toBe(false);
    expect(needPageTitles(mergeReaderProblems(feedbackSignals([vote('shared')], new Map([['shared', null]]))))).toBe(false);
  });
});

it('compares paths without outer slashes or percent-encoding', () => {
  expect(normalizePagePath('/guides/%D8%AF%D9%84%D9%8A%D9%84/')).toBe('guides/دليل');
  expect(normalizePagePath('100%')).toBe('100%');
});
