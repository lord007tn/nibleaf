import { expect, it } from 'vitest';
import { normalizeMdxBlocks } from './reader-markdown';

const file = '<File name="g">';
const closed = '<File name="g" />';
const icon = '<Icon name="n">';

it.each([
  file,
  `   ${file}`,
  `${file}\n${file}`,
  `${closed}\n${file}`,
  `<File></File>\n${file}`,
  `<FileTree>\n${file}\n</FileTree>`,
  `<FileTree\t\t title="src">\n${file}\n</FileTree>`,
  `<Icon />\n\n${file}`,
  `<Icon>hidden</Icon>\n\n${file}`,
  `<iframe src="https://example.com/" />\n\n${file}`,
])('recovers isolated file rows in %s', (source) => {
  expect(normalizeMdxBlocks(source)).toBe(normalizeMdxBlocks(source.replaceAll(file, closed)));
});

it.each([
  `${file}\n\n</Icon>`,
  `${file}\n\n</FILE >`,
  `${file}\n\n\`</File>\``,
  `${file}\n\n<!-- </Icon> -->`,
  `${file}\n\n${icon}`,
  `${icon}\n\n${file}`,
  `${file}\n\na <File> b`,
  `a <File> b\n\n${file}`,
  `text\n${file}`,
  `${file}\ntext`,
  `${file} rest`,
  `> ${file}`,
  `- ${file}`,
  `    ${file}`,
  `${file} `,
  '<File\n name="g">',
  `<!--\n\n${file}\n\n-->`,
  `<textarea>\n\n${file}\n\n</textarea>`,
  `<div title='\n\n${file}\n\n'>`,
  `<iframe>\n\n${file}`,
  `<iframe>\n\n${file}\n\n<iframe></iframe>`,
])('does not close a file in ambiguous source %s', (source) => {
  expect(normalizeMdxBlocks(source)).toContain(file);
});

it('keeps every row when an Icon has no later closing tag of its own', () => {
  const source = `${icon}\n\n</File>\n\n${file}\n${file}`;
  expect(normalizeMdxBlocks(source)).toBe(`${icon}\n\n</File>\n\n${file}\n\n${file}`);
});

for (const tag of [file, icon]) {
  it.each(['~~~\r\n%s\r\n~~~', '```\r\n%s\r\n', '$$\n%s\n', '~~~\r\n\r\n%s\r\n\r\n~~~', '```\r\n\r\n%s\r\n\r\n', '$$\n\n%s\n\n'])(
    `keeps ${tag} literal in %s`,
    (sample) => {
      expect(normalizeMdxBlocks(sample.replace('%s', tag))).toContain(tag);
    },
  );
}
