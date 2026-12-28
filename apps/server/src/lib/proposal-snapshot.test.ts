import { PAGE_DIFF_MAX_BYTES } from '@nibleaf/shared/page-history';
import type { SiteSnapshot, SnapshotPage } from '@nibleaf/shared/site';
import { describe, expect, it } from 'vitest';
import { carriesChange, livePage, mergeProposal, proposalBase, proposalSnapshot, publishedText, variableLines } from './proposal-snapshot';
import { reviewedSnapshotDigest } from './reviewed-snapshot';

const page = (id: string, content: string, extra: Partial<SnapshotPage> = {}): SnapshotPage => ({
  id,
  parentId: null,
  versionId: 'main',
  updatedAt: '2026-01-01T00:00:00.000Z',
  languageCode: 'en',
  kind: 'PAGE',
  title: `Title ${id}`,
  slug: id,
  path: id,
  icon: null,
  description: null,
  content,
  config: null,
  translationKey: null,
  position: 0,
  hidden: false,
  ...extra,
});

const live = (): SiteSnapshot => ({
  project: {
    id: 'site',
    name: 'Docs',
    slug: 'docs',
    description: null,
    icon: null,
    config: { variables: [{ key: 'version', value: '2.0' }], theme: 'live' },
    languages: [],
    versions: [],
  } as SiteSnapshot['project'],
  pages: [page('a', 'Install 2.0', { imageDimensions: { '/x.png': { width: 1, height: 1 } } }), page('b', 'Other'), page('g', '', { kind: 'GROUP' })],
  openapi: null,
  generatedAt: '2026-01-01T00:00:00.000Z',
});

describe('proposalSnapshot', () => {
  it('changes the text of one page and nothing else', () => {
    const before = live();
    const next = proposalSnapshot(
      before,
      'a',
      { title: 'New', description: 'For {{version}}', content: 'Use {{ version }}' },
      '2026-02-02T00:00:00.000Z',
    );
    expect(next.project).toEqual(before.project);
    expect(next.pages.slice(1)).toEqual(before.pages.slice(1));
    const { imageDimensions: _measuredAgain, ...rest } = before.pages[0] as SnapshotPage;
    expect(next.pages[0]).toEqual({
      ...rest,
      title: 'New',
      description: 'For 2.0',
      content: 'Use 2.0',
      updatedAt: '2026-02-02T00:00:00.000Z',
    });
    expect(before).toEqual(live());
  });

  it('gives the same digest whenever it is built, and another one for other text', () => {
    const text = { title: 'New', description: null, content: 'x' };
    const first = reviewedSnapshotDigest(proposalSnapshot(live(), 'a', text, '2026-02-02T00:00:00.000Z'));
    expect(reviewedSnapshotDigest(proposalSnapshot(live(), 'a', text, '2026-03-03T00:00:00.000Z'))).toBe(first);
    expect(reviewedSnapshotDigest(proposalSnapshot(live(), 'a', { ...text, content: 'y' }, '2026-02-02T00:00:00.000Z'))).not.toBe(first);
  });

  it('finds published pages only, never a group', () => {
    expect(livePage(live(), 'a')?.id).toBe('a');
    expect(livePage(live(), 'g')).toBeNull();
    expect(livePage(live(), 'missing')).toBeNull();
  });
});

describe('proposalBase', () => {
  const published = live().pages[0] as SnapshotPage;

  it('keeps the variables of a draft that publishes exactly what is live', () => {
    const draft = { title: 'Title a', description: '', content: 'Install {{version}}' };
    expect(proposalBase(live(), published, draft)).toEqual(draft);
    expect(publishedText(live(), draft).content).toBe('Install 2.0');
  });

  it('never shows an unpublished edit, not even in one field', () => {
    for (const draft of [
      { title: 'Title a', description: null, content: 'Install {{version}}. Secret plan' },
      { title: 'Secret title', description: null, content: 'Install {{version}}' },
      { title: 'Title a', description: 'Secret', content: 'Install {{version}}' },
    ]) {
      expect(proposalBase(live(), published, draft)).toEqual({ title: 'Title a', description: null, content: 'Install 2.0' });
    }
  });
});

describe('carriesChange', () => {
  const base = { title: 'Title a', description: null, content: 'Install {{version}}\n\nOpen teh app' };
  const proposed = { ...base, content: 'Install {{version}}\n\nOpen the app' };
  const carries = (extra: Partial<SnapshotPage>) => carriesChange(live(), page('a', 'Install 2.0\n\nOpen the app', extra), base, proposed);

  it('requires the changed fields and rejects an unchanged original beside a copied correction on a large page', () => {
    const extra = 'x'.repeat(PAGE_DIFF_MAX_BYTES);
    const original = 'Install 2.0\n\nOpen teh app';
    const fixed = 'Install 2.0\n\nOpen the app';
    expect(carries({ content: `${extra}\n${fixed}` })).toBe(true);
    expect(carries({ content: `${original}\n${extra}\n${fixed}` })).toBe(false);
    expect(carries({ content: `${fixed} later\n${extra}` })).toBe(false);
    const large = page('a', `${fixed}\n${extra}`);
    expect(carriesChange(live(), large, base, { ...proposed, description: 'Added' })).toBe(false);
    expect(carriesChange(live(), large, base, { ...proposed, title: 'New' })).toBe(false);
    expect(carriesChange(live(), { ...large, title: 'New' }, base, { ...base, title: 'New' })).toBe(true);
  });

  it('finds the change in the live page, also beside later edits', () => {
    expect(carries({})).toBe(true);
    expect(carries({ title: 'Renamed later', content: 'Install 2.0 today\n\nOpen the app' })).toBe(true);
    expect(carries({ content: 'Install 2.0\n\nOpen teh app' })).toBe(false);
    expect(carries({ content: 'Install 2.0\n\nLaunch the app' })).toBe(false);
  });
});

describe('variableLines', () => {
  const base = { title: 'About 2.0', description: null, content: 'Use {{version}}\n\nRelease 2.0\n\nEnd' };

  it('shows the lines as written where a variable was added, removed or swapped, and nothing else', () => {
    expect(variableLines(live(), base, { ...base, content: base.content.replace('End', 'The end of {{unknown}}') })).toEqual([]);
    expect(variableLines(live(), base, { ...base, title: 'About {{version}}', content: 'Use 2.0\nToday\n\nRelease {{ version }}\n\nEnd' })).toEqual([
      { type: 'removed', text: 'About 2.0', oldLine: null, newLine: null },
      { type: 'added', text: 'About {{version}}', oldLine: null, newLine: null },
      { type: 'removed', text: 'Use {{version}}', oldLine: 1, newLine: null },
      { type: 'added', text: 'Use 2.0', oldLine: null, newLine: 1 },
      { type: 'added', text: 'Today', oldLine: null, newLine: 2 },
      { type: 'removed', text: 'Release 2.0', oldLine: 3, newLine: null },
      { type: 'added', text: 'Release {{ version }}', oldLine: null, newLine: 4 },
    ]);
  });

  it('shows a variable that moved, within a line or to another line of the same change', () => {
    const shown = (before: Partial<typeof base>, after: Partial<typeof base>) =>
      variableLines(live(), { ...base, ...before }, { ...base, ...before, ...after }).map(({ type, text }) => [type, text]);
    expect(shown({ content: '{{version}} is fast.' }, { content: '2.0 is fast.\nBuy {{version}}.' })).toEqual([
      ['removed', '{{version}} is fast.'],
      ['added', '2.0 is fast.'],
      ['added', 'Buy {{version}}.'],
    ]);
    const moved = [
      ['removed', '{{version}} users, 2.0 USD'],
      ['added', '2.0 users, {{version}} USD'],
    ];
    for (const field of ['title', 'description', 'content'])
      expect(shown({ [field]: '{{version}} users, 2.0 USD' }, { [field]: '2.0 users, {{version}} USD' })).toEqual(moved);
  });
});

describe('mergeProposal', () => {
  const base = { title: 'Title', description: null, content: 'one\ntwo\nthree' };

  it('adds the change to a draft with other edits', () => {
    expect(
      mergeProposal(
        base,
        { title: 'Title', description: 'Draft', content: 'ONE\ntwo\nthree' },
        { ...base, title: 'Fixed', content: 'one\ntwo\nTHREE' },
      ),
    ).toEqual({
      title: 'Fixed',
      description: 'Draft',
      content: 'ONE\ntwo\nTHREE',
    });
  });

  it('refuses when the draft changed the same field or line, or is too large to compare', () => {
    expect(mergeProposal(base, { ...base, title: 'Draft title' }, { ...base, title: 'Fixed' })).toBeNull();
    expect(mergeProposal(base, { ...base, description: 'Draft' }, { ...base, description: 'Fixed' })).toBeNull();
    expect(mergeProposal(base, { ...base, content: 'one\ndraft\nthree' }, { ...base, content: 'one\nfix\nthree' })).toBeNull();
    expect(mergeProposal(base, { ...base, content: 'x'.repeat(PAGE_DIFF_MAX_BYTES + 1) }, { ...base, title: 'Fixed' })).toBeNull();
  });
});
