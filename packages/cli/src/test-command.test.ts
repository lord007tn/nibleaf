import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCli } from './cli';
import type { SearchTestReport } from './search-test';

let root: string;
const write = (path: string, content: string | Uint8Array) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
  return join(root, path);
};

const run = async (...args: string[]) => {
  const out: string[] = [];
  const errors: string[] = [];
  const code = await runCli(['test', ...args], { out: (value) => out.push(value), error: (value) => errors.push(value) });
  return { code, out: out.join('\n'), error: errors.join('\n') };
};
const docs = () => join(root, 'docs');
const report = async (...args: string[]) => JSON.parse((await run(docs(), '--json', ...args)).out) as SearchTestReport;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'nibleaf-cli-'));
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('The command must not use the network.');
    }),
  );
  write('docs/exports.mdx', '---\ntitle: Export your docs\n---\nKeep a copy.\n\n## Download a backup\n\nDownload an archive of every page.');
  write('docs/domains.mdx', '---\ntitle: Custom domains\n---\nUse your own address.\n\n## Add a DNS record\n\nPoint the record at your site.');
  write('docs/team.mdx', '---\ntitle: Your team\n---\nInvite people to edit.\n\n## Roles\n\nAn admin can change the DNS record of a domain.');
  write('docs/ar/exports.mdx', '---\ntitle: صدّر توثيقك\n---\nاحتفظ بنسخة.\n\n## نزّل نسخة احتياطية\n\nنزّل أرشيفًا لكل الصفحات عبر API.');
  write('docs/ar/domains.mdx', '---\ntitle: النطاقات المخصّصة\n---\nاستخدم عنوانك.\n\n## أضف سجل DNS\n\nوجّه السجل إلى موقعك.');
  write(
    'docs/docs.json',
    JSON.stringify({
      navigation: {
        languages: [
          { language: 'en', default: true, pages: ['exports', 'domains', 'team'] },
          { language: 'ar', pages: ['ar/exports', 'ar/domains'] },
        ],
      },
    }),
  );
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
});

describe('results', () => {
  it('reports the page, section and rank as JSON', async () => {
    const result = await report('--question', 'download a backup => exports', '--question', 'DNS record');
    expect(result).toMatchObject({ pages: 5, languages: ['en', 'ar'], warnings: [], top: 3 });
    expect(result.questions[0]).toMatchObject({
      question: 'download a backup',
      preferredLanguage: 'en',
      expected: { path: 'exports', rank: 1, passed: true },
      results: [
        { rank: 1, path: 'exports', title: 'Export your docs', language: 'en', section: { id: 'download-a-backup', title: 'Download a backup' } },
      ],
    });
    expect(result.questions[1]?.expected).toBeNull();
  });

  it('answers Arabic and mixed questions from the Arabic pages', async () => {
    const result = await report('--question', 'نزّل نسخة احتياطية => ar/exports', '--question', 'أضف سجل DNS => /ar/domains.mdx');
    expect(result.questions.map(({ preferredLanguage, expected }) => [preferredLanguage, expected])).toEqual([
      ['ar', { path: 'ar/exports', rank: 1, passed: true }],
      ['ar', { path: 'ar/domains', rank: 1, passed: true }],
    ]);
    expect(result.questions[0]?.results[0]?.section?.title).toBe('نزّل نسخة احتياطية');
  });

  it('changes when a heading is edited', async () => {
    const rank = async () => (await report('--question', 'invoice history => team')).questions[0]?.expected?.rank;
    expect(await rank()).toBeNull();
    write('docs/team.mdx', '---\ntitle: Your team\n---\nInvite people.\n\n## Invoice history\n\nSee past payments.');
    expect(await rank()).toBe(1);
  });

  it('finds a component title as a section when docs.json is present', async () => {
    write('faq/faq.mdx', '---\ntitle: FAQ\n---\n\n<Accordion title="How do I reset my password?">\n  Open your profile.\n</Accordion>\n');
    const test = async () => JSON.parse((await run(join(root, 'faq'), '--json', '--question', 'reset my password => faq')).out) as SearchTestReport;
    expect((await test()).questions[0]?.expected?.rank).toBeNull();
    write('faq/docs.json', JSON.stringify({ navigation: { pages: ['faq'] } }));
    expect((await test()).questions[0]).toMatchObject({
      expected: { rank: 1 },
      results: [{ path: 'faq', section: { title: 'How do I reset my password?' } }],
    });
  });

  it('lists pages with equal scores in navigation order', async () => {
    const pages = ['c', 'a', 'd', 'b'];
    for (const path of pages) write(`ties/${path}.mdx`, `---\ntitle: Page ${path}\n---\n\n## Domain\n\nText`);
    write('ties/docs.json', JSON.stringify({ navigation: { pages } }));
    const { out } = await run(join(root, 'ties'), '--json', '--question', 'domain');
    expect((JSON.parse(out) as SearchTestReport).questions[0]?.results.map(({ path }) => path)).toEqual(pages);
  });

  it('prints one fact per line, never Arabic beside a path', async () => {
    const { code, out, error } = await run(docs(), '--question', 'نزّل نسخة احتياطية => ar/exports');
    expect({ code, error }).toEqual({ code: 0, error: '' });
    expect(out).toBe(
      [
        'Tested 5 pages in English and Arabic.',
        '',
        'نزّل نسخة احتياطية',
        '  1. ar/exports',
        '     صدّر توثيقك',
        '     Section: نزّل نسخة احتياطية',
        '  Passed. The expected page is result 1: ar/exports',
        '',
        'Expected pages found in the first 3 results: 1 of 1',
      ].join('\n'),
    );
  });

  it('suggests a shorter question when a long one finds nothing', async () => {
    const { code, out } = await run(docs(), '--question', 'zebra quantum volcano saxophone umbrella');
    expect(code).toBe(0);
    expect(out).toContain('No page found.\n  Try the two or three words');
  });

  it('warns when Arabic questions meet pages searched as English', async () => {
    write('plain/a.md', '# Export');
    const { code, error } = await run(join(root, 'plain'), '--question', 'تصدير');
    expect(code).toBe(0);
    expect(error).toContain('use --lang ar');
  });

  it('keeps terminal commands and direction overrides out of the output', async () => {
    write('plain/a.md', '# Export \u001b]0;owned\u0007\u009b31m\u202eevil');
    const plain = join(root, 'plain');
    expect((await run(plain, '--question', 'export')).out).not.toMatch(/(?!\n)[\p{Cc}\u202e]/u);
    const { out } = await run(plain, '--question', 'export', '--json');
    expect(out).not.toMatch(/(?!\n)[\p{Cc}\u202e]/u);
    expect((JSON.parse(out) as SearchTestReport).questions[0]?.results[0]?.title).toContain('\u001b]0;owned\u0007\u009b31m\u202eevil');
  });
});

describe('exit codes', () => {
  it('is 1 when an expected page is missing, or lower than --top', async () => {
    const missing = await run(docs(), '--question', 'custom domains => exports');
    expect(missing.code).toBe(1);
    expect(missing.out).toContain('Failed. The expected page is not in the first 12 results: exports');

    const second = 'DNS record => team';
    expect((await report('--question', second)).questions[0]?.expected?.rank).toBe(2);
    expect((await run(docs(), '--question', second)).code).toBe(0);
    expect((await run(docs(), '--question', second, '--top', '1')).code).toBe(1);
  });

  it.each([
    [[], 'Name the docs folder'],
    [['--question', 'a'], 'Name the docs folder'],
    [['DOCS'], 'Add at least one question'],
    [['DOCS', 'extra', '--question', 'a'], 'Only one docs folder'],
    [['DOCS', '--unknown'], "Unknown option '--unknown'"],
    [['DOCS', '--question', '  '], 'the question is empty'],
    [['DOCS', '--question', 'a =>'], 'there is no page after =>'],
    [['DOCS', '--question', '=> exports'], 'the question is empty'],
    [['DOCS', '--question', 'a => nowhere'], 'not one of the tested pages: nowhere'],
    [['DOCS', '--question', 'a'.repeat(201)], 'longer than 200 characters'],
    [['DOCS', ...Array.from({ length: 51 }, () => ['--question', 'a']).flat()], 'There are 51 questions. The limit is 50.'],
    [['DOCS', '--question', 'a', '--top', '0'], '--top must be a number from 1 to 12'],
    [['DOCS', '--question', 'a', '--top', '1.5'], '--top must be a number from 1 to 12'],
    [['DOCS', '--question', 'a', '--lang', 'xx'], 'does not know the language xx'],
    [['DOCS', '--questions', 'missing.txt'], 'no questions file'],
    [['missing-folder', '--question', 'a'], 'There is no folder'],
  ])('is 2 for bad input: %j', async (args, message) => {
    const { code, out, error } = await run(...args.map((arg) => (arg === 'DOCS' ? docs() : arg)));
    expect({ code, out }).toEqual({ code: 2, out: '' });
    expect(error).toContain(message);
  });
});

describe('warnings before an error', () => {
  const failure = async (question: string) => {
    const { code, out, error } = await run(docs(), '--question', question);
    expect({ code, out }).toEqual({ code: 2, out: '' });
    return error;
  };

  it('names $ref when the navigation is in another file', async () => {
    write('docs/docs.json', JSON.stringify({ navigation: { $ref: './nav.json' } }));
    expect(await failure('a')).toMatch(/^Warning: docs\.json uses \$ref[^\n]+\nThe navigation in docs\.json lists no pages\.$/);
  });

  it('names $ref when a whole language is in another file', async () => {
    write('docs/docs.json', JSON.stringify({ navigation: { languages: [{ $ref: './ar.json' }, { language: 'en', pages: ['team'] }] } }));
    expect(await failure('a => ar/exports')).toMatch(
      /^Warning: docs\.json uses \$ref[^\n]+\nThe expected page is not one of the tested pages: ar\/exports$/,
    );
  });

  it('names a page that was skipped because of its size', async () => {
    write('docs/team.mdx', 'a'.repeat(2 * 1024 * 1024 + 1));
    expect(await failure('a => team')).toMatch(/^Warning: Pages skipped because they are larger than 2 MB: team\.mdx\nThe expected page/);
  });
});

describe('questions file', () => {
  it('reads one question per line, with comments, a byte order mark and direction marks', async () => {
    const file = write('q.txt', '\uFEFFdownload a backup => exports\r\n\r\n# later\r\n\u200fنزّل نسخة احتياطية\u200f => \u200ear/exports\u200e\r\n');
    const { questions } = await report('--questions', file, '--question', 'domains');
    expect(questions.map(({ question, expected }) => [question, expected?.path])).toEqual([
      ['domains', undefined],
      ['download a backup', 'exports'],
      ['نزّل نسخة احتياطية', 'ar/exports'],
    ]);
  });

  it('names the line that is wrong', async () => {
    const { code, error } = await run(docs(), '--questions', write('q.txt', `fine\n\n${'a'.repeat(201)}\n`));
    expect(code).toBe(2);
    expect(error).toContain('q.txt, line 3: the question is longer');
  });

  it('refuses a file that is not UTF-8', async () => {
    const { code, error } = await run(docs(), '--questions', write('q.txt', Buffer.from('\uFEFFdomains', 'utf16le')));
    expect(code).toBe(2);
    expect(error).toContain('is not UTF-8 text');
  });

  // Creating a link to a file needs extra rights on Windows.
  it.skipIf(process.platform === 'win32')('refuses a questions file that is a symbolic link', async () => {
    const link = join(root, 'q.txt');
    symlinkSync(write('outside/secret.txt', 'secret-value\n'), link);
    for (const format of [[], ['--json']]) {
      const { code, out, error } = await run(docs(), '--questions', link, ...format);
      expect({ code, out }).toEqual({ code: 2, out: '' });
      expect(error).toContain(`${link} is a symbolic link, and links are not followed.`);
      expect(error).not.toContain('secret-value');
    }
  });
});

it('prints its own help', async () => {
  const { code, out } = await run('--help');
  expect(code).toBe(0);
  expect(out).toContain('Exit codes:');
});
