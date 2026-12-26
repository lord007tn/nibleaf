import {
  createDocIndex,
  type DocIndex,
  localizeSearchHits,
  oramaLanguageForCode,
  READER_QUERY_MAX_LENGTH,
  readerSearchDocs,
  searchDocs,
} from '@nibleaf/search/keyword';
import { LANGUAGE_CATALOG } from '@nibleaf/shared/languages';
import { ARABIC, type DocsFolder, InputError } from './docs-folder';
import { pagePath } from './navigation';

/** How many results the reader's search returns. */
export const RESULT_LIMIT = 12;
const SHOWN_RESULTS = 3;
/** Invisible direction marks, which Arabic editors add around Latin text such as a path. */
const DIRECTION_MARKS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

export interface Question {
  question: string;
  expected?: string;
}

interface SearchTestResult {
  rank: number;
  path: string;
  title: string;
  language: string;
  section: { id: string; title: string } | null;
}

export interface SearchTestReport {
  pages: number;
  languages: string[];
  warnings: string[];
  /** The lowest position an expected page may have. */
  top: number;
  questions: Array<{
    question: string;
    preferredLanguage: string;
    expected: { path: string; rank: number | null; passed: boolean } | null;
    results: SearchTestResult[];
  }>;
}

/** Read `question => page/path`. `source` names where it came from in an error. */
export function parseQuestion(line: string, source: string): Question {
  const clean = line.replace(DIRECTION_MARKS, '').trim();
  const separator = clean.lastIndexOf('=>');
  const question = (separator < 0 ? clean : clean.slice(0, separator)).trim();
  const expected = separator < 0 ? undefined : pagePath(clean.slice(separator + 2));
  if (!question) throw new InputError(`${source}: the question is empty.`);
  if (question.length > READER_QUERY_MAX_LENGTH) {
    throw new InputError(`${source}: the question is longer than ${READER_QUERY_MAX_LENGTH} characters, which is the limit for search.`);
  }
  if (expected === '') throw new InputError(`${source}: there is no page after =>.`);
  return { question, ...(expected ? { expected } : {}) };
}

/** Run every question through the published reader's keyword search. */
export async function testSearch(docs: DocsFolder, questions: readonly Question[], top: number): Promise<SearchTestReport> {
  const pages = docs.languages.flatMap((language) => language.pages);
  const paths = new Set(pages.map((page) => page.path));
  const unknown = questions.find(({ expected }) => expected && !paths.has(expected));
  if (unknown) throw new InputError(`The expected page is not one of the tested pages: ${unknown.expected}`, docs.warnings);

  const indexes: Array<{ language: string; index: DocIndex }> = [];
  for (const { code, pages: languagePages } of docs.languages) {
    indexes.push({ language: code, index: await createDocIndex(readerSearchDocs(languagePages), oramaLanguageForCode(code)) });
  }

  // The reader ranks the language being read first. Here only the question can tell.
  const defaultLanguage = docs.languages[0]?.code ?? 'en';
  const arabicLanguage = docs.languages.find(({ code }) => oramaLanguageForCode(code) === 'arabic')?.code;
  const report: SearchTestReport = {
    pages: pages.length,
    languages: docs.languages.map(({ code }) => code),
    warnings: [...docs.warnings],
    top,
    questions: [],
  };
  if (!arabicLanguage && questions.some(({ question }) => ARABIC.test(question))) {
    report.warnings.push('No pages are searched as Arabic, so Arabic words find nothing. If the pages are in Arabic, use --lang ar.');
  }

  for (const { question, expected } of questions) {
    const preferredLanguage = (ARABIC.test(question) ? arabicLanguage : undefined) ?? defaultLanguage;
    const perLanguage = await Promise.all(
      indexes.map(async ({ language, index }) => ({
        language,
        result: { hits: await searchDocs(index, question, { limit: RESULT_LIMIT, relevance: 'reader' }) },
      })),
    );
    const results = localizeSearchHits(perLanguage, { query: question, limit: RESULT_LIMIT, preferredLanguage, pages }).map((hit, index) => ({
      rank: index + 1,
      path: hit.path,
      title: hit.title,
      language: hit.language,
      section: hit.section ?? null,
    }));
    const rank = results.find((result) => result.path === expected)?.rank ?? null;
    report.questions.push({
      question,
      preferredLanguage,
      expected: expected ? { path: expected, rank, passed: rank !== null && rank <= top } : null,
      results,
    });
  }
  return report;
}

const languageName = (code: string): string => LANGUAGE_CATALOG.find((language) => language.code === code)?.label ?? code;

/** Every page path, title and section has its own line, so Arabic and Latin text never share one. */
export function formatReport(report: SearchTestReport): string {
  const lines = [`Tested ${report.pages} ${report.pages === 1 ? 'page' : 'pages'} in ${report.languages.map(languageName).join(' and ')}.`];
  for (const { question, expected, results } of report.questions) {
    lines.push('', question);
    if (results.length === 0) {
      lines.push('  No page found.');
      if (question.split(/\s+/).length > 4) lines.push('  Try the two or three words a reader would type.');
    }
    for (const { rank, path, title, section } of results.slice(0, SHOWN_RESULTS)) {
      lines.push(`  ${rank}. ${path}`, `     ${title}`);
      if (section) lines.push(`     Section: ${section.title}`);
    }
    if (expected) {
      const position = expected.rank === null ? `is not in the first ${RESULT_LIMIT} results` : `is result ${expected.rank}`;
      lines.push(`  ${expected.passed ? 'Passed' : 'Failed'}. The expected page ${position}: ${expected.path}`);
    }
  }
  const expectations = report.questions.flatMap(({ expected }) => expected ?? []);
  if (expectations.length > 0) {
    const passed = expectations.filter((expected) => expected.passed).length;
    lines.push(
      '',
      `Expected pages found ${report.top === 1 ? 'as the first result' : `in the first ${report.top} results`}: ${passed} of ${expectations.length}`,
    );
  }
  return lines.map(printable).join('\n');
}

/** Text from a file can carry terminal commands or reorder the line. Neither reaches the terminal. */
export const printable = (value: string): string => value.replace(DIRECTION_MARKS, '').replace(/\p{Cc}/gu, ' ');

/** JSON with the same characters escaped, so the values stay exact. */
export const printableJson = (value: unknown): string =>
  JSON.stringify(value, null, 2).replace(
    /[\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
