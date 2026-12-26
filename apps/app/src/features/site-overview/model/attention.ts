/**
 * "Needs attention" on the Site Overview, as pure logic: the next step each
 * reader problem leads to, what its menu still offers, which rows show before
 * "Show more", and whether an empty list may say that nothing needs attention.
 * Rendered by `components/needs-attention.tsx`; tested in `attention.test.ts`.
 */
import type { ReaderProblem, ReaderProblemPage, ReaderProblemsResult } from '@nibleaf/validators';

/** Rows shown before "Show more". */
export const FIRST_ROWS = 3;
/** The page-create API's own limit on a title. */
export const PAGE_TITLE_LIMIT = 200;

type AttentionStep =
  /** Readers searched for a word no page has: copy it and open the page that should have it. */
  | { type: 'addTerm'; page: ReaderProblemPage }
  | { type: 'improve'; page: ReaderProblemPage }
  | { type: 'write' }
  | { type: 'analytics'; path: string }
  | { type: 'conversation'; id: string };

export interface AttentionActions {
  /** What pressing the row does; null when the person can do nothing about it. */
  step: AttentionStep | null;
  /** What the row's menu adds. Nothing here repeats the row's own step. */
  menu: {
    pages: ReaderProblemPage[];
    write: boolean;
    choose: boolean;
    conversationId: string | null;
    path: string | null;
    dismiss: boolean;
  };
}

/** The search that found nothing, to paste into a page; null for any other problem. */
export const missingTerm = ({ subject, evidence }: ReaderProblem): string | null =>
  subject.kind === 'search' && evidence.some(({ type }) => type === 'zero_results') ? subject.text : null;

export function attentionActions(problem: ReaderProblem, viewOnly: boolean): AttentionActions {
  const { subject, pages, pagePath, conversationId } = problem;
  const [page, ...otherPages] = pages;
  const analytics: AttentionStep | null = pagePath === null ? null : { type: 'analytics', path: pagePath };
  const conversation: AttentionStep | null = conversationId === null ? null : { type: 'conversation', id: conversationId };
  const editing: AttentionStep = page
    ? { type: missingTerm(problem) === null ? 'improve' : 'addTerm', page }
    : // Votes on a path several pages share don't say which one to open.
      (analytics ?? { type: 'write' });
  const step = viewOnly ? (analytics ?? conversation) : editing;
  return {
    step,
    menu: {
      pages: viewOnly ? [] : otherPages,
      write: !viewOnly && subject.kind !== 'page' && step?.type !== 'write',
      // A rated page is already the right one.
      choose: !viewOnly && (subject.kind !== 'page' || !page),
      conversationId: step?.type === 'conversation' ? null : conversationId,
      path: step?.type === 'analytics' ? null : pagePath,
      dismiss: !viewOnly,
    },
  };
}

/** Repeated problems come first; one-off reports wait behind them, or lead when there is nothing else. */
export function attentionRows(problems: readonly ReaderProblem[], expanded: boolean) {
  const repeated = problems.filter((problem) => problem.recurring);
  const once = problems.filter((problem) => !problem.recurring);
  const shown = expanded
    ? { repeated, once }
    : { repeated: repeated.slice(0, FIRST_ROWS), once: repeated.length > 0 ? [] : once.slice(0, FIRST_ROWS) };
  return { ...shown, more: shown.repeated.length + shown.once.length < problems.length };
}

/**
 * What an empty list means:
 * - `failed`: something couldn't be read, so trying again may find problems;
 * - `incomplete`: there is more than was checked, so nothing is claimed;
 * - `clear`: everything this site keeps was read.
 */
export function attentionCoverage(sources: ReaderProblemsResult['sources'] | undefined): 'failed' | 'incomplete' | 'clear' {
  const states: string[] = Object.values(sources ?? { feedback: 'unavailable' });
  if (states.includes('unavailable')) return 'failed';
  return states.includes('partial') ? 'incomplete' : 'clear';
}

/** Whether no kind of reader activity could be read at all, as opposed to only some. */
export function nothingRead(sources: ReaderProblemsResult['sources'] | undefined): boolean {
  if (!sources) return true;
  const { search, questions, feedback } = sources;
  // Questions saved before saving was turned off are still read.
  return feedback === 'unavailable' && !['available', 'partial'].includes(search) && !['available', 'partial', 'off'].includes(questions);
}

const lettersOf = (text: string) => text.toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, '');

/** Whether a title is the reader's question again, whatever its case, spacing and punctuation. Published titles are public. */
export function repeatsQuestion(title: string, question: string): boolean {
  const typed = lettersOf(title);
  // A long question pasted into the field is cut at the title limit.
  return typed !== '' && (typed === lettersOf(question) || typed === lettersOf(question.trim().slice(0, PAGE_TITLE_LIMIT)));
}
