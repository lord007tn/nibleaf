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

function type(target: string, text: string) {
  let from = -1;
  editor.state.doc.descendants((node, pos) => {
    if (from === -1 && node.text?.startsWith(target)) from = pos;
  });
  expect(from).toBeGreaterThan(0);
  editor.view.dispatch(editor.state.tr.insertText(text, from));
}

const unknown = '<Note>\n    Text\n\n    <Unknown>\n      foo\n    </Unknown>\n</Note>';
const nested = '<Tabs>\n  <Tab>\n    <Note>\n    Text\n    </Note>\n  </Tab>\n</Tabs>';
const tabs = '<Tabs>\n  <Tab title="A">\n    Text\n  </Tab>\n  <Tab title="B">\n    Second\n\n        sample\n  </Tab>\n</Tabs>';
const list = '- item\n\n  <Note>\n    Text\n  </Note>';

it('keeps an untouched note byte for byte after typing beside bold text on a mixed-ending page', () => {
  const source = `Lead **bold**\n\n${unknown.replaceAll('\n', '\r\n')}`;
  const original = load(source);
  type('Lead', 'New ');
  expect(emitPreservingSource(editor, original).markdown).toBe(source.replace('Lead', 'New Lead'));
});

it('saves a tab edit independently of a paragraph with a link', () => {
  const source = `${tabs}\n\nRead [more](/guide)\n\n${unknown}`;
  const original = load(source);
  type('Text', 'New ');
  type('Read', 'Please ');
  expect(emitPreservingSource(editor, original).markdown).toBe(source.replace('Read', 'Please Read').replace('Text', 'New Text'));
});

// The ordinary writer is authoritative for the edited paragraph. For the
// damaged layouts in #1245, keep the original tree except for the typed text.
it('preserves independent edits on either side of a paragraph that requires the regular writer', () => {
  for (const paragraph of ['Lead **bold**', 'Lead _italic_', 'Lead [link](/guide)', 'Lead `code`']) {
    for (const block of [unknown, nested, tabs, list]) {
      for (const position of [0, 1]) {
        for (const ending of ['\n', '\r\n']) {
          const originalParagraph = load(paragraph);
          type('Lead', 'New ');
          const written = emitPreservingSource(editor, originalParagraph).markdown;
          const component = block.replaceAll('\n', ending);
          const page = (left: string, right: string) => (position ? [left, right] : [right, left]).join('\n\n');
          const source = page(paragraph, component);
          const loaded = load(source);
          type('Lead', 'New ');
          type('Text', 'Edited ');
          const saved = emitPreservingSource(editor, loaded).markdown;
          const expected = page(written, component.replace('Text', 'Edited Text'));
          expect(saved).toBe(expected);
          expect(readerBlocks(saved)).toEqual(readerBlocks(expected));
        }
      }
    }
  }
}, 30_000);
it('keeps the following paragraph inside a note when an indented example contains tags', () => {
  const loaded = load('<Note>\n\n    <Tip>\n    Example\n    </Tip>\n\nStill inside\n\n</Note>');
  expect(loaded.doc.firstChild?.lastChild?.textContent).toBe('Still inside');
});
