import { type MessageKey, translateFn } from '@nibleaf/i18n';
import type { ImportRehearsal } from '@nibleaf/shared/import-rehearsal';
import { describe, expect, it } from 'vitest';
import { type RehearsalWording, recreatesPages, rehearsalCounts, rehearsalFileName, rehearsalMarkdown, rehearsalSections } from './rehearsal-report';

const wording = (locale: 'en' | 'ar' = 'en'): RehearsalWording => ({
  t: (key: MessageKey, variables) => translateFn(key, variables, locale),
  number: (value) => new Intl.NumberFormat('en').format(value),
  dateTime: (value) => value.slice(0, 10),
  language: (code) => code.toUpperCase(),
});
const REVISION = '1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d';
const report = (part: Partial<ImportRehearsal> = {}): ImportRehearsal => ({
  version: 1,
  provider: 'gitbook',
  createdAt: '2026-12-20T09:00:00.000Z',
  source: { repo: 'acme/handbook', ref: 'main', revision: REVISION },
  target: { language: 'en', replaceExisting: false },
  guard: { revision: REVISION, draft: 'draft', language: 'lang' },
  importable: true,
  blockers: [],
  pages: [],
  removed: [],
  redirects: [],
  images: [],
  links: [],
  anchors: [],
  blocks: [],
  skipped: [],
  untranslated: [],
  ...part,
});
const page = (part: Partial<ImportRehearsal['pages'][number]> = {}): ImportRehearsal['pages'][number] => ({
  source: 'intro.md',
  title: 'Intro',
  plannedPath: '/intro',
  path: '/intro',
  status: 'new',
  ...part,
});
const FULL = report({
  importable: false,
  target: { language: 'en', replaceExisting: true },
  blockers: [
    { kind: 'page', path: 'gone.md', from: 'SUMMARY.md' },
    { kind: 'too_large', path: 'huge.md' },
  ],
  pages: [
    page({ status: 'changed', editedAt: '2026-12-18T00:00:00.000Z' }),
    page({ source: 'a.md', title: 'Setup', plannedPath: '/setup', path: '/setup-2' }),
    page({ source: 'b.md', title: 'Same', plannedPath: '/same', path: '/same', status: 'identical' }),
  ],
  removed: [{ title: 'Old', path: '/old', language: 'ar', comments: 3, audienceGrants: 0 }],
  redirects: [
    { from: '/x', to: '/y', status: 'over_limit' },
    { from: '/a', to: '/b', status: 'applied' },
  ],
  images: [{ page: 'intro.md', reference: 'https://cdn.example.com/a.png', status: 'external' }],
  links: [{ page: 'intro.md', reference: './nowhere.md' }],
  anchors: [{ page: 'intro.md', target: 'setup-2', fragment: 'install' }],
  blocks: [{ page: 'intro.md', kind: 'unsupported', name: 'updates' }],
  skipped: [{ path: 'notes.md', reason: 'not_in_summary' }],
  untranslated: [{ path: '/intro', languages: ['ar', 'fr'] }],
});

describe('import preview sections', () => {
  it('has every section in reading order, losses and blockers open, and no empty one', () => {
    expect(rehearsalSections(FULL, wording()).map(({ id, urgent }) => `${id}${urgent ? '!' : ''}`)).toEqual([
      'blockers!',
      'edits!',
      'removed!',
      'pages',
      'addresses',
      'redirects',
      'images',
      'links',
      'blocks',
      'skipped',
      'untranslated',
    ]);
    expect(rehearsalSections(report(), wording())).toEqual([]);
  });

  it('counts the pages and names the language', () => {
    expect(rehearsalCounts(FULL, wording())).toBe('New: 1. Changed: 1. Unchanged: 1. Language: EN.');
  });

  it('marks only changed pages, and lists an address change with both addresses', () => {
    const sections = rehearsalSections(FULL, wording());
    expect(sections.find(({ id }) => id === 'pages')?.rows.map(({ changed }) => changed)).toEqual([true, undefined, undefined]);
    expect(sections.find(({ id }) => id === 'addresses')?.rows).toEqual([{ title: 'Setup', code: '/setup', to: '/setup-2', notes: [] }]);
  });

  it('puts redirects that are added first, then the others with the reason', () => {
    expect(rehearsalSections(FULL, wording()).find(({ id }) => id === 'redirects')?.rows).toEqual([
      { code: '/a', to: '/b', notes: [] },
      { code: '/x', to: '/y', notes: ['Not added: over the limit of 100'] },
    ]);
  });

  it('counts what the server left out of a long list', () => {
    const cut = report({ links: FULL.links, anchors: FULL.anchors, truncated: { links: 2500 } });
    expect(rehearsalSections(cut, wording())).toMatchObject([{ id: 'links', total: 2501, rows: [{}, {}] }]);
    expect(rehearsalMarkdown(cut, wording())).toContain('Only the first 2 of 2,501 are listed.');
  });

  it('warns that pages are created again only when the site has pages to lose', () => {
    expect(recreatesPages(FULL)).toBe(true);
    expect(recreatesPages(report({ target: { language: 'en', replaceExisting: true }, pages: [page()] }))).toBe(false);
    expect(recreatesPages(report({ pages: [page({ status: 'changed' })] }))).toBe(false);
  });
});

describe('import preview as Markdown', () => {
  it('names the repository, commit and time, and has every row', () => {
    const markdown = rehearsalMarkdown(FULL, wording());
    expect(markdown).toMatchInlineSnapshot(`
      "# Import preview

      Repository: \`acme/handbook\`. Commit: \`1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d\`. Created: 2026-12-20.

      New: 1. Changed: 1. Unchanged: 1. Language: EN.

      This import creates every page again. Comments, page history and page access on your current pages will be deleted.

      ## Fix these in the repository first (2)

      - \`gone.md\` (File not found) \`SUMMARY.md\`
      - \`huge.md\` (Page larger than 2 MB)

      ## Edits you will lose (1)

      - Intro \`/intro\` (Edited 2026-12-18)

      ## Pages that will be removed (1)

      - Old \`/old\` (AR, Comments: 3)

      ## Pages after the import (3)

      - Intro \`/intro\` (Changed)
      - Setup \`/setup-2\`
      - Same \`/same\`

      ## Addresses that change (1)

      The planned address is already in use. No redirect is added.

      - Setup \`/setup\` → \`/setup-2\`

      ## Redirects (2)

      - \`/a\` → \`/b\`
      - \`/x\` → \`/y\` (Not added: over the limit of 100)

      ## Images to check (1)

      - \`https://cdn.example.com/a.png\` (On another site, not checked) \`intro.md\`

      ## Broken links (2)

      - \`./nowhere.md\` \`intro.md\`
      - \`/setup-2#install\` (Heading not found on that page) \`intro.md\`

      ## Content that changes (1)

      - \`updates\` (Block removed, its text is kept) \`intro.md\`

      ## Not imported (1)

      - \`notes.md\` (Not in the table of contents)

      ## Missing translations (1)

      - \`/intro\` (AR, FR)
      "
    `);
    const long = report({
      pages: Array.from({ length: 60 }, (_, index) => page({ title: `Page ${index}`, path: `/p-${index}`, plannedPath: `/p-${index}` })),
    });
    expect(rehearsalMarkdown(long, wording()).match(/^- /gm)).toHaveLength(60);
  });

  it('keeps repository text from becoming Markdown or HTML', () => {
    const hostile = report({
      pages: [page({ title: '[x](javascript:alert) <img src=x>\n# Heading | *b*', path: '/a`b``c', plannedPath: '/a`b``c' })],
      links: [{ page: '`edge`', reference: 'one\n- two' }],
    });
    const lines = rehearsalMarkdown(hostile, wording()).split('\n');
    expect(lines).toContain('- \\[x\\]\\(javascript:alert\\) \\<img src=x\\> \\# Heading \\| \\*b\\* ```/a`b``c```');
    expect(lines).toContain('- `one - two` `` `edge` ``');
  });

  it('is written in the page’s language', () => {
    const markdown = rehearsalMarkdown(FULL, wording('ar'));
    expect(markdown).toContain(`# ${translateFn('settings.import.rehearsal.title', undefined, 'ar')}`);
    expect(markdown).not.toContain('Broken links');
  });

  it('is named after the repository and commit', () => {
    expect(rehearsalFileName(FULL)).toBe('import-preview-handbook-1a2b3c4');
  });
});
