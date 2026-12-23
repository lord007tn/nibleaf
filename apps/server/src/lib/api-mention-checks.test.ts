import type { StoredApiChanges } from '@nibleaf/shared/openapi-changes';
import type { SiteSnapshot, SnapshotPage } from '@nibleaf/shared/site';
import { describe, expect, it } from 'vitest';
import { collectApiMentionChecks, mentionKey } from './api-mention-checks';

let sequence = 0;
const page = (content: string, overrides: Partial<SnapshotPage> = {}): SnapshotPage => {
  sequence += 1;
  return {
    id: `page-${sequence}`,
    parentId: null,
    versionId: 'v1',
    updatedAt: '2026-12-01T00:00:00.000Z',
    languageCode: 'en',
    kind: 'PAGE',
    title: `Page ${sequence}`,
    slug: `page-${sequence}`,
    path: `page-${sequence}`,
    icon: null,
    description: null,
    content,
    config: null,
    translationKey: null,
    position: sequence,
    hidden: false,
    ...overrides,
  };
};
const language = (code: string, rest: { isDefault?: boolean; enabled?: boolean } = {}) => ({
  code,
  label: code,
  direction: code === 'ar' ? ('RTL' as const) : ('LTR' as const),
  isDefault: false,
  config: null,
  ...rest,
});
const snapshot = (pages: SnapshotPage[]): SiteSnapshot => ({
  project: {
    id: 'site',
    name: 'Docs',
    slug: 'docs',
    description: null,
    icon: null,
    config: null,
    languages: [language('en', { isDefault: true }), language('ar'), language('fr', { enabled: false })],
    versions: [
      { id: 'v1', name: 'Latest', slug: 'latest', isDefault: true },
      { id: 'v0', name: 'Old', slug: 'old', isDefault: false },
    ],
  },
  pages,
  generatedAt: '2026-12-01T00:00:00.000Z',
});
const stored = (...names: string[]): StoredApiChanges => ({
  version: 1,
  contentHash: `hash of ${names.join()}`,
  changes: names.map((name) => ({ key: `key-${name}`, change: 'removed', kind: 'name', name })),
  livePaths: [],
  basePaths: [],
  hosts: [],
});
const none = new Set<string>();

describe('API mention checks', () => {
  it('warns about pages in every published language, with the text to find', () => {
    const pages = [page('Send `charge_id`.'), page('أرسل الـcharge_id مع الطلب', { languageCode: 'ar' }), page('Nothing here.')];
    const { checks } = collectApiMentionChecks(snapshot(pages), stored('charge_id'), none);
    expect(checks).toMatchObject([
      { code: 'api-mention', severity: 'warning', languageCode: 'en', detail: 'charge_id', apiChange: { name: 'charge_id', change: 'removed' } },
      { code: 'api-mention', severity: 'warning', languageCode: 'ar', detail: 'charge_id' },
    ]);
  });

  it('leaves out hidden pages, groups, disabled languages and older versions', () => {
    const pages = [
      page('charge_id', { hidden: true }),
      page('charge_id', { kind: 'GROUP' }),
      page('charge_id', { languageCode: 'fr' }),
      page('charge_id', { versionId: 'v0' }),
    ];
    expect(collectApiMentionChecks(snapshot(pages), stored('charge_id'), none)).toEqual({ checks: [], intentional: [] });
  });

  it('lists a mention marked as intentional apart, on its page and for its change only', () => {
    const [first, second] = [page('charge_id and order_id'), page('charge_id')];
    const result = collectApiMentionChecks(
      snapshot([first, second]),
      stored('charge_id', 'order_id'),
      new Set([mentionKey(first.id, 'key-charge_id'), mentionKey('gone', 'key-charge_id')]),
    );
    expect(result.checks.map(({ pageId, detail }) => [pageId, detail])).toEqual([
      [first.id, 'order_id'],
      [second.id, 'charge_id'],
    ]);
    expect(result.intentional).toMatchObject([{ code: 'api-mention', pageId: first.id, detail: 'charge_id', apiChange: { key: 'key-charge_id' } }]);
  });

  it('reads an edited page again, and a new change list', () => {
    const edited = page('charge_id');
    expect(collectApiMentionChecks(snapshot([edited]), stored('charge_id'), none).checks).toHaveLength(1);
    expect(collectApiMentionChecks(snapshot([edited]), stored('order_id'), none).checks).toHaveLength(0);
    expect(collectApiMentionChecks(snapshot([{ ...edited, content: 'payment_id' }]), stored('charge_id'), none).checks).toHaveLength(0);
  });

  it('lists at most 10 mentions of a page and 200 of a site', () => {
    const names = Array.from({ length: 12 }, (_, index) => `field_${index}`);
    const pages = Array.from({ length: 30 }, (_, index) => page(`${names.join(' ')} ${index}`));
    const { checks } = collectApiMentionChecks(snapshot(pages), stored(...names), none);
    expect(checks).toHaveLength(200);
    expect(checks.filter(({ pageId }) => pageId === pages[0]?.id)).toHaveLength(10);
  });

  it('lists every marked mention of a page, up to 200 of a site, beside the ones to review', () => {
    const names = Array.from({ length: 12 }, (_, index) => `marked_${index}`);
    const pages = Array.from({ length: 20 }, (_, index) => page(`${names.join(' ')} open_name ${index}`));
    const marked = new Set(pages.flatMap(({ id }) => names.map((name) => mentionKey(id, `key-${name}`))));
    const { checks, intentional } = collectApiMentionChecks(snapshot(pages), stored(...names, 'open_name'), marked);
    expect(intentional.filter(({ pageId }) => pageId === pages[0]?.id)).toHaveLength(12);
    expect(intentional).toHaveLength(200);
    expect(checks.map(({ detail }) => detail)).toEqual(pages.map(() => 'open_name'));
  });

  it('reads a very large site over several answers', () => {
    const filler = 'word '.repeat(2_200_000);
    const pages = [page(`${filler} a`), page(`${filler} b`), page('late_name')];
    const changes = stored('late_name');
    expect(collectApiMentionChecks(snapshot(pages), changes, none).checks).toHaveLength(0);
    expect(collectApiMentionChecks(snapshot(pages), changes, none).checks).toHaveLength(1);
  });
});
