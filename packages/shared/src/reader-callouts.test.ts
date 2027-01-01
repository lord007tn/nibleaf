import { expect, it } from 'vitest';
import { readerRenderedCallouts } from './reader-callouts';

it('recognizes a callout after a foreign input', () => {
  const lines = ['<svg><input value=x>text', '', '<Note>Read this</Note>'];
  expect(readerRenderedCallouts(lines.join('\n'), lines, [{ line: 2, name: 'Note' }])).toEqual(new Set([2]));
});

it.each(['<File name="a.ts">', '<FileTree>\n<File name="a.ts">\n<File name="b.ts">\n</FileTree>'])('recognizes a callout after %s', (start) => {
  const lines = [...start.split('\n'), '', '<Note>Read this</Note>'];
  const line = lines.length - 1;
  expect(readerRenderedCallouts(lines.join('\n'), lines, [{ line, name: 'Note' }])).toEqual(new Set([line]));
});
