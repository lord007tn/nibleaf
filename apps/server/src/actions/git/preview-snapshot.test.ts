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
  it('drops hidden pages, links and redirects to them, and keeps the pages under them', () => {
    const result = gitPreviewSnapshot(
      snapshot([page('intro'), page('secret', { hidden: true }), page('child', { parentId: 'secret' }), page('later')]),
      { pageIds: new Set(['intro', 'secret', 'child']), languageCodes: new Set(['en', 'ar']) },
    );
    expect(result.pages.map(({ id, parentId }) => ({ id, parentId }))).toEqual([
      { id: 'intro', parentId: null },
      { id: 'child', parentId: null },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/secret|later/);
  });

  it('drops a language that is off now, but never the default one', () => {
    const result = gitPreviewSnapshot(snapshot([page('intro'), page('arabic', { languageCode: 'ar' })]), {
      pageIds: new Set(['intro', 'arabic']),
      languageCodes: new Set(),
    });
    expect(result.pages.map(({ id }) => id)).toEqual(['intro']);
    expect(result.project.languages.map(({ code }) => code)).toEqual(['en']);
  });

  it('keeps the language prefixes the whole draft gives, also when filtered twice', () => {
    // A hidden page at /ar takes the bare language prefix, as it does on the published site.
    const once = gitPreviewSnapshot(snapshot([page('intro'), page('taken', { path: 'ar', hidden: true })]));
    expect(once.project.languages.map((language) => language.pathPrefix)).toEqual(['en', '~lang/ar']);
    expect(gitPreviewSnapshot(once)).toEqual(once);
  });
});
