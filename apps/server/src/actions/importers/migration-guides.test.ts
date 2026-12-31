import { readdirSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import type { ImportRehearsal } from '@nibleaf/shared/import-rehearsal';
import { findBrokenInternalLinks } from '@nibleaf/shared/publish-checks';
import { buildSnapshot } from '@nibleaf/shared/site';
import { resolveSitePage } from '@nibleaf/shared/site-route';
import type { GitbookImportBody } from '@nibleaf/validators';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * What a GitBook space and a ReadMe export become in Nibleaf: the evidence for
 * docs/product/migrate-from-gitbook.mdx and docs/product/migrate-from-readme.mdx.
 * Both guides use the GitBook import. GitHub, the database and image storage are
 * replaced; reading the space, converting, linking and creating pages are the
 * real ones, as is the preview. apps/app/src/components/migration-pages.test.tsx
 * shows the same pages to a reader. Change the guides when an expectation here changes.
 */

const mem = vi.hoisted(() => ({
  files: new Map<string, string>(),
  rows: [] as Array<Record<string, unknown>>,
  config: null as unknown,
}));

vi.mock('@nibleaf/database', () => ({
  prisma: {
    page: { findMany: async ({ where }: { where: { id?: unknown; OR?: unknown } }) => (where.id || where.OR ? [] : mem.rows) },
    language: {
      findUniqueOrThrow: async () => ({ code: 'en' }),
      findMany: async () => [{ id: 'lang-en', code: 'en', enabled: true }],
    },
    pageRevisionState: { findMany: async () => [] },
  },
  Prisma: { DbNull: null, JsonNull: null },
}));
vi.mock('../branches', () => ({ getDefaultBranch: async () => ({ id: 'main' }), captureImportDraft: async () => 'd'.repeat(64) }));
vi.mock('../languages', () => ({ getDefaultLanguage: async () => ({ id: 'lang-en' }) }));
vi.mock('../projects', () => ({ assertProjectInOrg: async () => ({ id: 'project', config: mem.config }) }));
vi.mock('../assets', () => ({
  // Every image the import finds is already stored, so nothing is downloaded.
  findImportedAsset: async (_project: string, _id: string, filename: string) => ({
    url: `https://images.nibleaf.example/${encodeURIComponent(filename).replaceAll('(', '%28').replaceAll(')', '%29')}`,
  }),
  storeAsset: async () => {
    throw new Error('No image is stored in these tests.');
  },
}));
vi.mock('./github', () => ({
  getGitHubDefaultBranch: async () => 'main',
  getGitHubSnapshot: async () => ({ revision: 'a'.repeat(40), files: [...mem.files.keys()].map((path) => ({ path, type: 'blob' })) }),
  getGitHubTextFile: async (_owner: string, _name: string, _revision: string, path: string) => mem.files.get(path) ?? null,
  githubRawUrl: (owner: string, name: string, revision: string, path: string) =>
    `https://raw.githubusercontent.com/${owner}/${name}/${revision}/${path.split('/').map(encodeURIComponent).join('/')}`,
}));

import { RehearsalAssetMigrator } from './ghost-assets';
import { buildGitBookPages, loadGitBookSpace } from './gitbook';
import { GitBookImportBudget } from './gitbook-budget';
import { rehearseGitBookImport } from './gitbook-rehearsal';
import { createRehearsalStore, type RehearsalRow } from './import-store';
import { emptySummary } from './types';

const readFixture = (name: string): Map<string, string> => {
  const root = resolve(import.meta.dirname, 'fixtures', name);
  return new Map(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const file = resolve(entry.parentPath, entry.name);
        return [relative(root, file).replaceAll('\\', '/'), readFileSync(file, 'utf8').replaceAll('\r\n', '\n')] as const;
      }),
  );
};
const input = (fields: Partial<GitbookImportBody> = {}): GitbookImportBody => ({ repo: 'acme/docs', ...fields });
const preview = (fields?: Partial<GitbookImportBody>): Promise<ImportRehearsal> =>
  rehearseGitBookImport({ organizationId: 'org', projectId: 'project', input: input(fields) });
const importPages = async (fields: Partial<GitbookImportBody> = {}, draft: RehearsalRow[] = []) => {
  const summary = emptySummary();
  const budget = new GitBookImportBudget();
  const space = await loadGitBookSpace(input(fields), budget, summary);
  const store = createRehearsalStore(draft);
  await buildGitBookPages(space, {
    target: { projectId: 'project', branchId: 'main', languageId: 'lang-en' },
    store,
    assets: new RehearsalAssetMigrator('project', 'gitbook'),
    base: { languageCode: 'en' },
    input: input(fields),
    budget,
    summary,
  });
  return { summary, pages: [...store.pages.values()] };
};
type Imported = Awaited<ReturnType<typeof importPages>>;
const at = ({ pages }: Pick<Imported, 'pages'>, path: string) => {
  const page = pages.find((row) => row.path === path);
  if (!page) throw new Error(`No page at ${path}. There are: ${pages.map((row) => row.path)}`);
  return page;
};
const outline = ({ pages }: Imported) => pages.map((row) => `${row.kind} ${row.path}`);
const heading = (page: RehearsalRow) => (page.config as { category?: string } | null)?.category;
/** The imported pages as the next publish would freeze them. */
const published = ({ pages }: Pick<Imported, 'pages'>) =>
  buildSnapshot(
    {
      id: 'project',
      name: 'Acme Relay',
      slug: 'acme',
      description: null,
      icon: null,
      config: null,
      languages: [{ id: 'lang-en', code: 'en', label: 'English', direction: 'LTR', isDefault: true, enabled: true, position: 0 }],
      branches: [{ id: 'main', name: 'Main', slug: 'main', isDefault: true }],
    } as unknown as Parameters<typeof buildSnapshot>[0],
    pages.map((page) => ({
      ...page,
      languageId: 'lang-en',
      languageCode: 'en',
      branchId: 'main',
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T00:00:00.000Z',
    })) as unknown as Parameters<typeof buildSnapshot>[1],
    '2026-12-29T00:00:00.000Z',
  );
/** What the publish dialog lists under Broken links. */
const brokenLinks = (result: Imported) =>
  findBrokenInternalLinks(published(result))
    .map((link) => `${link.page.path} -> ${link.href}`)
    .sort();
const files = (contents: Record<string, string>) => {
  mem.files = new Map(Object.entries(contents));
};

beforeEach(() => {
  mem.rows = [];
  mem.config = null;
});

describe('a GitBook space', () => {
  beforeEach(() => {
    mem.files = readFixture('gitbook-space');
  });

  it('keeps pages, nesting and order, and leaves the name of a page group out of the address', async () => {
    const result = await importPages();
    // GitBook serves these at /getting-started/install, /guides/webhooks/retries and so on. Defect #1139: update the guide when this is fixed.
    expect(outline(result)).toEqual([
      'PAGE welcome',
      'PAGE install',
      'PAGE configure',
      'PAGE webhooks',
      'PAGE webhooks/retries',
      'PAGE beta',
      'PAGE errors',
    ]);
    // The preview shows the new addresses and does not say that they changed.
    expect((await preview()).pages.every(({ path, plannedPath }) => path === plannedPath)).toBe(true);
  });

  it('turns page groups into sidebar headings, with the icon name as text and no end at a separator', async () => {
    // Defect #1143: update the guide when this is fixed.
    const result = await importPages();
    expect(result.pages.map((page) => [page.path, heading(page)])).toEqual([
      ['welcome', undefined],
      ['install', 'Getting started'],
      ['configure', 'Getting started'],
      ['webhooks', ':book: Guides'],
      ['webhooks/retries', undefined],
      ['beta', ':book: Guides'],
      ['errors', ':book: Guides'],
    ]);
  });

  it('keeps an address when the page group is written as a page', async () => {
    files({
      'SUMMARY.md': '* [Getting started](getting-started/README.md)\n  * [Install](getting-started/install.md)\n',
      'getting-started/README.md': '# Getting started\n',
      'getting-started/install.md': '# Install\n',
    });
    expect(outline(await importPages())).toEqual(['PAGE getting-started', 'PAGE getting-started/install']);
  });

  it('applies redirects from .gitbook.yaml, also from the address GitBook gave a page', async () => {
    mem.files.set('.gitbook.yaml', 'redirects:\n  getting-started/install: getting-started/install.md\n  removed: guides/removed.md\n');
    expect((await preview()).redirects).toEqual([
      { from: 'removed', to: 'guides/removed.md', status: 'no_destination' },
      { from: '/getting-started/install', to: '/install', status: 'applied' },
    ]);
    mem.config = { redirects: [{ from: '/a', to: '/b' }] };
    expect((await preview()).redirects.at(-1)?.status).toBe('kept_existing');
    mem.config = null;
    const rules = Array.from({ length: 101 }, (_, index) => `  old/${index}: getting-started/install.md`);
    mem.files.set('.gitbook.yaml', `redirects:\n${rules.join('\n')}\n`);
    const { redirects } = await preview();
    expect(redirects.filter(({ status }) => status === 'applied')).toHaveLength(100);
    expect(redirects.at(-1)?.status).toBe('over_limit');
  });

  it('keeps titles, sidebar titles, descriptions, known icons, hidden pages and page width', async () => {
    const result = await importPages();
    expect(at(result, 'welcome')).toMatchObject({
      title: 'Welcome',
      description: 'Send events from your app to any service.',
      // Nibleaf has no icon called hand-wave.
      icon: null,
      // GitBook hides its page list here. Nibleaf hides "On this page" instead (defect #1144).
      config: { mode: 'wide', hideToc: true },
    });
    expect(at(result, 'install')).toMatchObject({ title: 'Install the Acme Relay agent', config: { sidebarTitle: 'Install the agent' } });
    expect(at(result, 'configure').config).toMatchObject({ sidebarTitle: 'Settings' });
    expect(at(result, 'webhooks/retries').hidden).toBe(true);
    files({ 'README.md': `---\nicon: rocket\ndescription: ${'d'.repeat(501)}\n---\n# ${'t'.repeat(201)}\n` });
    expect((await importPages()).pages[0]).toMatchObject({ icon: 'rocket', title: 't'.repeat(200), description: 'd'.repeat(500) });
  });

  it('cuts the names of page groups at 80 characters and sidebar titles at 120', async () => {
    files({ 'SUMMARY.md': `## ${'g'.repeat(81)}\n\n* [${'s'.repeat(121)}](a.md)\n`, 'a.md': '# A\n' });
    expect((await importPages()).pages[0]?.config).toMatchObject({ category: 'g'.repeat(80), sidebarTitle: 's'.repeat(120) });
  });

  it('keeps only plain text in cards and buttons, and drops API schemas', async () => {
    files({
      'README.md': [
        '# Home',
        '<table data-view="cards"><thead><tr><th></th><th></th></tr></thead><tbody><tr><td>Install</td><td>Run <strong>it</strong> or <a href="a.md">read more</a>.</td></tr></tbody></table>',
        '<a href="https://example.com" class="button primary">Get <em>started</em></a>',
        '{% openapi-schemas spec="relay" schemas="Event" %}\n[Event](https://api.example.com/openapi.json)\n{% endopenapi-schemas %}',
      ].join('\n\n'),
    });
    const content = (await importPages()).pages[0]?.content;
    expect(content).toContain('Run it or read more.');
    expect(content).toContain('>Get started</Button>');
    expect(content).not.toMatch(/Event|openapi/);
  });

  it('refuses the import while SUMMARY.md lists a page that has no file', async () => {
    mem.files.delete('guides/beta.md');
    const report = await preview();
    expect(report.importable).toBe(false);
    expect(report.blockers).toEqual([{ kind: 'page', path: 'guides/beta.md', from: 'SUMMARY.md' }]);
    await expect(importPages()).rejects.toMatchObject({ code: 'import:incomplete' });
  });

  it('leaves covers and tags out of pages and names the affected files', async () => {
    const { pages, summary } = await importPages();
    for (const lost of ['cover', 'tags']) expect(JSON.stringify(pages).toLowerCase()).not.toContain(lost);
    expect(summary.warnings).toContainEqual(expect.stringMatching(/Covers, tags.*2.*README.md, getting-started\/install.md/));
  });

  it('hides a page that GitBook shows only to some visitors, so its address does not open, and names it', async () => {
    const result = await importPages();
    expect(at(result, 'beta')).toMatchObject({ hidden: true, content: 'Only for beta customers.' });
    const site = published(result);
    expect(resolveSitePage(site, 'errors')?.page.path).toBe('errors');
    expect(resolveSitePage(site, 'beta')).toBeNull();
    const report = await preview();
    expect(report.blocks).toContainEqual({ page: 'guides/beta.md', kind: 'page_condition' });
    expect(result.summary.warnings.filter((warning) => /some visitors/.test(warning) && warning.includes('guides/beta.md'))).toHaveLength(1);
    // The condition itself comes from the source and is not repeated.
    expect(JSON.stringify([result.summary, report])).not.toContain('visitor.claims');
  });

  it('keeps pages that GitBook keeps out of search out of search, and names them', async () => {
    mem.files.set('reference/errors.md', '---\nnoRobotsIndex: true\n---\n# Errors\n');
    const result = await importPages();
    for (const path of ['beta', 'errors']) expect(at(result, path).config).toMatchObject({ seo: { noindex: true } });
    expect(at(result, 'errors').hidden).toBe(false);
    const report = await preview();
    expect(report.blocks.filter(({ kind }) => (kind as string) === 'no_index').map(({ page }) => page)).toEqual([
      'guides/beta.md',
      'reference/errors.md',
    ]);
    expect(result.summary.warnings.filter((warning) => warning.includes('Hide from search engines'))).toEqual([
      expect.stringContaining('guides/beta.md, reference/errors.md'),
    ]);
  });

  it('omits conditions before reading titles or expanding includes and counts nested blocks', async () => {
    files({
      'README.md': '# Home {% if a %}SECRET\n{% include "missing.md" %}{% if b %}SECRET{% endif %}{% endif %}\nPublic',
      'next.md': '# Next\n{% include ".gitbook/includes/part.md" %}',
      '.gitbook/includes/part.md': '{% if c %}SECRET{% else %}SECRET{% endif %}',
    });
    const report = await preview();
    const result = await importPages();
    expect(JSON.stringify([report, result])).not.toContain('SECRET');
    expect(result.pages.some(({ content }) => content.includes('Public'))).toBe(true);
    expect(result.summary.warnings.filter((line) => /conditional/i.test(line))).toEqual([expect.stringMatching(/3.*README.md.*next.md/)]);
    expect(report.blocks).toEqual([
      { kind: 'condition', count: 2, page: 'README.md' },
      { kind: 'condition', count: 1, page: 'next.md' },
    ]);
  });

  it.each([
    ['metadata', '---\nsearchKeywords: [one]\n---\n# Page', /covers/i],
    ['variables', '<code class="expression">space.vars.version</code>', /variable/i],
    ['images', '<picture><source media="(prefers-color-scheme: dark)" srcset="b.png"><img src="a.png"></picture>', /dark/i],
  ] as const)('reports %s once in the result and preview', async (kind, source, label) => {
    files({ 'one.md': source, 'two.md': source });
    const warnings = (await importPages()).summary.warnings.filter((line) => label.test(line));
    expect(warnings).toEqual([expect.stringMatching(/2.*one.md.*two.md/)]);
    expect((await preview()).blocks).toEqual([
      { kind, count: 1, page: 'one.md' },
      { kind, count: 1, page: 'two.md' },
    ]);
  });

  it('limits examples to three files and ignores examples inside fences', async () => {
    const body = '{% if a %}Secret{% endif %}';
    files({ 'a.md': body, 'b.md': body, 'c.md': body, 'd.md': body, 'example.md': `~~~md\n${body}\n~~~` });
    expect((await preview()).blocks.map(({ page }) => page)).toEqual(['a.md', 'b.md', 'c.md', 'd.md']);
    expect((await importPages()).summary.warnings.filter((line) => /conditional/i.test(line))).toEqual([
      expect.stringMatching(/4.*a.md, b.md, c.md and 1 more/),
    ]);
  });

  it('keeps ordinary variables visible alongside prose about visitors', async () => {
    files({
      'a.md':
        'A visitor sees <code class="expression">space.vars.version</code> and <code class="expression" title="Visitor count">space.vars.total</code>',
    });
    const result = await importPages();
    expect(at(result, 'a').hidden).toBeFalsy();
    expect((await preview()).blocks).toEqual([{ kind: 'variables', page: 'a.md', count: 1 }]);
  });

  it.each(['Public', '<code class="expression">space.vars.more</code>'])(
    'reports variables in a page title once per page with body %s',
    async (body) => {
      files({ 'a.md': `# Version <code class="expression">space.vars.version</code>\n\n${body}` });
      const result = await importPages();
      expect(at(result, 'a').title).toBe('Version space.vars.version');
      expect(result.summary.warnings.filter((line) => /variables/i.test(line))).toEqual([expect.stringMatching(/\(1\).*a.md/)]);
      expect((await preview()).blocks).toEqual([{ kind: 'variables', page: 'a.md', count: 1 }]);
    },
  );

  it('omits encoded visitor expressions before lifting the title', async () => {
    files({ 'a.md': '# Version <code class="expression">vis&#105;tor.claims ? "PRIVATE" : ""</code>\n\nPublic' });
    const result = await importPages();
    expect(at(result, 'a').title).toBe('Version');
    expect((await preview()).blocks).toEqual([{ kind: 'condition', page: 'a.md', count: 1 }]);
  });

  it('checks unresolved title conditions before removing markup', async () => {
    files({ 'a.md': '# Version &lt;code class="expression"&gt;visitor.claims&lt;/code&gt;\n\nPublic' });
    expect(at(await importPages(), 'a').hidden).toBe(true);
    expect((await preview()).blocks).toContainEqual({ kind: 'unreadable_condition', page: 'a.md' });
  });

  it('counts visitor expressions and preserves ordinary variables', async () => {
    files({
      'one.md': '<code class="expression">visitor.claims.pro ? "SECRET" : ""</code>',
      'two.md': '<code class="expression">space.vars.version</code>',
    });
    const result = await importPages();
    expect(JSON.stringify(result)).not.toContain('SECRET');
    expect(result.summary.warnings).toContainEqual(expect.stringMatching(/conditional blocks.*expressions.*\(1\).*one.md/i));
    expect((await preview()).blocks).toEqual([
      { page: 'one.md', kind: 'condition', count: 1 },
      { page: 'two.md', kind: 'variables', count: 1 },
    ]);
  });

  it('names every unfinished condition and the page using an unfinished include', async () => {
    const body = '{% if a %}SECRET';
    files({
      'a.md': body,
      'b.md': body,
      'c.md': body,
      'd.md': '{% if a }SECRET{% endif %}',
      'e.md': '{% include ".gitbook/includes/x.md" %}\nPublic',
      '.gitbook/includes/x.md': body,
    });
    const result = await importPages();
    expect(JSON.stringify(result)).not.toContain('SECRET');
    expect(at(result, 'e').content).toContain('Public');
    const lines = result.summary.warnings.filter((line) => line.includes('never closed'));
    for (const file of ['a.md', 'b.md', 'c.md', 'd.md']) expect(lines).toContainEqual(expect.stringContaining(file));
    expect(lines).toContainEqual(expect.stringMatching(/includes\/x.md.*e.md/));
    expect((await preview()).blocks.filter((b) => b.kind === 'unclosed')).toHaveLength(5);
  });

  it('reports unmatched branch tags and keeps surrounding prose', async () => {
    files({ 'one.md': 'Before {% else %}middle{% endif %} after' });
    const result = await importPages();
    expect(at(result, 'one').content).toMatch(/Before.*middle.*after/);
    expect(result.summary.warnings).toContainEqual(expect.stringMatching(/one.md.*opening/i));
  });

  it('reports a condition found only after expanding a reusable file', async () => {
    files({ 'one.md': '{% include ".gitbook/includes/x.md" %}\nUse `{% if x %}` to start a condition.', '.gitbook/includes/x.md': 'stray `' });
    const result = await importPages();
    expect(result.summary.warnings).toContainEqual(expect.stringMatching(/one.md.*never closed/));
  });

  it('hides the pages under a page with a condition too, and names all of them in one line each', async () => {
    files({
      'SUMMARY.md': '* [Home](README.md)\n* [Beta](beta.md)\n  * [Setup](beta/setup.md)\n    * [Keys](beta/keys.md)\n* [Open](open.md)\n',
      'README.md': '# Home\n',
      'beta.md': '---\nif: visitor.claims.beta == true\n---\n# Beta\n',
      'beta/setup.md': '# Setup\n',
      'beta/keys.md': '# Keys\n',
      'open.md': '# Open\n',
    });
    const result = await importPages();
    expect(result.pages.filter(({ hidden }) => hidden).map(({ path }) => path)).toEqual(['beta', 'beta/setup', 'beta/setup/keys']);
    for (const path of ['beta', 'beta/setup', 'beta/setup/keys']) expect(resolveSitePage(published(result), path)).toBeNull();
    expect((await preview()).blocks).toEqual([
      { page: 'beta.md', kind: 'page_condition' },
      { page: 'beta/setup.md', kind: 'parent_condition' },
      { page: 'beta/keys.md', kind: 'parent_condition' },
    ]);
    expect(result.summary.warnings).toHaveLength(2);
    expect(result.summary.warnings[1]).toContain('beta/setup.md, beta/keys.md');
  });

  it('leaves a page with a condition out of a page that includes it, at any depth, and names both files', async () => {
    files({
      'SUMMARY.md': '* [Home](README.md)\n* [Parent](parent.md)\n  * [Child](child.md)\n* [Nested](nested.md)\n',
      'README.md': '# Home\n\nBefore.\n\n{% include "secret.md" %}\n\nAfter.\n',
      'secret.md': '---\nif: visitor.claims.beta == true\n---\nSECRET TEXT\n',
      'parent.md': '---\nif: visitor.claims.beta == true\n---\n# Parent\n',
      'child.md': '# Child\n\nCHILD TEXT\n',
      'part.md': 'Part.\n\n{% include "secret.md" %}\n\n{% include "child.md" %}\n',
      'nested.md': '# Nested\n\n{% include "part.md" %}\n',
    });
    const result = await importPages();
    for (const { hidden, content } of result.pages) if (!hidden) expect(content).not.toMatch(/SECRET|CHILD/);
    const home = result.pages[0];
    expect(home).toMatchObject({ hidden: false, content: expect.stringMatching(/^Before\.\s+After\.$/) });
    expect(at(result, 'nested')).toMatchObject({ hidden: false, content: 'Part.' });
    const left = (await preview()).blocks.filter(({ kind }) => (kind as string) === 'limited_include');
    expect(left).toEqual([
      { page: 'README.md', kind: 'limited_include', name: 'secret.md' },
      { page: 'nested.md', kind: 'limited_include', name: 'secret.md' },
      { page: 'nested.md', kind: 'limited_include', name: 'child.md' },
    ]);
    expect(result.summary.warnings.filter((warning) => warning.startsWith('Left out'))).toEqual([
      expect.stringContaining('secret.md in README.md, secret.md in nested.md, child.md in nested.md'),
    ]);
  });

  it.each([
    ['listed again under it', '* [Child](child.md)\n* [Parent](parent.md)\n  * [Child](child.md)\n'],
    ['listed again under it with a heading', '* [Child](child.md)\n* [Parent](parent.md)\n  * [Child](child.md#part)\n'],
    ['under the second entry of that page', '* [Parent](parent.md)\n* [Other](other.md)\n* [Parent again](parent.md)\n  * [Child](child.md)\n'],
    ['under a link to another site below it', '* [Parent](parent.md)\n  * [Site](https://example.com)\n    * [Child](child.md)\n'],
  ])('hides a page that is under a page with a condition anywhere: %s', async (_name, summary) => {
    files({
      'SUMMARY.md': `* [Home](README.md)\n${summary}`,
      'README.md': '# Home\n',
      'child.md': '# Child\n',
      'other.md': '# Other\n',
      'parent.md': '---\nif: visitor.claims.beta == true\n---\n# Parent\n',
    });
    const result = await importPages();
    expect(result.pages.find(({ title }) => title === 'Child')?.hidden).toBe(true);
    expect(result.pages.find(({ title }) => title === 'Home')?.hidden).toBe(false);
    expect(result.pages.find(({ title }) => title === 'Other')?.hidden ?? false).toBe(false);
    expect((await preview()).blocks).toContainEqual({ page: 'child.md', kind: 'parent_condition' });
  });

  it.each([
    ['never closed', '---\ntitle: Private\n\nif: visitor.claims.staff\nSECRET'],
    ['a syntax error', '---\n? if\n: visitor.claims.staff\nbroken: [\n---\nSECRET'],
    [
      'with links and images',
      '---\nif: \'![x](private-condition.png)\'\n\n# SECRET title\n\n[a](SECRET-link.md) ![b](https://cdn.example.com/SECRET.png) [c](#SECRET) {% include "SECRET.md" %}',
    ],
  ])('hides a page whose front matter cannot be read, with everything that depends on it, and repeats nothing from it: %s', async (_name, source) => {
    files({
      'SUMMARY.md': '* [Home](README.md)\n* [Listed](private.md)\n  * [Child](child.md)\n',
      'README.md': '# Home\n\nBefore.\n\n{% include "private.md" %}\n\n[There](private.md#part)\n',
      'private.md': source,
      'child.md': '# Child\n',
    });
    const result = await importPages();
    expect(at(result, 'private')).toMatchObject({ title: 'Listed', hidden: true, content: source.slice('---\n'.length) });
    expect(at(result, 'private/child').hidden).toBe(true);
    expect(at(result, 'home')).toMatchObject({ hidden: false, content: expect.not.stringContaining('SECRET') });
    const report = await preview();
    expect(report.importable).toBe(true);
    expect(report.blocks).toEqual([
      { page: 'private.md', kind: 'unreadable_settings' },
      { page: 'child.md', kind: 'parent_condition' },
      { page: 'README.md', kind: 'limited_include', name: 'private.md' },
    ]);
    expect([report.images, report.anchors]).toEqual([[], []]);
    expect(result.summary.warnings.filter((warning) => warning.startsWith('Imported as hidden, because the settings'))).toEqual([
      expect.stringContaining(': private.md. '),
    ]);
    expect(JSON.stringify([report, result.summary])).not.toMatch(/SECRET|visitor\.claims|private-condition/);
  });

  it('does not repeat a file name that could hold a secret in the summary or the rows about hidden pages', async () => {
    files({
      'README.md': '# Home\n\n{% include "key@SECRET.md" %}\n\n[There](key@SECRET.md)\n',
      'key@SECRET.md': '---\nif: visitor.claims.beta\nnoIndex: true\n---\n# Key\n',
      'open.md': '# Open\n',
    });
    const { summary, pages } = await importPages();
    expect(pages.filter(({ hidden }) => hidden)).toHaveLength(1);
    const warnings = summary.warnings.filter((warning) => /^(Imported as hidden|Left out|Turned on|Links lead)/.test(warning));
    expect(warnings).toHaveLength(4);
    for (const warning of warnings) {
      expect(warning).toContain('the file');
      expect(warning).not.toContain('SECRET');
    }
    const { blocks, links } = await preview();
    expect(blocks).toEqual([
      { page: 'the file', kind: 'page_condition' },
      { page: 'README.md', kind: 'limited_include', name: 'the file' },
      { page: 'the file', kind: 'no_index' },
    ]);
    expect(links.map(({ hidden }) => hidden)).toEqual(['the file']);
  });

  it('never cuts a page with a condition from the preview, however much else changes', async () => {
    const operations = Array.from({ length: 2100 }, (_, index) => `{% openapi src="a.yaml" path="/${index}" method="get" %}\nx\n{% endopenapi %}`);
    files({
      'README.md': `# Home\n\n${operations.join('\n\n')}\n`,
      'z.md': '---\nif: visitor.claims.beta\nnoIndex: true\n---\n# Last\n',
    });
    const { blocks, truncated } = await preview();
    expect(blocks.slice(0, 2)).toEqual([
      { page: 'z.md', kind: 'page_condition' },
      { page: 'z.md', kind: 'no_index' },
    ]);
    expect([blocks.length, truncated?.blocks]).toEqual([2000, 2102]);
  });

  it('names the links and redirects that lead to a page it hides, by their files in the repository', async () => {
    files({
      'docs/.gitbook.yaml': 'root: ./\nredirects:\n  old/beta: beta.md\n  old/open: open.md\n',
      'docs/README.md': '# Home\n\n[Beta](beta.md#start?token=abc) and [Open](open.md) and <a href="beta.md">again</a>\n',
      'docs/beta.md': '---\nif: visitor.claims.beta\n---\n# Beta\n\n[Itself](beta.md)\n',
      'docs/open.md': '# Open\n',
    });
    const report = await preview({ path: 'docs' });
    expect(report.links).toEqual([
      { page: 'docs/README.md', reference: 'beta.md#start?token=abc', hidden: 'docs/beta.md' },
      { page: 'docs/README.md', reference: 'beta.md', hidden: 'docs/beta.md' },
    ]);
    expect(report.redirects).toEqual([
      { from: '/old/beta', to: '/beta', status: 'applied', hidden: true },
      { from: '/old/open', to: '/open', status: 'applied' },
    ]);
    const { summary } = await importPages({ path: 'docs' });
    expect(summary.warnings.filter((warning) => warning.startsWith('Links lead'))).toEqual([
      expect.stringContaining(': docs/beta.md in docs/README.md. '),
    ]);
    expect(summary.warnings.filter((warning) => warning.startsWith('Imported as hidden'))).toEqual([expect.stringContaining(': docs/beta.md. ')]);
    expect(JSON.stringify(summary.warnings)).not.toContain('token');
  });

  it('hides a page that is already on the site when GitBook now limits it, and keeps its other search settings', async () => {
    files({ 'README.md': '# Home\n', 'beta.md': '# Beta\n' });
    const first = await importPages();
    at(first, 'beta').config = { seo: { metaTitle: 'Beta program' } };
    mem.files.set('beta.md', '---\nif: visitor.claims.beta\nnoIndex: true\n---\n# Beta\n');
    const second = await importPages({}, first.pages);
    expect(at(second, 'beta')).toMatchObject({ hidden: true, config: { seo: { metaTitle: 'Beta program', noindex: true } } });
    mem.rows = first.pages as unknown as typeof mem.rows;
    expect((await preview()).pages.find(({ source }) => source === 'beta.md')).toMatchObject({ status: 'changed', changes: ['details'] });
  });

  it('converts blocks, images and links, and copies reusable content into the page', async () => {
    const result = await importPages();
    // The reader test shows these files; run with --update after a deliberate change.
    for (const page of result.pages) {
      await expect(`${page.content}\n`).toMatchFileSnapshot(`fixtures/gitbook-space.imported/${page.path.replaceAll('/', '--')}.mdx`);
    }
    expect(at(result, 'install').content).toContain('Write to support with your event ID. See [errors](/errors).');
    expect(at(result, 'install').content).toContain('](https://images.nibleaf.example/dashboard%20%281%29.png)');
    // Defect #1141. Shown as written: the variable's value is in .gitbook/vars.yaml.
    expect(at(result, 'install').content).toContain('<code class="expression">space.vars.version</code>');
    // Defect #1142. Files other than images stay on GitHub, and nothing says so.
    expect(at(result, 'configure').content).toMatch(/title="plans\.csv" href="https:\/\/raw\.githubusercontent\.com\/acme\/docs\//);
    expect(JSON.stringify(result.summary)).not.toContain('plans.csv');
  });

  it('reports what the preview can see', async () => {
    const report = await preview();
    expect(report.importable).toBe(true);
    expect(report.skipped).toEqual([
      { path: 'reference/errors.md#id-429', reason: 'section_link' },
      { path: 'https://status.example.com', reason: 'external' },
      { path: 'reference/unlisted.md', reason: 'not_in_summary' },
    ]);
    expect(report.blocks).toEqual([
      { page: 'guides/beta.md', kind: 'page_condition' },
      { page: 'guides/webhooks/README.md', kind: 'condition', count: 1 },
      { page: 'guides/beta.md', kind: 'no_index' },
      { page: 'README.md', kind: 'metadata', count: 1 },
      { page: 'getting-started/install.md', kind: 'metadata', count: 1 },
      { page: 'getting-started/install.md', kind: 'images', count: 1 },
      { page: 'getting-started/install.md', kind: 'variables', count: 1 },
      { page: 'getting-started/configure.md', kind: 'embed', name: 'https://www.figma.com/file/abc/relay' },
      { page: 'guides/webhooks/README.md', kind: 'openapi', name: 'POST /events' },
      { page: 'guides/webhooks/README.md', kind: 'openapi', name: 'GET /hooks' },
    ]);
    expect(report.links.map(({ reference }) => reference)).toEqual(['missing.md', '/broken/pages/xyz']);
    expect(report.anchors.map(({ fragment }) => fragment)).toEqual(['retry-limits', 'id-429']);
    // Links to another space are only in the import summary.
    expect(JSON.stringify({ ...report, pages: [] })).not.toContain('app.gitbook.com');
    expect((await importPages()).summary.warnings.join()).toContain('https://app.gitbook.com/s/AbC123/billing');
  });

  it('turns full links to the old site into page links when the source site address is given', async () => {
    mem.files.set('reference/errors.md', '# Errors\n\n[Install](https://docs.example.com/getting-started/install)\n');
    expect(at(await importPages({ sourceUrl: 'https://docs.example.com' }), 'errors').content).toBe('[Install](/install)');
    expect(at(await importPages(), 'errors').content).toContain('https://docs.example.com/getting-started/install');
  });

  it('imports one space, and overwrites pages at the same address when a second one follows', async () => {
    files({ 'one/.gitbook.yaml': 'root: ./', 'one/README.md': '# One\n', 'two/.gitbook.yaml': 'root: ./', 'two/README.md': '# Two\n' });
    const first = await importPages();
    expect(first.pages.map(({ title }) => title)).toEqual(['One']);
    const second = await importPages({ path: 'two' }, first.pages);
    expect(second.pages.map(({ title, path }) => [title, path])).toEqual([['Two', first.pages[0]?.path]]);
  });
});

describe('a ReadMe export through the GitBook import', () => {
  it('names pages after their files and sorts them by name without a SUMMARY.md', async () => {
    mem.files = new Map([...readFixture('readme-export')].map(([path, content]) => [path.replace(/index\.md$/, 'README.md'), content]));
    const result = await importPages({ path: 'docs' });
    expect(result.pages.map(({ kind, path, title }) => [kind, path, title])).toEqual([
      ['GROUP', 'getting-started', 'Getting Started'],
      ['PAGE', 'getting-started/install', 'Install'],
      // A # heading at the top of the text becomes the title.
      ['PAGE', 'getting-started/webhooks', 'Set up an endpoint'],
      ['PAGE', 'getting-started/webhooks/retries', 'Retries'],
      ['GROUP', 'guides', 'Guides'],
      ['PAGE', 'guides/internal-notes', 'Internal Notes'],
      ['PAGE', 'guides/limits', 'Limits'],
      ['PAGE', 'guides/status-page', 'Status Page'],
    ]);
  });

  describe('prepared as the guide says', () => {
    let result: Imported;
    beforeEach(async () => {
      mem.files = readFixture('readme-prepared');
      result = await importPages({ path: 'docs' });
    });

    it('keeps titles, order, categories, subpages and descriptions', () => {
      expect(result.pages.map((page) => [page.path, page.title, heading(page), page.hidden])).toEqual([
        ['install', 'Install the agent', 'Getting Started', false],
        ['webhooks', 'Receive webhooks', 'Getting Started', false],
        ['webhooks/retries', 'Retries: how they work', undefined, false],
        ['limits', 'Limits', 'Guides', false],
      ]);
      expect(at(result, 'install')).toMatchObject({ description: 'Run Acme Relay on one machine.', icon: 'rocket' });
      expect(JSON.stringify(result.pages)).not.toMatch(/Install Acme Relay|How to install/);
    });

    it('copies images that ReadMe hosts, and leaves the rest of the text as written', () => {
      const text = JSON.stringify(result.pages);
      expect(text).not.toContain('files.readme.io');
      expect(at(result, 'install').content).toContain('<Image src="https://images.nibleaf.example/1a2b3c-dashboard.png"');
      expect(at(result, 'install').content).toContain('![Settings](https://images.nibleaf.example/4d5e6f-settings.png)');
      expect(at(result, 'limits').content).toContain('<iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"');
      expect(at(result, 'webhooks').content).toContain('<Tab title="Node.js">\nUse the **SDK**.\n</Tab>');
    });

    it('links pages by their new address, which the preview lists as broken and the publish check accepts', async () => {
      // Defect #1145: update the guide when this is fixed.
      expect(brokenLinks(result)).toEqual([]);
      expect((await preview({ path: 'docs' })).links.map(({ reference }) => reference)).toEqual([
        '/webhooks/retries#back-off',
        '/limits',
        '/webhooks/retries',
      ]);
    });

    it('adds the redirects from the old addresses', async () => {
      expect((await preview({ path: 'docs' })).redirects).toEqual([
        { from: '/docs/install', to: '/install', status: 'applied' },
        { from: '/docs/webhooks', to: '/webhooks', status: 'applied' },
        { from: '/docs/retries', to: '/webhooks/retries', status: 'applied' },
        { from: '/docs/limits', to: '/limits', status: 'applied' },
      ]);
    });
  });

  it('imports the first README.md of the folder although SUMMARY.md does not list it', async () => {
    mem.files = readFixture('readme-prepared');
    mem.files.set('docs/README.md', 'Not for customers.\n');
    const result = await importPages({ path: 'docs' });
    expect(result.pages[0]).toMatchObject({ title: 'Introduction', hidden: false, content: 'Not for customers.' });
    expect((await preview({ path: 'docs' })).skipped).toEqual([]);
  });

  it('imports a hidden page that was left in the repository, and keeps it hidden', async () => {
    mem.files = readFixture('readme-prepared');
    const page = readFixture('readme-export').get('docs/Guides/internal-notes.md') ?? '';
    mem.files.set('docs/Guides/internal-notes.md', page);
    expect((await preview({ path: 'docs' })).skipped).toEqual([{ path: 'docs/Guides/internal-notes.md', reason: 'not_in_summary' }]);
    mem.files.set('docs/SUMMARY.md', `${mem.files.get('docs/SUMMARY.md')}* [Internal notes](Guides/internal-notes.md)\n`);
    expect(at(await importPages({ path: 'docs' }), 'internal-notes')).toMatchObject({ hidden: true, content: 'Not for customers.' });
  });

  it('keeps every /docs/ address when all pages are under one page named Docs', async () => {
    mem.files = readFixture('readme-prepared');
    mem.files.set('docs/README.md', '# Docs\n');
    mem.files.set(
      'docs/SUMMARY.md',
      '* [Docs](README.md)\n  * [Install the agent](<Getting Started/install.md>)\n  * [Receive webhooks](<Getting Started/webhooks/README.md>)\n  * [Retries](<Getting Started/webhooks/retries.md>)\n',
    );
    expect(outline(await importPages({ path: 'docs' }))).toEqual(['PAGE docs', 'PAGE docs/install', 'PAGE docs/webhooks', 'PAGE docs/retries']);
  });

  it('leaves doc: links as written, and reports them nowhere', async () => {
    // Defect #1147: update the guide when this is fixed.
    files({ 'README.md': '# Home\n\n[Install](doc:install)\n', 'install.md': '# Install\n' });
    const result = await importPages();
    expect(result.pages[0]?.content).toBe('[Install](doc:install)');
    expect(result.summary.fidelityIssues).toBeUndefined();
    expect(brokenLinks(result)).toEqual([]);
    expect((await preview()).links).toEqual([]);
  });
});

describe('GitBook page visibility and reusable files', () => {
  it.each([
    '&#123;% if x %}text',
    '{&#37; elif x %}text',
    '&#x7B;% endif %}text',
    '<pre><code>{% if x %}text</code></pre>',
    '{% raw %}{% else %}text{% endraw %}',
    '&lt;code class="expression"&gt;visitor.claims ? "text" : ""&lt;/code&gt;',
  ])('hides and names pages with remaining conditions: %s', async (source) => {
    files({ 'a.md': source });
    const result = await importPages();
    expect(at(result, 'a').hidden).toBe(true);
    expect(at(result, 'a').content).toContain('text');
    expect(result.summary.warnings).toContainEqual(expect.stringMatching(/a.md.*condition.*expression.*hidden/i));
    expect((await preview()).blocks).toContainEqual({ kind: 'unreadable_condition', page: 'a.md' });
  });
  it('keeps Markdown condition examples visible', async () => {
    files({ 'a.md': '`{% if x %}`\n\n    {% if y %}\n\n~~~\n{% else %}\n~~~' });
    expect(at(await importPages(), 'a').hidden).toBeFalsy();
  });
  it.each([
    '{% step %}\n## One\n\n    BODY\n{% endstep %}',
    '<details>\n\n    BODY\n</details>',
    '{% column %}\n\n    BODY\n{% endcolumn %}',
    '    BODY',
    '\tBODY',
  ])('expands indented includes and stops for missing files: %s', async (source) => {
    const body = source.replace('BODY', '{% include "inc.md" %}');
    files({ 'a.md': body, 'inc.md': 'Included text' });
    expect(at(await importPages(), 'a').content).toContain('Included text');
    files({ 'a.md': body });
    await expect(importPages()).rejects.toMatchObject({ code: 'import:incomplete' });
  });
});
