import type { LocalizedSearchHit } from '@nibleaf/search';
import { extractHeadings, type SnapshotPage } from '@nibleaf/shared/site';
import { describe, expect, it } from 'vitest';
import { readerCheckResult, readerCheckSide, resolveSection, type SavedReaderCheck } from './reader-check-results';

const page = (id: string, content = '', over: Partial<SnapshotPage> = {}): SnapshotPage =>
  ({ id, kind: 'PAGE', title: `Title of ${id}`, path: id, languageCode: 'en', content, hidden: false, config: null, ...over }) as SnapshotPage;

const hit = (id: string, section?: string): LocalizedSearchHit =>
  ({
    id,
    title: `Title of ${id}`,
    path: id,
    language: 'en',
    ...(section ? { section: { id: section, title: section, path: [section] } } : {}),
  }) as unknown as LocalizedSearchHit;

const others = (count: number) => Array.from({ length: count }, (_, index) => hit(`other-${index}`));
const check = (targets: SavedReaderCheck['targets'], languageCode = 'en'): SavedReaderCheck => ({
  id: 'check',
  question: 'q',
  languageCode,
  targets,
});
const version = (pages: SnapshotPage[], hits: LocalizedSearchHit[], languages = ['en']) => ({ side: readerCheckSide(pages, languages), hits });

const steps = '# Page\n\n## Before\n\n## Install\n\n## After\n';
const install = { pageId: 'a', sectionId: 'install', sectionTitle: 'Install' };

describe('resolveSection', () => {
  const headings = (markdown: string) => extractHeadings(markdown).filter((heading) => heading.depth > 1);
  const live = headings(steps);

  it('keeps a section whose heading is still there', () => {
    expect(resolveSection('install', live, [])).toEqual({ id: 'install', title: 'Install' });
  });

  it('finds a renamed heading between the same neighbours, whichever side the saved id is from', () => {
    const draft = headings(steps.replace('Install', 'Set up'));
    expect(resolveSection('install', draft, live)).toEqual({ id: 'set-up', title: 'Set up' });
    expect(resolveSection('set-up', live, draft)).toEqual({ id: 'install', title: 'Install' });
  });

  it('treats the start and the end of the page as neighbours', () => {
    expect(resolveSection('only', headings('# Page\n\n## Renamed\n'), headings('# Page\n\n## Only\n'))?.id).toBe('renamed');
    expect(resolveSection('after', headings(steps.replace('After', 'Next')), live)?.id).toBe('next');
  });

  it.each([
    ['two new headings', '## Before\n\n## Set up\n\n## Configure\n\n## After\n'],
    ['another depth', '## Before\n\n### Set up\n\n## After\n'],
    ['a moved heading', '## Before\n\n## After\n\n## Set up\n'],
    ['nothing in its place', '## Before\n\n## After\n'],
    ['a renamed neighbour', '## Earlier\n\n## Set up\n\n## After\n'],
  ])('does not guess with %s', (_name, markdown) => {
    expect(resolveSection('install', headings(markdown), live)).toBeNull();
  });

  it('does not take a heading that was already there', () => {
    const before = headings('## A\n\n## Install\n\n## B\n\n## C\n');
    expect(resolveSection('install', headings('## A\n\n## C\n\n## B\n'), before)).toBeNull();
  });
});

describe('readerCheckResult', () => {
  const pages = [page('a', steps), page('b')];
  const landing = (hits: LocalizedSearchHit[], targets: SavedReaderCheck['targets'] = [install]) =>
    readerCheckResult(check(targets), version(pages, hits), null).draft;

  it.each([
    ['at the wanted section', [hit('a', 'install')], 3, 1],
    ['at another section', [hit('a', 'before')], 2, 1],
    ['at the top of the page', [hit('b'), hit('a')], 2, 2],
    ['below the first three', [...others(3), hit('a', 'install')], 1, 4],
    ['nowhere', others(2), 0, null],
  ])('scores a page found %s', (_name, hits, level, rank) => {
    expect(landing(hits)).toMatchObject({ level, rank });
  });

  it('counts any section when none is saved', () => {
    expect(landing([hit('a', 'before')], [{ pageId: 'a' }])).toMatchObject({ level: 3, rank: 1 });
  });

  it('names the first result when no accepted page was found, and nothing when there are none', () => {
    expect(landing(others(2)).lands?.pageId).toBe('other-0');
    expect(landing([]).lands).toBeNull();
  });

  it('takes the best of several accepted pages: the right section before the better position', () => {
    const result = landing([hit('a', 'before'), hit('b')], [install, { pageId: 'b' }]);
    expect(result).toMatchObject({ level: 3, rank: 2, lands: { pageId: 'b' } });
    expect(landing([hit('b'), hit('a', 'install')], [install, { pageId: 'b' }])).toMatchObject({ rank: 1, lands: { pageId: 'b' } });
  });

  it.each([
    ['improved', others(4), [hit('a')]],
    ['improved', [hit('b'), hit('a')], [hit('a')]],
    ['improved', [hit('a')], [hit('b'), hit('a', 'install')]],
    ['slipped', [hit('a')], []],
    ['slipped', [...others(3), hit('a')], [...others(4), hit('a')]],
    ['same', [hit('a')], [hit('a')]],
    ['same', [], others(1)],
  ])('compares the two versions: %s', (change, live, draft) => {
    expect(readerCheckResult(check([install]), version(pages, draft), version(pages, live)).change).toBe(change);
  });

  it('has nothing to compare with before the first publish', () => {
    expect(readerCheckResult(check([install]), version(pages, [hit('a')]), null)).toMatchObject({ change: 'none', live: null });
  });

  it('follows a renamed section and offers its new heading', () => {
    const draft = version([page('a', steps.replace('Install', 'Set up'))], [hit('a', 'set-up')]);
    const result = readerCheckResult(check([install]), draft, version(pages, [hit('a', 'install')]));
    expect(result).toMatchObject({ change: 'same', problem: null, draft: { level: 3 } });
    expect(result.renamedSection).toEqual({ pageId: 'a', fromId: 'install', id: 'set-up', title: 'Set up' });
  });

  it('follows a section saved after its heading was renamed, with nothing to offer', () => {
    const draft = version([page('a', steps.replace('Install', 'Set up'))], [hit('a', 'set-up')]);
    const saved = check([{ pageId: 'a', sectionId: 'set-up', sectionTitle: 'Set up' }]);
    expect(readerCheckResult(saved, draft, version(pages, [hit('a', 'install')]))).toMatchObject({
      change: 'same',
      problem: null,
      renamedSection: null,
      live: { level: 3 },
    });
  });

  it.each([
    ['page-missing', [page('b')], 'en'],
    ['page-missing', [page('a', steps, { kind: 'GROUP' })], 'en'],
    ['page-not-searchable', [page('a', steps, { hidden: true })], 'en'],
    ['page-not-searchable', [page('a', steps, { config: { seo: { noindex: true } } } as Partial<SnapshotPage>)], 'en'],
    ['language-not-served', [page('a', steps, { languageCode: 'ar' })], 'en'],
    ['language-not-served', [page('a', steps)], 'ar'],
    ['section-missing', [page('a', '# Page\n\n## Before\n')], 'en'],
  ])('says why the draft cannot give the answer: %s', (problem, draftPages, language) => {
    expect(readerCheckResult(check([install], language), version(draftPages, []), version(pages, [])).problem).toBe(problem);
  });

  it('reports no problem while another accepted page still answers', () => {
    const result = readerCheckResult(check([{ pageId: 'gone' }, { pageId: 'b' }]), version(pages, [hit('b')]), null);
    expect(result).toMatchObject({ problem: null, draft: { level: 3, rank: 1 } });
  });
});
