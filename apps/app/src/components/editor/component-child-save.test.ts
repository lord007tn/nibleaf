// @vitest-environment jsdom
import { readerBlocks } from '@nibleaf/shared/testing/reader-tree';
import { Editor } from '@tiptap/core';
import { afterAll, expect, it } from 'vitest';
import { emitPreservingSource } from './source-splice';
import { buildEditorExtensions, getMarkdown } from './tiptap-editor';

const editor = new Editor({ element: document.createElement('div'), extensions: buildEditorExtensions() });
afterAll(() => editor.destroy());

function load(source: string) {
  editor.commands.setContent(source, { emitUpdate: false });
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
