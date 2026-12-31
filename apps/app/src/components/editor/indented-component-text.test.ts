// @vitest-environment jsdom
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
  ['card', '<CardGroup>\n  <Card title="SDK">\n    Use the SDK.\n  </Card>\n</CardGroup>'],
  ['column', '<Columns>\n  <Column>\n    Use the SDK.\n  </Column>\n</Columns>'],
  ['nested card', tab.replace('Use the SDK.', '<Card title="SDK">\n      Use the SDK.\n    </Card>')],
  ['mixed tabs and spaces', tab.replace('    Use', ' \tUse')],
  ['one line', '<Note>Use the SDK.</Note>'],
  ['fenced example', tab.replace('SDK.', 'SDK.\n\n    ~~~txt\n      inner\n    ~~~')],
  ['extra indentation', tab.replace('SDK.', 'SDK.\n\n        inner')],
])('preserves source outside the edited %s and reloads the same text and code', (name, component) => {
  const source = ['Lead', component, sibling].join('\n\n');
  const loaded = load(source);
  expect(emitPreservingSource(editor, loaded).markdown).toBe(source);
  editor.commands.insertContentAt(1, 'New ');
  expect(emitPreservingSource(editor, loaded).markdown).toBe(`New ${source}`);

  load(source);
  const { position, code } = inspect();
  expect(position).toBeGreaterThan(0);
  expect(code).toEqual(name === 'fenced example' ? ['  inner'] : name === 'extra indentation' ? ['inner'] : []);
  editor.commands.insertContentAt(position, 'Please ');
  const saved = emitPreservingSource(editor, loaded).markdown;
  expect(saved.endsWith(sibling)).toBe(true);
  expect(saved).toContain('Please Use the SDK.');
  const again = load(saved);
  expect(inspect().code).toEqual(code);
  expect(editor.state.doc.textContent).toContain('Please Use the SDK.');
  expect(emitPreservingSource(editor, again).markdown).toBe(saved);
});
