import type { SiteSnapshot, SnapshotPage } from '@nibleaf/shared/site';
import { describe, expect, it } from 'vitest';
import { gitPreviewSnapshot } from './preview-snapshot';

const page = (id: string, extra: Partial<SnapshotPage> = {}): SnapshotPage => ({
  id,
  parentId: null,
  versionId: 'v1',
  updatedAt: '2026-11-01T00:00:00.000Z',
  languageCode: 'en',
  kind: 'PAGE',
  title: id,
  slug: id,
  path: id,
  icon: null,
  description: null,
  content: `${id} body`,
  config: null,
  translationKey: null,
  position: 0,
  hidden: false,
  ...extra,
});

const snapshot = (pages: SnapshotPage[]): SiteSnapshot => ({
  project: {
    id: 'docs',
    name: 'Docs',
    slug: 'docs',
    description: null,
    icon: null,
    config: { redirects: [{ from: '/old', to: '/secret' }] },
    languages: [
      { code: 'en', label: 'English', direction: 'LTR', isDefault: true, config: null },
      { code: 'ar', label: 'Arabic', direction: 'RTL', isDefault: false, config: { navbar: { links: [{ label: 'x', href: '/secret' }] } } },
    ],
    versions: [{ id: 'v1', name: 'main', slug: 'main', isDefault: true }],
  },
  pages,
  generatedAt: '2026-11-01T00:00:00.000Z',
});

describe('gitPreviewSnapshot', () => {
  it('only carries folder link flags on the pages a reviewer can see', () => {
    const draft = snapshot([
      page('landing', { folderLinks: true }),
      page('child', { folderLinks: false }),
      page('secret', { folderLinks: true, hidden: true }),
    ]);
    const stored = gitPreviewSnapshot(draft);
    expect(stored.pages.map((row) => row.folderLinks)).toEqual([true, false]);
    const live = gitPreviewSnapshot(stored, { pageIds: new Set(['child']), languageCodes: new Set(['en']), defaultLanguage: 'en' });
    expect(JSON.stringify(live)).not.toMatch(/landing|secret|"folderLinks":true/);
    expect(live.pages).toEqual([page('child', { folderLinks: false })]);
  });

  it('drops hidden pages, links and redirects to them, and keeps the pages under them', () => {
    const result = gitPreviewSnapshot(
      snapshot([page('intro'), page('secret', { hidden: true }), page('child', { parentId: 'secret' }), page('later')]),
      { pageIds: new Set(['intro', 'secret', 'child']), languageCodes: new Set(['en', 'ar']), defaultLanguage: 'en' },
    );
    expect(result.pages.map(({ id, parentId }) => ({ id, parentId }))).toEqual([
      { id: 'intro', parentId: null },
      { id: 'child', parentId: null },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/secret|later/);
  });

  it.each([
    ['the current default', 'fr', 'fr'],
    ['the first language left when the current default is not in the preview', 'de', 'ar'],
  ])('replaces a default language that is off now with %s', (_case, defaultLanguage, expected) => {
    const draft = snapshot(['en', 'ar', 'fr'].map((code) => page(code, { languageCode: code })));
    draft.project.languages.push({ code: 'fr', label: 'French', direction: 'LTR', isDefault: false, config: null });
    const live = { pageIds: new Set(['en', 'ar', 'fr']), languageCodes: new Set(['ar', 'fr', 'de']), defaultLanguage };
    const result = gitPreviewSnapshot(draft, live);
    expect(result.pages.map(({ id }) => id)).toEqual(['ar', 'fr']);
    expect(result.project.languages.filter(({ isDefault }) => isDefault).map(({ code }) => code)).toEqual([expected]);
  });

  it('names no hidden or deleted page in a translation key, and keeps translations paired', () => {
    // A translation made through MCP is keyed by its original's id, and an imported one can be keyed by an address.
    const pages = [
      page('secret', { hidden: true, translationKey: 'secret' }),
      page('visible-ar', { languageCode: 'ar', translationKey: 'secret' }),
      page('intro', { translationKey: 'guides/deleted-page' }),
      page('intro-ar', { languageCode: 'ar', translationKey: 'guides/deleted-page' }),
      page('plain'),
    ];
    const result = gitPreviewSnapshot(snapshot(pages));
    expect(JSON.stringify(result)).not.toMatch(/secret|deleted-page/);
    const key = Object.fromEntries(result.pages.map(({ id, translationKey }) => [id, translationKey]));
    expect(key.intro).toBeTruthy();
    expect(key['intro-ar']).toBe(key.intro);
    expect(key['visible-ar']).not.toBe(key.intro);
    expect(key.plain).toBeNull();
    // The same whether or not the hidden page exists.
    expect(result.pages).toEqual(gitPreviewSnapshot(snapshot(pages.slice(1))).pages);
  });

  it('keeps the configured language labels when another language is off', () => {
    const draft = snapshot([page('intro')]);
    draft.project.languages = [
      { code: 'en', label: 'English (US)', direction: 'LTR', isDefault: true, enabled: true, config: null },
      { code: 'ar', label: 'Arabic docs', direction: 'RTL', isDefault: false, enabled: true, config: null },
      { code: 'fr', label: 'French', direction: 'LTR', isDefault: false, enabled: false, config: null },
    ];
    expect(gitPreviewSnapshot(draft).project.languages.map(({ label }) => label)).toEqual(['English (US)', 'Arabic docs']);
  });

  it('keeps the language prefixes the whole draft gives, also when filtered twice', () => {
    // A hidden page at /ar takes the bare language prefix, as it does on the published site.
    const once = gitPreviewSnapshot(snapshot([page('intro'), page('taken', { path: 'ar', hidden: true })]));
    expect(once.project.languages.map((language) => language.pathPrefix)).toEqual(['en', '~lang/ar']);
    expect(gitPreviewSnapshot(once)).toEqual(once);
  });
});
