import { describe, expect, it } from 'vitest';
import { mergeLines } from './merge-lines';

const text = (...lines: string[]) => lines.join('\n');
const base = text('one', 'two', 'three', 'four', 'five');

describe('mergeLines', () => {
  it('takes the proposal when the draft is untouched, and the draft when the proposal changes nothing', () => {
    expect(mergeLines(base, base, text('one', 'TWO', 'three', 'four', 'five'))).toBe(text('one', 'TWO', 'three', 'four', 'five'));
    expect(mergeLines(base, 'draft', base)).toBe('draft');
  });

  it('keeps separate edits from both sides', () => {
    expect(mergeLines(base, text('ONE', 'two', 'three', 'four', 'five'), text('one', 'two', 'three', 'four', 'FIVE', 'six'))).toBe(
      text('ONE', 'two', 'three', 'four', 'FIVE', 'six'),
    );
    expect(mergeLines(base, text('two', 'three', 'four', 'five'), text('one', 'two', 'three', 'new', 'four', 'five'))).toBe(
      text('two', 'three', 'new', 'four', 'five'),
    );
  });

  it('counts the same edit once, so approving again changes nothing', () => {
    const fixed = text('one', 'TWO', 'three', 'four', 'five');
    expect(mergeLines(base, fixed, fixed)).toBe(fixed);
    const draft = text('one', 'TWO', 'three', 'four', 'FIVE');
    expect(mergeLines(base, draft, fixed)).toBe(draft);
  });

  it('refuses different edits to the same line', () => {
    expect(mergeLines(base, text('one', 'draft', 'three', 'four', 'five'), text('one', 'fix', 'three', 'four', 'five'))).toBeNull();
    expect(mergeLines(base, text('one', 'three', 'four', 'five'), text('one', 'fix', 'three', 'four', 'five'))).toBeNull();
  });

  it('refuses edits that touch, and two insertions in one place', () => {
    expect(mergeLines(base, text('one', 'draft', 'three', 'four', 'five'), text('one', 'two', 'fix', 'four', 'five'))).toBeNull();
    expect(mergeLines(base, text('one', 'draft', 'two', 'three', 'four', 'five'), text('one', 'fix', 'two', 'three', 'four', 'five'))).toBeNull();
  });

  it('edits the repeated block the proposal meant, not a look-alike', () => {
    const block = ['## Step', 'Run it.', ''];
    const repeated = text(...block, ...block, ...block, 'end');
    const draft = text('intro', '', ...repeated.split('\n'));
    const fix = text(...block, '## Step', 'Run it twice.', '', ...block, 'end');
    expect(mergeLines(repeated, draft, fix)).toBe(text('intro', '', ...fix.split('\n')));
  });

  it('keeps Arabic text and a missing final newline exactly', () => {
    const arabic = text('مرحبا بكم', 'الخطوة الأولى', 'الخطوة الثانية', 'النهاية');
    expect(mergeLines(arabic, text('أهلا بكم', 'الخطوة الأولى', 'الخطوة الثانية', 'النهاية'), `${arabic}\n`)).toBe(
      `${text('أهلا بكم', 'الخطوة الأولى', 'الخطوة الثانية', 'النهاية')}\n`,
    );
    expect(mergeLines('a\nb\nc', 'A\nb\nc', 'a\nb\nC')).toBe('A\nb\nC');
  });
});
