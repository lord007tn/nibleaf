// @vitest-environment jsdom
import { readerBlocks } from '@nibleaf/shared/testing/reader-tree';
import { Editor } from '@tiptap/core';
import { afterAll, expect, it } from 'vitest';
import { emitPreservingSource } from './source-splice';
import { buildEditorExtensions, getMarkdown } from './tiptap-editor';

const editor = new Editor({ element: document.createElement('div'), extensions: buildEditorExtensions() });
afterAll(() => editor.destroy());

const load = (source: string) => {
  editor.commands.setContent(source, { emitUpdate: false });
  return { source, serialized: getMarkdown(editor), doc: editor.state.doc };
};

const inspect = () => {
  const code: string[] = [];
  let position = -1;
  editor.state.doc.descendants((node, pos, parent) => {
    if (node.type.name === 'codeBlock') code.push(node.textContent);
    if (node.isText && node.text === 'Use the SDK.' && parent?.type.name === 'paragraph') position = pos;
  });
  return { position, code };
};

const sibling = '<Note>\n    Unchanged **text**.\n</Note>';
const tab = '<Tabs>\n  <Tab title="Node.js">\n    Use the SDK.\n  </Tab>\n</Tabs>';

it.each([
  ['tab', tab],
  ['sibling tabs', tab.replace('</Tabs>', '  <Tab title="Two">\n    Keep **this**.\n  </Tab>\n</Tabs>')],
  ['card', '<CardGroup>\n  <Card title="SDK">\n    Use the SDK.\n  </Card>\n</CardGroup>'],
  ['column', '<Columns>\n  <Column>\n    Use the SDK.\n  </Column>\n</Columns>'],
  ['nested card', tab.replace('Use the SDK.', '<Card title="SDK">\n      Use the SDK.\n    </Card>')],
  ['mixed tabs and spaces', tab.replace('    Use', ' \tUse')],
  ['one line', '<Note>Use the SDK.</Note>'],
  ['fenced example', tab.replace('SDK.', 'SDK.\n\n    ~~~txt\n    first\n\n      inner\n    ~~~')],
  ['extra indentation', tab.replace('SDK.', 'SDK.\n\n        inner')],
])('preserves source outside the edited %s and reloads the same text and code', (name, component) => {
  const source = ['Lead', component, sibling].join('\n\n');
  const loaded = load(source);
  expect(emitPreservingSource(editor, loaded).markdown).toBe(source);
  editor.commands.insertContentAt(1, 'New ');
  expect(emitPreservingSource(editor, loaded).markdown).toBe(`New ${source}`);

  const original = load(source);
  const { position, code } = inspect();
  expect(position).toBeGreaterThan(0);
  expect(code).toEqual(name === 'fenced example' ? ['first\n\n  inner'] : name === 'extra indentation' ? ['inner'] : []);
  editor.commands.insertContentAt(position, 'Please ');
  const saved = emitPreservingSource(editor, original).markdown;
  expect(saved.endsWith(sibling)).toBe(true);
  if (!['mixed tabs and spaces', 'one line', 'extra indentation'].includes(name)) {
    expect(saved).toBe(source.replace('Use', 'Please Use'));
  }
  expect(readerBlocks(saved)).toEqual(readerBlocks(source.replace('Use', 'Please Use')));
  const again = load(saved);
  expect(inspect().code).toEqual(code);
  expect(editor.state.doc.textContent).toContain('Please Use the SDK.');
  expect(emitPreservingSource(editor, again).markdown).toBe(saved);
});

it.each([
  ['indented fence', tab.replace('Use the SDK.', '~~~txt\n      inner\n    ~~~'), '  inner'],
  ['previously saved fence', '<Tabs>\n<Tab title="SDK">\n\n~~~\nUse the SDK.\n~~~\n\n</Tab>\n</Tabs>', 'Use the SDK.'],
  ['page code', '    Use the SDK.', 'Use the SDK.'],
])('keeps %s as code', (_name, source, expected) => {
  const original = load(source);
  expect(inspect().code).toEqual([expected]);
  expect(emitPreservingSource(editor, original).markdown).toBe(source);
});

it('reads a later line at the code threshold relative to the first paragraph', () => {
  const source = '<Note>\n\n  First\n\n    Later\n\n      code\n</Note>';
  const original = load(source);
  expect(inspect().code).toEqual(['code']);
  expect(emitPreservingSource(editor, original).markdown).toBe(source);
});
