import { expect, it } from 'vitest';
import { scanDocusaurus } from './docusaurus';
import { headingId } from './reader-heading-ids';
import { normalizeMdxBlocks } from './reader-markdown';

it.each([
  '{/* x\nexport const old = 1; */}',
  'export const a = 1; {/* x\nnotes\n*/}',
  '<!-- x\nexport const old = 1; -->',
  'export const a = 1; <!-- x\nnotes\n-->',
  '{/* <Old /> */}',
  '<!-- <Old /> -->',
])('skips comments %s', (comment) => {
  const source = `${comment}\nBody`;
  expect(scanDocusaurus(source)).toMatchObject({ markdown: source, warnings: [] });
  expect(normalizeMdxBlocks(source)).toContain('Body');
});
it.each([
  'export const timeout = 30 seconds between retries. Raise it when needed.',
  'To set it,\nexport const NAME = value',
  'You can write\nimport foo from "bar"\nin a file.',
  '<pre><code>\nexport const API = "x";\n</code></pre>',
  '<pre>\n:::note\nhello\n:::\n</pre>',
  '`code\nexport const A = 1\nend`',
])('leaves prose and code alone %s', (markdown) => {
  expect(scanDocusaurus(markdown)).toMatchObject({ markdown, blocks: [], warnings: [] });
});
it.each(['each', 'if', 'await', 'key', 'snippet'])('keeps Svelte %s', (word) => expect(headingId(`Using {#${word}}`)).toBeUndefined());
it.each(['<Chart style={{ width: 1 }} />', '<Box data={[{a:1}]}>', '<Chart\n icon={<Icon />}\n style={{width:1}}\n/>', '<TabItem>', '<Chart bad={'])(
  'reports %s',
  (tag) => expect(scanDocusaurus(tag).warnings).toContainEqual({ code: 'mdx-component', line: 1 }),
);
it('warns for dynamic values', () => expect(scanDocusaurus('<Tabs values={data}>').warnings).toContainEqual({ code: 'mdx-label', line: 1 }));
it('ignores HTML', () => expect(scanDocusaurus('<BR><B>\n\nimport X from "x"')).toMatchObject({ markdown: '<BR><B>\n\n', warnings: [] }));
it.each([
  'export const a = {\n b: 1\n};',
  'import {\n A, B\n} from "x"',
  'import type {A} from "x";',
  'import A from "x"; // ok',
  'export default function Example() {\n return 1;\n}',
  'export function f() {}',
])('hides a whole declaration %s', (source) => {
  const result = scanDocusaurus(source);
  expect(result.markdown.trim()).toBe('');
  expect(result.blocks).toEqual([{ name: 'MDX module', start: 0, end: source.length }]);
});
