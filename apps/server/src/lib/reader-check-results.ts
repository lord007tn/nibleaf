import type { LocalizedSearchHit } from '@nibleaf/search';
import { extractHeadings, type Heading, type SnapshotPage } from '@nibleaf/shared/site';
import type { ReaderCheckTarget } from '@nibleaf/validators';

// Compares where a saved question lands in the live version and in the draft.
// Pure: the caller has already run both searches.

export interface SavedReaderCheck {
  id: string;
  question: string;
  languageCode: string;
  targets: ReaderCheckTarget[];
}

interface Section {
  id: string;
  title: string;
}

// Aliases, not interfaces: the API client's types spell them out.
type ReaderCheckLanding = {
  /** 3: an accepted page in the first results, at the wanted section (or any, when none is saved).
   *  2: in the first results, elsewhere on the page. 1: further down. 0: not found. */
  level: 0 | 1 | 2 | 3;
  /** Position of the accepted page. */
  rank: number | null;
  /** Where the accepted page opens, or the first result when it was not found. */
  lands: { pageId: string; title: string; path: string; languageCode: string; section: { id: string; title: string } | null } | null;
};

type ReaderCheckProblem = 'page-missing' | 'page-not-searchable' | 'language-not-served' | 'section-missing';

export interface ReaderCheckResult {
  id: string;
  change: 'improved' | 'slipped' | 'same' | 'none';
  /** Why the draft cannot give the saved answer; null while any accepted page still can. */
  problem: ReaderCheckProblem | null;
  /** The draft renamed the wanted section: its new heading, to save in place of the old one. */
  renamedSection: { pageId: string; fromId: string; id: string; title: string } | null;
  live: ReaderCheckLanding | null;
  draft: ReaderCheckLanding;
}

/** A result this far down still counts as one a reader sees at once. */
const FIRST_RESULTS = 3;

/** One version of the site: its pages by id, and their section headings, read once each. */
export interface ReaderCheckSide {
  page: (pageId: string) => SnapshotPage | undefined;
  headings: (pageId: string) => Heading[];
  languages: ReadonlySet<string>;
}

export const readerCheckSide = (pages: readonly SnapshotPage[], languages: readonly string[]): ReaderCheckSide => {
  const byId = new Map(pages.filter((page) => page.kind === 'PAGE').map((page) => [page.id, page]));
  const parsed = new Map<string, Heading[]>();
  return {
    page: (pageId) => byId.get(pageId),
    headings: (pageId) => {
      const known = parsed.get(pageId);
      if (known) return known;
      // Search never lands on the page title's own heading.
      const headings = extractHeadings(byId.get(pageId)?.content ?? '').filter((heading) => heading.depth > 1);
      parsed.set(pageId, headings);
      return headings;
    },
    languages: new Set(languages),
  };
};

/**
 * Find a saved section among one version's headings. A renamed heading gets a
 * new id, so when the saved id is gone here but still in the other version, the
 * one heading standing between the same neighbours at the same depth is the same
 * section. Anything less certain counts as missing: wording is never compared.
 */
export const resolveSection = (savedId: string, side: readonly Heading[], other: readonly Heading[]): Section | null => {
  const exact = side.find((heading) => heading.id === savedId);
  if (exact) return { id: exact.id, title: exact.text };
  const index = other.findIndex((heading) => heading.id === savedId);
  const original = other[index];
  if (!original) return null;
  // A missing neighbour is the start or the end of the page.
  const before = other[index - 1];
  const after = other[index + 1];
  const start = before ? side.findIndex((heading) => heading.id === before.id) : -1;
  const end = after ? side.findIndex((heading) => heading.id === after.id) : side.length;
  if ((before && start === -1) || end === -1 || end - start !== 2) return null;
  const candidate = side[start + 1];
  if (!candidate || candidate.depth !== original.depth || other.some((heading) => heading.id === candidate.id)) return null;
  return { id: candidate.id, title: candidate.text };
};

const toLanding = (hit: LocalizedSearchHit): ReaderCheckLanding['lands'] => ({
  pageId: hit.id,
  title: hit.title,
  path: hit.path,
  languageCode: hit.language,
  section: hit.section ? { id: hit.section.id, title: hit.section.title } : null,
});

const NO_HEADINGS: readonly Heading[] = [];

/** The best landing any accepted page gets in one version's results. */
const scoreSide = (
  targets: readonly ReaderCheckTarget[],
  hits: readonly LocalizedSearchHit[],
  side: ReaderCheckSide,
  other: ReaderCheckSide | null,
): ReaderCheckLanding => {
  let best: ReaderCheckLanding = { level: 0, rank: null, lands: hits[0] ? toLanding(hits[0]) : null };
  for (const target of targets) {
    const index = hits.findIndex((hit) => hit.id === target.pageId);
    const hit = hits[index];
    if (!hit) continue;
    const rank = index + 1;
    const wanted = target.sectionId
      ? resolveSection(target.sectionId, side.headings(target.pageId), other?.headings(target.pageId) ?? NO_HEADINGS)
      : null;
    const atTarget = !target.sectionId || (wanted !== null && hit.section?.id === wanted.id);
    const level = rank > FIRST_RESULTS ? 1 : atTarget ? 3 : 2;
    if (level > best.level || (level === best.level && rank < (best.rank ?? Number.POSITIVE_INFINITY))) best = { level, rank, lands: toLanding(hit) };
  }
  return best;
};

const targetProblem = (target: ReaderCheckTarget, draft: ReaderCheckSide, live: ReaderCheckSide | null): ReaderCheckProblem | null => {
  const page = draft.page(target.pageId);
  if (!page) return 'page-missing';
  if (page.hidden || page.config?.seo?.noindex) return 'page-not-searchable';
  if (!draft.languages.has(page.languageCode)) return 'language-not-served';
  if (!target.sectionId) return null;
  return resolveSection(target.sectionId, draft.headings(target.pageId), live?.headings(target.pageId) ?? NO_HEADINGS) ? null : 'section-missing';
};

const compare = (live: ReaderCheckLanding | null, draft: ReaderCheckLanding): ReaderCheckResult['change'] => {
  if (!live) return 'none';
  if (draft.level !== live.level) return draft.level > live.level ? 'improved' : 'slipped';
  if (draft.rank === live.rank || draft.rank === null || live.rank === null) return 'same';
  return draft.rank < live.rank ? 'improved' : 'slipped';
};

const renamedSection = (
  targets: readonly ReaderCheckTarget[],
  draft: ReaderCheckSide,
  live: ReaderCheckSide | null,
): ReaderCheckResult['renamedSection'] => {
  if (!live) return null;
  for (const { pageId, sectionId } of targets) {
    if (!sectionId) continue;
    const section = resolveSection(sectionId, draft.headings(pageId), live.headings(pageId));
    if (section && section.id !== sectionId) return { pageId, fromId: sectionId, ...section };
  }
  return null;
};

export const readerCheckResult = (
  check: SavedReaderCheck,
  draft: { side: ReaderCheckSide; hits: readonly LocalizedSearchHit[] },
  live: { side: ReaderCheckSide; hits: readonly LocalizedSearchHit[] } | null,
): ReaderCheckResult => {
  const liveSide = live?.side ?? null;
  const liveLanding = live ? scoreSide(check.targets, live.hits, live.side, draft.side) : null;
  const draftLanding = scoreSide(check.targets, draft.hits, draft.side, liveSide);
  const problems = check.targets.map((target) => targetProblem(target, draft.side, liveSide));
  return {
    id: check.id,
    change: compare(liveLanding, draftLanding),
    problem: draft.side.languages.has(check.languageCode) ? (problems.includes(null) ? null : (problems[0] ?? null)) : 'language-not-served',
    renamedSection: renamedSection(check.targets, draft.side, liveSide),
    live: liveLanding,
    draft: draftLanding,
  };
};
