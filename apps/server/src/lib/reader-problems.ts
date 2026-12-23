import { LOW_HELPFULNESS_RATE } from '@nibleaf/clickhouse';
import { readerSearchTerms } from '@nibleaf/search';
import {
  READER_PROBLEM_MAX_SIGNALS,
  type ReaderProblem,
  type ReaderProblemEvidence,
  type ReaderProblemKind,
  type ReaderProblemPage,
} from '@nibleaf/validators';

/** Turns the three kinds of reader evidence into one ranked list of problems.
 * Pure: it takes plain rows and reads nothing. Matching is strict on purpose: a
 * missed merge shows two rows, a wrong one hides a problem. */

/** Starting values, not measured on real content yet. */
const MIN_SHARED_TERMS = 2;
const MIN_TERM_OVERLAP = 0.6;
const MIN_TITLE_COVERAGE = 0.6;
const MAX_PROBLEMS = 10;
const MAX_PAGES = 3;

export interface PageRef {
  id: string;
  title: string;
  language: string;
}

interface Signal {
  kind: ReaderProblemKind;
  key: string;
  text: string;
  language: string | null;
  recurring: boolean;
  /** Failed searches, distinct conversations or distinct voters: what ranks it. */
  count: number;
  /** Breaks ties in `count`: the votes behind a page's voters. */
  votes: number;
  evidence: ReaderProblemEvidence[];
  pages: ReaderProblemPage[];
  pagePath: string | null;
  conversationId: string | null;
  /** The one page this signal is about, when that is certain. */
  aboutPageId: string | null;
  terms: ReadonlySet<string>;
}

interface Problem {
  leading: Signal;
  signals: Signal[];
}

// Words that carry no topic. They go through the same normalization as the text
// they are removed from, so Arabic forms are compared light-stemmed.
const STOP_WORDS = readerSearchTerms(
  `a about am an and any are as at be been but by can could d did do does doesn don for from had has have how i if in into is isn it its ll m me my
  of on or our please re s should so some t that the their there these they this those to us ve was we were what when where which who why will with
  would you your
  في من على الى إلى عن ما ماذا كيف هل هو هي هذا هذه ذلك تلك التي الذي أن إن أنا لا لم لن مع أو ثم أي أين متى لماذا كم يمكن يمكنني أستطيع أريد عند
  قد كان كانت يكون لي لنا نحن بين كل`,
);
const topicTerms = (text: string): Set<string> => new Set([...readerSearchTerms(text)].filter((term) => !STOP_WORDS.has(term)));

const sharedTerms = (left: ReadonlySet<string>, right: ReadonlySet<string>): number => {
  let shared = 0;
  for (const term of left) if (right.has(term)) shared += 1;
  return shared;
};

const evidenceOf = (counts: [ReaderProblemEvidence['type'], number][]): ReaderProblemEvidence[] =>
  counts.filter(([, count]) => count > 0).map(([type, count]) => ({ type, count }));

/** An analytics path and a stored page path in one comparable form: no outer
 * slashes, percent-encoding decoded (as the dashboard's `findPageIdForPath`). */
export const normalizePagePath = (path: string): string => {
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    // A stray "%" is part of the path.
  }
  return decoded.replace(/^\/+|\/+$/gu, '');
};

/** Every term here already failed at least twice across two or more visits, so all are repeated problems. */
export const searchSignals = (rows: { termId: string; term: string; zeroResults: number; noClicks: number }[]): Signal[] =>
  rows.map((row) => ({
    kind: 'search',
    key: row.termId,
    text: row.term,
    language: null,
    recurring: true,
    count: row.zeroResults + row.noClicks,
    votes: 0,
    evidence: evidenceOf([
      ['zero_results', row.zeroResults],
      ['no_clicks', row.noClicks],
    ]),
    pages: [],
    pagePath: null,
    conversationId: null,
    aboutPageId: null,
    terms: topicTerms(row.term),
  }));

export const questionSignals = (
  rows: {
    key: string;
    question: string;
    language: string;
    unanswered: number;
    notHelpful: number;
    conversations: number;
    conversationId: string;
    /** First page cited by each answer rated down; '' for an answer without a citation. */
    citedPageIds: string[];
  }[],
  pages: ReadonlyMap<string, PageRef>,
): Signal[] =>
  rows.map((row) => ({
    kind: 'question',
    key: row.key,
    text: row.question,
    language: row.language || null,
    recurring: row.conversations >= 2,
    count: row.conversations,
    votes: 0,
    evidence: evidenceOf([
      ['unanswered', row.unanswered],
      ['answer_not_helpful', row.notHelpful],
    ]),
    pages: row.citedPageIds.flatMap((id) => {
      const page = pages.get(id);
      return page ? [{ ...page, match: 'cited' as const }] : [];
    }),
    pagePath: null,
    conversationId: row.conversationId,
    aboutPageId: row.citedPageIds.length === 1 ? row.citedPageIds[0] || null : null,
    terms: topicTerms(row.question),
  }));

/** `pagesByPath` maps a normalized path to its page, or to null when several
 * pages share it (languages, versions): feedback doesn't say which one it was
 * about, so none is offered. A path no page has belongs to a deleted page. */
export const feedbackSignals = (
  rows: { key: string; path: string; helpful: number; notHelpful: number; voters: number }[],
  pagesByPath: ReadonlyMap<string, PageRef | null>,
): Signal[] =>
  rows.flatMap((row): Signal[] => {
    const page = pagesByPath.get(row.path);
    if (page === undefined) return [];
    return [
      {
        kind: 'page',
        key: row.key,
        text: page?.title ?? row.path,
        language: page?.language ?? null,
        recurring: row.helpful / (row.helpful + row.notHelpful) < LOW_HELPFULNESS_RATE && (row.voters >= 2 || row.notHelpful >= 5),
        count: row.voters,
        votes: row.notHelpful,
        evidence: evidenceOf([['page_not_helpful', row.notHelpful]]),
        pages: page ? [{ ...page, match: 'rated' }] : [],
        pagePath: row.path,
        conversationId: null,
        aboutPageId: page?.id ?? null,
        terms: new Set<string>(),
      },
    ];
  });

const sameTopic = (left: Signal, right: Signal): boolean => {
  if (left.kind === 'page' || right.kind === 'page')
    // A page joins only by identity: its title says what it covers, not what went wrong.
    return (
      left.kind !== right.kind && [left.kind, right.kind].includes('question') && left.aboutPageId !== null && left.aboutPageId === right.aboutPageId
    );
  if (left.kind === 'question' && right.kind === 'question' && (left.language === null || left.language !== right.language)) return false;
  const shared = sharedTerms(left.terms, right.terms);
  if (shared < MIN_SHARED_TERMS) return false;
  const union = left.terms.size + right.terms.size - shared;
  return shared === Math.min(left.terms.size, right.terms.size) || shared / union >= MIN_TERM_OVERLAP;
};

const compareKeys = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
const signalId = (signal: Signal) => `${signal.kind}:${signal.key}`;
const sum = (signals: Signal[], field: 'count' | 'votes') => signals.reduce((total, signal) => total + signal[field], 0);

/** Groups signals about the same task and returns the problems worth showing,
 * repeated ones first. A signal is compared only with each problem's leading
 * signal, so loosely related items can't chain together. */
export const mergeReaderProblems = (signals: Signal[]): Problem[] => {
  const ordered = [...signals].sort(
    (a, b) => Number(b.recurring) - Number(a.recurring) || b.count - a.count || b.votes - a.votes || compareKeys(signalId(a), signalId(b)),
  );
  const problems: Problem[] = [];
  for (const signal of ordered) {
    // A full problem takes no more, so dismissing it always covers everything in it.
    const match = problems.find((problem) => problem.signals.length < READER_PROBLEM_MAX_SIGNALS && sameTopic(problem.leading, signal));
    if (match) match.signals.push(signal);
    else problems.push({ leading: signal, signals: [signal] });
  }
  const kinds = (problem: Problem) => new Set(problem.signals.map((signal) => signal.kind)).size;
  return problems
    .sort(
      (a, b) =>
        // The leading signal is recurring if any in the problem is.
        Number(b.leading.recurring) - Number(a.leading.recurring) ||
        kinds(b) - kinds(a) ||
        sum(b.signals, 'count') - sum(a.signals, 'count') ||
        sum(b.signals, 'votes') - sum(a.signals, 'votes') ||
        compareKeys(signalId(a.leading), signalId(b.leading)),
    )
    .slice(0, MAX_PROBLEMS);
};

/** No page is known and the wording says enough to look for one by title. */
const wantsSimilarPage = ({ leading, signals }: Problem) =>
  leading.kind !== 'page' &&
  leading.terms.size >= MIN_SHARED_TERMS &&
  signals.every((signal) => signal.pages.length === 0 && signal.pagePath === null);
export const needPageTitles = (problems: Problem[]): boolean => problems.some(wantsSimilarPage);

const similarPages = (leading: Signal, titles: { page: PageRef; terms: Set<string> }[]): ReaderProblemPage[] =>
  titles
    .flatMap(({ page, terms }) => {
      if (leading.kind === 'question' && page.language !== leading.language) return [];
      const shared = sharedTerms(terms, leading.terms);
      const coverage = shared / terms.size;
      return shared >= MIN_SHARED_TERMS && coverage >= MIN_TITLE_COVERAGE ? [{ page, shared, coverage }] : [];
    })
    .sort((a, b) => b.shared - a.shared || b.coverage - a.coverage || compareKeys(a.page.id, b.page.id))
    .slice(0, MAX_PAGES)
    .map(({ page }) => ({ ...page, match: 'similar_title' }));

const problemEvidence = (signals: Signal[]): ReaderProblemEvidence[] => {
  const totals = new Map<ReaderProblemEvidence['type'], number>();
  for (const { type, count } of signals.flatMap((signal) => signal.evidence)) totals.set(type, (totals.get(type) ?? 0) + count);
  return evidenceOf([...totals]);
};

/** The response rows. `titles` are the default version's pages (see `needPageTitles`). */
export const presentReaderProblems = (problems: Problem[], titles: PageRef[]): ReaderProblem[] => {
  const titleTerms = titles.map((page) => ({ page, terms: topicTerms(page.title) }));
  return problems.map((problem) => {
    const { leading, signals } = problem;
    // What readers rated says more than what an answer cited.
    const known = [...signals.flatMap((signal) => signal.pages)].sort((a, b) => Number(b.match === 'rated') - Number(a.match === 'rated'));
    const pages = known.filter((page, index) => known.findIndex((other) => other.id === page.id) === index).slice(0, MAX_PAGES);
    return {
      id: signalId(leading),
      recurring: leading.recurring,
      subject: { kind: leading.kind, text: leading.text, language: leading.language },
      evidence: problemEvidence(signals),
      pages: wantsSimilarPage(problem) ? similarPages(leading, titleTerms) : pages,
      pagePath: signals.find((signal) => signal.pagePath !== null)?.pagePath ?? null,
      conversationId: signals.find((signal) => signal.conversationId !== null)?.conversationId ?? null,
      signals: signals.map(({ kind, key }) => ({ kind, key })),
    };
  });
};
