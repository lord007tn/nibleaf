import { describe, expect, it } from 'vitest';
import { reviewRows } from './change-lines';

const line = (type: 'added' | 'removed' | 'unchanged', text: string, oldLine: number | null, newLine: number | null) => ({
  type,
  text,
  oldLine,
  newLine,
});

describe('reviewRows', () => {
  it('keeps a few lines around each change and collapses long unchanged stretches', () => {
    const lines = Array.from({ length: 20 }, (_, index) => line('unchanged', `line ${index + 1}`, index + 1, index + 1));
    lines[10] = line('added', 'new line', null, 11);
    const rows = reviewRows(lines, 2);
    expect(rows.map((row) => (row.kind === 'gap' ? '⋯' : row.line.text))).toEqual(['⋯', 'line 9', 'line 10', 'new line', 'line 12', 'line 13', '⋯']);
  });

  it('shows everything when the changes are close together', () => {
    const lines = [line('removed', 'a', 1, null), line('unchanged', 'b', 2, 1), line('added', 'c', null, 2)];
    expect(reviewRows(lines, 1).every((row) => row.kind === 'line')).toBe(true);
  });
});
