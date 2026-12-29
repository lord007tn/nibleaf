// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import { expect, it } from 'vitest';
import { emitPreservingSource } from './source-splice';
import { buildEditorExtensions, getMarkdown } from './tiptap-editor';

it.each([
  '::::note[Title]\n\n:::caution Be careful\nText\n:::\n\n::::',
  '## Install now {#install}',
  '<Tabs groupId="os">\n  <TabItem label={label} value="linux" default>\n\nLinux\n\n  </TabItem>\n</Tabs>',
  "import Foo from './_foo.mdx'",
  'export const data = { a: 2 }',
  '<Foo attr="one" />',
])('protects %s while a nearby paragraph changes', (block) => {
  const source = `Before\n\n${block}\n\n\nAfter`;
  const editor = new Editor({ element: document.createElement('div'), extensions: buildEditorExtensions() });
  try {
    editor.commands.setContent(source, { emitUpdate: false });
    const loaded = { source, serialized: getMarkdown(editor), doc: editor.state.doc };
    expect(loaded.doc.child(1).type.name).toBe('mdxOpaqueBlock');
    expect(loaded.doc.child(1).attrs.source).toBe(block);
    expect(emitPreservingSource(editor, loaded).markdown).toBe(source);
    editor.view.dispatch(editor.state.tr.insertText('Changed', 1, 7));
    expect(emitPreservingSource(editor, loaded).markdown).toBe(source.replace('Before', 'Changed'));
  } finally {
    editor.destroy();
  }
});

it.each([
  'Before\n:::note\nHello\n:::\nAfter',
  'Before\r\n\r\n:::note\r\nText\r\n:::\r\n\r\nAfter',
  'Before\n\n:::note\n\n- One\n- Two\n\n:::\n\nAfter',
  'Before\n\n<Tabs>\n<TabItem value="a">\n\n~~~js\nlet x\n~~~\n\n</TabItem>\n</Tabs>\n\nAfter',
  'Before\n\nexport const a = {\n b: 1\n};\n\nAfter',
])('preserves the source before a direct edit in %s', (source) => {
  const editor = new Editor({ element: document.createElement('div'), extensions: buildEditorExtensions() });
  try {
    editor.commands.setContent(source, { emitUpdate: false });
    const loaded = { source, serialized: getMarkdown(editor), doc: editor.state.doc };
    expect(emitPreservingSource(editor, loaded).markdown).toBe(source);
    let after = -1;
    const protectedSource: string[] = [];
    loaded.doc.descendants((node, pos) => {
      if (node.type.name.startsWith('mdxOpaque')) protectedSource.push(node.attrs.source);
      if (node.isText && node.text?.endsWith('After')) after = pos + node.nodeSize - 5;
    });
    expect(protectedSource).toHaveLength(1);
    expect(after).toBeGreaterThan(0);
    editor.view.dispatch(editor.state.tr.insertText('Changed', after, after + 5));
    expect(emitPreservingSource(editor, loaded).markdown).toBe(source.replace('After', 'Changed'));
  } finally {
    editor.destroy();
  }
});
