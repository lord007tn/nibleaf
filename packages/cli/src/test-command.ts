import { lstat, readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { LANGUAGE_CATALOG } from '@nibleaf/shared/languages';
import { InputError, loadDocsFolder } from './docs-folder';
import { formatReport, parseQuestion, printable, printableJson, type Question, RESULT_LIMIT, testSearch } from './search-test';

const MAX_QUESTIONS = 50;
const MAX_QUESTIONS_FILE_BYTES = 1024 * 1024;
const DEFAULT_TOP = 3;

export const TEST_HELP = `Usage:
  nibleaf test <docs-folder> --question "<text>" [--question "<text>"]
  nibleaf test <docs-folder> --questions <file>

See which pages the reader's keyword search finds in a local docs folder.
Nothing is sent or saved.

Options:
  --question <text>   A question to search for. Can be repeated.
  --questions <file>  A text file with one question per line. Lines starting with # are ignored.
  --top <number>      The lowest position an expected page may have, from 1 to ${RESULT_LIMIT}. Default: ${DEFAULT_TOP}.
  --lang <code>       The language of the pages, when docs.json does not set it.
  --json              Print every result as JSON.

To name the page that should answer a question, add => and its path:
  How do I export my docs? => product/exports

Exit codes:
  0  Every expected page was found in position.
  1  An expected page was missing or too low.
  2  The command, the questions or the folder could not be used.
`;

async function readQuestions(file: string): Promise<Question[]> {
  const details = await lstat(file).catch(() => undefined);
  if (details?.isSymbolicLink()) throw new InputError(`${file} is a symbolic link, and links are not followed. Replace it with the file.`);
  if (!details?.isFile()) throw new InputError(`There is no questions file at ${file}.`);
  if (details.size > MAX_QUESTIONS_FILE_BYTES) throw new InputError(`${file} is larger than 1 MB, which is the limit.`);
  let content: string;
  try {
    content = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(file));
  } catch {
    throw new InputError(`${file} is not UTF-8 text.`);
  }
  return content.split(/\r?\n/).flatMap((line, index) => {
    const text = line.trim();
    return text && !text.startsWith('#') ? parseQuestion(text, `${file}, line ${index + 1}`) : [];
  });
}

const parseTop = (value: string | undefined): number => {
  if (value === undefined) return DEFAULT_TOP;
  const top = /^\d{1,2}$/.test(value) ? Number(value) : 0;
  if (top < 1 || top > RESULT_LIMIT) throw new InputError(`--top must be a number from 1 to ${RESULT_LIMIT}.`);
  return top;
};

const parseLanguage = (value: string | undefined): string | undefined => {
  if (value === undefined) return;
  const language = LANGUAGE_CATALOG.find(({ code }) => code.toLowerCase() === value.toLowerCase());
  if (!language) throw new InputError(`--lang does not know the language ${value}. Use a code such as en, ar or pt-BR.`);
  return language.code;
};

/** `nibleaf test`: exits 0 when every expected page is in position, 1 when one is not, 2 when the check could not run. */
export async function runTestCommand(args: string[], io: { out: (value: string) => void; error: (value: string) => void }): Promise<number> {
  const warn = (warnings: readonly string[]) => {
    for (const warning of warnings) io.error(printable(`Warning: ${warning}`));
  };
  try {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        help: { type: 'boolean', short: 'h' },
        json: { type: 'boolean' },
        lang: { type: 'string' },
        question: { type: 'string', multiple: true },
        questions: { type: 'string' },
        top: { type: 'string' },
      },
    });
    if (values.help) {
      io.out(TEST_HELP);
      return 0;
    }
    const [folder, ...extra] = positionals;
    if (!folder) throw new InputError('Name the docs folder to test. Run nibleaf test --help for examples.');
    if (extra.length > 0) throw new InputError('Only one docs folder can be tested. Put quotes around a question or a path with spaces.');
    const top = parseTop(values.top);
    const language = parseLanguage(values.lang);
    const questions = [
      ...(values.question ?? []).map((text, index) => parseQuestion(text, `--question number ${index + 1}`)),
      ...(values.questions === undefined ? [] : await readQuestions(values.questions)),
    ];
    if (questions.length === 0) throw new InputError('Add at least one question with --question or --questions.');
    if (questions.length > MAX_QUESTIONS) throw new InputError(`There are ${questions.length} questions. The limit is ${MAX_QUESTIONS}.`);

    const report = await testSearch(await loadDocsFolder(folder, language), questions, top);
    if (values.json) {
      io.out(printableJson(report));
    } else {
      warn(report.warnings);
      io.out(formatReport(report));
    }
    return report.questions.some(({ expected }) => expected && !expected.passed) ? 1 : 0;
  } catch (error) {
    if (error instanceof InputError) warn(error.warnings);
    io.error(printable(error instanceof Error ? error.message : String(error)));
    return 2;
  }
}
