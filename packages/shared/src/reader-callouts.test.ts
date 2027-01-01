import { expect, it } from 'vitest';
import { readerRenderedCallouts } from './reader-callouts';

it('recognizes a callout after a foreign input', () => {
  const lines = ['<svg><input value=x>text', '', '<Note>Read this</Note>'];
  expect(readerRenderedCallouts(lines.join('\n'), lines, [{ line: 2, name: 'Note' }])).toEqual(new Set([2]));
});
