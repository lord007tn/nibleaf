import type { ReaderProblem } from '@nibleaf/validators';
import { describe, expect, it } from 'vitest';
import { attentionActions, attentionCoverage, attentionRows, missingTerm, nothingRead, repeatsQuestion } from './attention';

const page = (id: string, match: ReaderProblem['pages'][number]['match'] = 'similar_title') => ({ id, title: `Page ${id}`, language: 'en', match });
const problem = (overrides: Partial<ReaderProblem> = {}): ReaderProblem => ({
  id: 'search:a',
  recurring: true,
  subject: { kind: 'search', text: 'export pdf', language: null },
  evidence: [{ type: 'zero_results', count: 4 }],
  pages: [],
  pagePath: null,
  conversationId: null,
  signals: [{ kind: 'search', key: 'a'.repeat(24) }],
  ...overrides,
});
const question = (overrides: Partial<ReaderProblem> = {}) =>
  problem({
    subject: { kind: 'question', text: 'How do I export?', language: 'en' },
    evidence: [{ type: 'unanswered', count: 2 }],
    conversationId: 'chat-1',
    ...overrides,
  });
const rated = (overrides: Partial<ReaderProblem> = {}) =>
  problem({
    subject: { kind: 'page', text: 'Exports', language: 'en' },
    evidence: [{ type: 'page_not_helpful', count: 6 }],
    pages: [page('p', 'rated')],
    pagePath: 'exports',
    ...overrides,
  });

describe('attentionActions', () => {
  it('adds the missing term to the similar page when a search found nothing', () => {
    const { step, menu } = attentionActions(problem({ pages: [page('a'), page('b')] }), false);
    expect(step).toEqual({ type: 'addTerm', page: page('a') });
    expect(menu).toEqual({ pages: [page('b')], write: true, choose: true, conversationId: null, path: null, dismiss: true });
  });

  it('improves the page when the search found results nobody opened', () => {
    const { step } = attentionActions(problem({ evidence: [{ type: 'no_clicks', count: 3 }], pages: [page('a')] }), false);
    expect(step).toEqual({ type: 'improve', page: page('a') });
  });

  it('improves the page a badly rated answer cited', () => {
    const { step, menu } = attentionActions(question({ pages: [page('a', 'cited')] }), false);
    expect(step).toEqual({ type: 'improve', page: page('a', 'cited') });
    expect(menu.conversationId).toBe('chat-1');
  });

  it('improves a rated page, without offering to write or choose another', () => {
    const { step, menu } = attentionActions(rated(), false);
    expect(step).toEqual({ type: 'improve', page: page('p', 'rated') });
    expect(menu).toEqual({ pages: [], write: false, choose: false, conversationId: null, path: 'exports', dismiss: true });
  });

  it('opens page analytics for a rated path several pages share, and offers to choose the page', () => {
    const { step, menu } = attentionActions(rated({ pages: [] }), false);
    expect(step).toEqual({ type: 'analytics', path: 'exports' });
    expect(menu).toMatchObject({ path: null, choose: true, write: false });
  });

  it('writes a page when none is known, without repeating it in the menu', () => {
    const { step, menu } = attentionActions(question(), false);
    expect(step).toEqual({ type: 'write' });
    expect(menu).toMatchObject({ write: false, choose: true, conversationId: 'chat-1', dismiss: true });
  });

  it('gives Viewers only the two views, never editing or dismissing', () => {
    const none = { pages: [], write: false, choose: false, conversationId: null, path: null, dismiss: false };
    expect(attentionActions(rated(), true)).toEqual({ step: { type: 'analytics', path: 'exports' }, menu: none });
    expect(attentionActions(question({ pages: [page('a'), page('b')] }), true)).toEqual({ step: { type: 'conversation', id: 'chat-1' }, menu: none });
    expect(attentionActions(rated({ conversationId: 'chat-1' }), true)).toEqual({
      step: { type: 'analytics', path: 'exports' },
      menu: { ...none, conversationId: 'chat-1' },
    });
    expect(attentionActions(problem({ pages: [page('a')] }), true)).toEqual({ step: null, menu: none });
  });
});

describe('missingTerm', () => {
  it('is the search that found nothing, never a question or a search that found something', () => {
    expect(missingTerm(problem())).toBe('export pdf');
    expect(missingTerm(problem({ evidence: [{ type: 'no_clicks', count: 3 }] }))).toBeNull();
    expect(missingTerm(question({ evidence: [{ type: 'zero_results', count: 2 }] }))).toBeNull();
  });
});

describe('attentionRows', () => {
  const many = (count: number, recurring: boolean) =>
    Array.from({ length: count }, (_, index) => problem({ id: `${recurring}-${index}`, recurring }));

  it('shows three repeated problems and keeps the rest and the one-offs for later', () => {
    const problems = [...many(4, true), ...many(2, false)];
    const first = attentionRows(problems, false);
    expect([first.repeated.length, first.once.length, first.more]).toEqual([3, 0, true]);
    const all = attentionRows(problems, true);
    expect([all.repeated.length, all.once.length, all.more]).toEqual([4, 2, false]);
  });

  it('offers more when only one-offs are left out', () => {
    expect(attentionRows([...many(1, true), ...many(1, false)], false)).toMatchObject({ once: [], more: true });
  });

  it('leads with one-offs when nothing repeats', () => {
    const rows = attentionRows(many(5, false), false);
    expect([rows.repeated.length, rows.once.length, rows.more]).toEqual([0, 3, true]);
    expect(attentionRows(many(3, false), false).more).toBe(false);
  });
});

describe('nothingRead', () => {
  const all = { search: 'unavailable', questions: 'unavailable', feedback: 'unavailable' } as const;
  it.each([
    [true, undefined],
    [true, all],
    // Kinds this site doesn't keep were not read either.
    [true, { ...all, search: 'private', questions: 'not_configured' } as const],
    [false, { ...all, search: 'available' } as const],
    [false, { ...all, feedback: 'partial' } as const],
    // Questions saved earlier are read while saving is off.
    [false, { ...all, questions: 'off' } as const],
  ])('is %s for %o', (expected, sources) => {
    expect(nothingRead(sources)).toBe(expected);
  });
});

describe('attentionCoverage', () => {
  const sources = { search: 'available', questions: 'available', feedback: 'available' } as const;
  it.each([
    ['clear', sources],
    ['clear', { ...sources, search: 'private', questions: 'not_configured' }],
    ['clear', { ...sources, search: 'off', questions: 'off' }],
    ['incomplete', { ...sources, feedback: 'partial' }],
    ['failed', { ...sources, search: 'partial', questions: 'unavailable' }],
    ['failed', undefined],
  ] as const)('is %s for %o', (expected, value) => {
    expect(attentionCoverage(value)).toBe(expected);
  });
});

describe('repeatsQuestion', () => {
  it.each(['How do I export?', '  how do i EXPORT ', 'How do I… export'])('refuses %j', (title) => {
    expect(repeatsQuestion(title, 'How do I export?')).toBe(true);
  });
  it('refuses an Arabic question again, and a long one cut at the title limit', () => {
    expect(repeatsQuestion('كيف أصدّر الملف', 'كيف أصدّر الملف؟')).toBe(true);
    const long = 'My account number is private and '.repeat(12);
    expect(repeatsQuestion(long.slice(0, 200), long)).toBe(true);
  });
  it('accepts other words, including a word from the question', () => {
    expect(repeatsQuestion('Export', 'How do I export?')).toBe(false);
    expect(repeatsQuestion('Export your docs', 'How do I export?')).toBe(false);
  });
});
