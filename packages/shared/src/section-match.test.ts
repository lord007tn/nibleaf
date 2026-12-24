import { describe, expect, it } from 'vitest';
import { matchSection } from './section-match';

/** `2 Install` is an h2; its id is its text, like a slug. */
const outline = (...headings: string[]) =>
  headings.map((heading) => ({ depth: Number(heading[0]), text: heading.slice(2), id: heading.slice(2).replaceAll(' ', '-') }));

describe('matchSection', () => {
  it.each([
    ['the same position', outline('2 A', '2 B', '2 C'), outline('2 أ', '2 ب', '2 ج'), 'C', 'ج'],
    ['a nested section', outline('2 A', '3 a1', '3 a2', '2 B', '3 b1'), outline('2 أ', '3 أ1', '3 أ2', '2 ب', '3 ب1'), 'b1', 'ب1'],
    ['a skipped level', outline('2 A', '4 a1', '4 a2'), outline('2 أ', '4 أ1', '4 أ2'), 'a2', 'أ2'],
    ['a page that starts deeper than its next heading', outline('3 A', '2 B', '3 b1'), outline('3 أ', '2 ب', '3 ب1'), 'b1', 'ب1'],
    // A difference elsewhere on the page doesn't matter.
    ['past an unrelated branch that differs', outline('2 A', '3 a1', '3 a2', '2 B'), outline('2 أ', '3 أ1', '2 ب'), 'B', 'ب'],
    ['a shared English name in the same place', outline('2 Install', '2 API'), outline('2 التثبيت', '2 API'), 'API', 'API'],
  ])('maps %s', (_label, source, target, id, expected) => {
    expect(matchSection(source, target, id)).toBe(expected);
  });

  it.each([
    ['the subsections differ in number', outline('2 A', '3 a1', '3 a2', '2 B'), outline('2 أ', '3 أ1', '2 ب'), 'a2', 'أ'],
    ['the subsections differ in depth', outline('2 A', '3 a1', '3 a2'), outline('2 أ', '3 أ1', '4 أ2'), 'a2', 'أ'],
    ['the translation has no subsections', outline('2 A', '3 a1'), outline('2 أ'), 'a1', 'أ'],
    ['a deeper level differs', outline('2 A', '3 a', '4 x', '4 y'), outline('2 أ', '3 ا', '4 س'), 'y', 'ا'],
    ['subsections with a shared name were reordered', outline('2 A', '3 CLI', '3 Web'), outline('2 أ', '3 الويب', '3 CLI'), 'CLI', 'أ'],
  ])('falls back to the parent when %s', (_label, source, target, id, expected) => {
    expect(matchSection(source, target, id)).toBe(expected);
  });

  it.each([
    ['the translation is missing a section', outline('2 A', '2 B', '2 C'), outline('2 أ', '2 ب'), 'C'],
    ['a heading has another level', outline('2 A', '2 B'), outline('2 أ', '3 ب'), 'B'],
    ['a shared name moved', outline('2 Install', '2 API'), outline('2 API', '2 التثبيت'), 'API'],
    ['a shared name moved, for its neighbour too', outline('2 Install', '2 API'), outline('2 api', '2 التثبيت'), 'Install'],
    ['the section is unknown', outline('2 A'), outline('2 أ'), 'Z'],
    ['the page has no headings', [], outline('2 أ'), 'A'],
    ['the translation has no headings', outline('2 A'), [], 'A'],
  ])('opens the top when %s', (_label, source, target, id) => {
    expect(matchSection(source, target, id)).toBeNull();
  });

  it('keeps every section of a page shown untranslated, repeated headings included', () => {
    const page = [
      { depth: 2, text: 'Setup', id: 'setup' },
      { depth: 3, text: 'Example', id: 'example' },
      { depth: 3, text: 'Example', id: 'example-1' },
      { depth: 2, text: 'Setup', id: 'setup-1' },
    ];
    for (const { id } of page) expect(matchSection(page, page, id)).toBe(id);
  });
});
