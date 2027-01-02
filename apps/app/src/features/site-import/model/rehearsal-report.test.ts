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
  guard: { revision: REVISION, draft: 'draft', language: 'lang', options: 'options' },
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
    page({ source: 'c.md', title: 'Usage', plannedPath: '/usage', path: '/usage' }),
    page({ source: 'd.md', title: 'Limits', plannedPath: '/limits', path: '/limits-2', status: 'changed' }),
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
  blocks: [
    { page: 'intro.md', kind: 'unsupported', name: 'updates' },
    { page: 'intro.md', kind: 'nested_include', name: 'parts/loop.md' },
  ],
  skipped: [
    { path: 'notes.md', reason: 'not_in_summary' },
    { path: '.gitbook.yaml', reason: 'invalid_settings' },
  ],
  untranslated: [{ path: '/intro', languages: ['ar', 'fr'] }],
});

describe('import preview sections', () => {
  it('says which links and redirects lead to a page imported as hidden, those redirects first', () => {
    const sections = rehearsalSections(
      report({
        links: [{ page: 'home.md', reference: 'beta.md', hidden: 'beta.md' }],
        redirects: [
          { from: '/a', to: '/open', status: 'applied' },
          { from: '/b', to: '/beta', status: 'applied', hidden: true },
        ],
      }),
      wording(),
    );
    const note = 'Its page is imported as hidden. Fix before you publish.';
    expect(sections.map(({ id, rows }) => [id, rows])).toEqual([
      [
        'redirects',
        [
          { code: '/b', to: '/beta', notes: [note] },
          { code: '/a', to: '/open', notes: [] },
        ],
      ],
      ['links', [{ code: 'beta.md', notes: [note], file: 'home.md' }]],
    ]);
  });

  it('shows the omission count per page in both languages', () => {
    const preview = report({ blocks: [{ page: 'a.md', kind: 'condition', count: 4 }] });
    for (const locale of ['en', 'ar'] as const) {
      const row = rehearsalSections(preview, wording(locale))[0]?.rows[0];
      expect(row?.file).toBe('a.md');
      expect(row?.notes[0]).toContain('(4)');
      expect(rehearsalMarkdown(preview, wording(locale))).toContain('\\(4\\)');
    }
  });

  it('names pages imported hidden after conversion in both languages', () => {
    const preview = report({ blocks: [{ kind: 'unreadable_condition', page: 'review.md' }] });
    expect(rehearsalSections(preview, wording())[0]?.rows[0]?.notes[0]).toMatch(/review.md.*imported hidden/);
    expect(rehearsalSections(preview, wording('ar'))[0]?.rows[0]?.notes[0]).toMatch(/review.md.*مخفية/);
  });

  it('names both files for an unfinished condition in reusable content', () => {
    const preview = report({ blocks: [{ kind: 'unclosed', name: 'part.md', page: 'home.md' }] });
    expect(rehearsalSections(preview, wording())[0]?.rows[0]?.notes[0]).toMatch(/part.md .*home.md.*never closed/);
    expect(rehearsalSections(preview, wording('ar'))[0]?.rows[0]?.notes[0]).toContain('part.md (home.md)');
  });

  it('names pages with a visitor condition and pages kept out of search, with what happens to them', () => {
    const blocks = [
      { page: 'beta.md', kind: 'page_condition' as const },
      { page: 'broken.md', kind: 'unreadable_settings' as const },
      { page: 'beta/keys.md', kind: 'parent_condition' as const },
      { page: 'home.md', kind: 'limited_include' as const, name: 'beta.md' },
      { page: 'quiet.md', kind: 'no_index' as const },
    ];
    expect(rehearsalSections(report({ blocks }), wording())[0]?.rows).toEqual([
      { notes: ['For some visitors only: imported as hidden. Set who can read it before you show it.'], file: 'beta.md' },
      { notes: ['Settings at the top can’t be read: imported as hidden. Fix the file, or check the page before you show it.'], file: 'broken.md' },
      { notes: ['Under a page for some visitors only: imported as hidden. Set who can read it before you show it.'], file: 'beta/keys.md' },
      { code: 'beta.md', notes: ['Left out of this page: for some visitors only'], file: 'home.md' },
      { notes: ['Kept out of search engines, site search and AI answers'], file: 'quiet.md' },
    ]);
  });

  it('has every section in reading order, losses and blockers open, and no empty one', () => {
    expect(rehearsalSections(FULL, wording()).map(({ id, urgent }) => `${id}${urgent ? '!' : ''}`)).toEqual([
      'blockers!',
      'edits!',
      'removed!',
      'new',
      'changed',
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
    expect(rehearsalCounts(FULL, wording())).toBe('New: 2. Changed: 2. Unchanged: 1. Language: EN.');
  });

  it('gives a first import only the counts it can have', () => {
    expect(rehearsalCounts(report({ pages: [page(), page({ path: '/b' })] }), wording())).toBe('New: 2. Language: EN.');
  });

  it('lists as many new and changed pages as it counts, and no unchanged one', () => {
    const sections = rehearsalSections(FULL, wording());
    const titles = (section: string) => sections.find(({ id }) => id === section)?.rows.map(({ title }) => title);
    expect(titles('edits')).toEqual(['Intro']);
    expect(titles('new')).toEqual(['Setup', 'Usage']);
    // It took its other address in an earlier import, so nothing moves now.
    expect(titles('changed')).toEqual(['Intro', 'Limits']);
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
    const removedOnly = report({ target: FULL.target, removed: FULL.removed });
    expect(recreatesPages(removedOnly)).toBe(false);
    expect(rehearsalMarkdown(removedOnly, wording())).toContain('Pages moving to Trash');
    expect(rehearsalMarkdown(report({ removed: FULL.removed }), wording())).toContain('Pages that will be removed');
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

      New: 2. Changed: 2. Unchanged: 1. Language: EN.

      Pages with matching addresses will lose their comments, translation reviews, earlier history and access settings.

      ## Fix these in the repository first (2)

      - \`gone.md\` (File not found) \`SUMMARY.md\`
      - \`huge.md\` (Larger than 2 MB)

      ## Edits that will be replaced (1)

      - Intro \`/intro\` (Edited 2026-12-18)

      ## Pages moving to Trash (1)

      - Old \`/old\` (AR, Comments: 3)

      ## New pages (2)

      - Setup \`/setup-2\`
      - Usage \`/usage\`

      ## Changed pages (2)

      - Intro \`/intro\`
      - Limits \`/limits-2\`

      ## Addresses that change (1)

      These pages get another address because theirs, or their parent’s, is in use.

      - Setup \`/setup\` → \`/setup-2\`

      ## Redirects (2)

      - \`/a\` → \`/b\`
      - \`/x\` → \`/y\` (Not added: over the limit of 100)

      ## Images to check (1)

      - \`https://cdn.example.com/a.png\` (On another site, not checked) \`intro.md\`

      ## Broken links (2)

      - \`./nowhere.md\` \`intro.md\`
      - \`/setup-2#install\` (Heading not found on that page) \`intro.md\`

      ## Content that changes (2)

      - \`updates\` (Block removed, its text is kept) \`intro.md\`
      - \`parts/loop.md\` (Left out where it includes itself) \`intro.md\`

      ## Not imported (2)

      - \`notes.md\` (Not in the table of contents)
      - \`.gitbook.yaml\` (Settings that are not valid are ignored)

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
