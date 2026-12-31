// @vitest-environment jsdom
import { readerBlocks } from '@nibleaf/shared/testing/reader-tree';
import { Editor } from '@tiptap/core';
import { afterAll, expect, it } from 'vitest';
import { emitPreservingSource } from './source-splice';
import { buildEditorExtensions, getMarkdown, seedMarkdown } from './tiptap-editor';

const editor = new Editor({ element: document.createElement('div'), extensions: buildEditorExtensions() });
afterAll(() => editor.destroy());

function load(source: string) {
  seedMarkdown(editor, source);
  return { source, serialized: getMarkdown(editor), doc: editor.state.doc };
}

function edit(source: string, target = 'Text') {
  const loaded = load(source);
  let start = -1;
  loaded.doc.descendants((node, pos) => {
    if (node.text?.startsWith(target)) start = pos;
  });
  expect(start).toBeGreaterThan(0);
  editor.commands.insertContentAt(start, 'New ');
  const saved = emitPreservingSource(editor, loaded).markdown;
  const expected = source.replace(target, `New ${target}`);
  expect(saved).toBe(expected);
  expect(readerBlocks(saved)).toEqual(readerBlocks(expected));
  const written = getMarkdown(editor);
  expect(load(saved).serialized).toBe(written);
}

it('keeps an unknown block beside an edit instead of saving an editor placeholder', () => {
  edit('<Note>\n    Text\n\n    <Unknown>\n      foo\n    </Unknown>\n</Note>');
});

it('keeps an edited note free of internal closing tags', () => {
  edit('<Tabs>\n  <Tab>\n    <Note>\n    Text\n    </Note>\n  </Tab>\n</Tabs>');
});

const tabs = '<Tabs>\n  <Tab title="A">\n    Text\n  </Tab>\n  <Tab title="B">\n    Second\n\n        sample\n  </Tab>\n</Tabs>';
it('keeps the second tab and its sample intact after editing the first tab', () => {
  edit(tabs);
});

it('keeps a list note intact when an earlier paragraph changes on a page with mixed line endings', () => {
  edit('Lead\n\n- item\r\n\n  <Note>\n    Text\n  </Note>', 'Lead');
});

it('keeps untouched tabs on a large page', () => {
  edit(`${tabs}\n\n${'page '.repeat(14_000)}`);
});

it('preserves the numbered list margin inside an edited note', () => {
  edit('1. Step\n\n    <Note>\n      Text\n    </Note>');
});

it('pastes plain text inside a tab and restores the original bytes on undo', () => {
  const loaded = load(tabs);
  loaded.doc.descendants((node, pos) => {
    if (node.text === 'Text') editor.commands.setTextSelection(pos);
  });
  editor.view.pasteText('New ', new Event('paste') as ClipboardEvent);
  expect(emitPreservingSource(editor, loaded).markdown).toBe(tabs.replace('Text', 'New Text'));
  expect(editor.commands.undo()).toBe(true);
  expect(emitPreservingSource(editor, loaded).markdown).toBe(tabs);
});

it('copies a component without transferring its location to the pasted copy', () => {
  const loaded = load('<Note>First</Note>\n\nLast');
  const first = loaded.doc.child(0);
  const copy = editor.schema.nodeFromJSON(first.toJSON());
  editor.view.dispatch(editor.state.tr.insert(editor.state.doc.content.size, copy));
  const saved = emitPreservingSource(editor, loaded).markdown;
  expect(saved.match(/First/g)).toHaveLength(2);
  expect(load(saved).doc.textContent).toBe('FirstLastFirst');
});

it('writes dragged components at their new positions and restores their source on undo', () => {
  const source = '<Note>First</Note>\n\n<Note>Second</Note>';
  const loaded = load(source);
  const first = loaded.doc.child(0);
  const second = loaded.doc.child(1);
  editor.view.dispatch(editor.state.tr.delete(0, first.nodeSize).insert(second.nodeSize, first).setMeta('uiEvent', 'drop'));
  const saved = emitPreservingSource(editor, loaded).markdown;
  expect(saved.indexOf('Second')).toBeLessThan(saved.indexOf('First'));
  expect(editor.commands.undo()).toBe(true);
  expect(emitPreservingSource(editor, loaded).markdown).toBe(source);
});

it('skips a repeated label in an opening tag when editing the matching paragraph', () => {
  const source = '<Card title="Text">\n  Text\n</Card>';
  const loaded = load(source);
  loaded.doc.descendants((node, pos) => {
    if (node.text === 'Text') editor.commands.insertContentAt(pos, 'New ');
  });
  expect(emitPreservingSource(editor, loaded).markdown).toBe(source.replace('  Text', '  New Text'));
});
