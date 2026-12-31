// @vitest-environment jsdom
import { readerBlocks } from '@nibleaf/shared/testing/reader-tree';
import { Editor } from '@tiptap/core';
import { afterAll, expect, it, vi } from 'vitest';
import * as componentSource from './component-child-source';
import { emitPreservingSource, SPLICE_MAX_BYTES } from './source-splice';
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

it('keeps neighboring tabs up to the byte limit and uses the regular save above it', () => {
  const start = `${tabs}\n\nعربي `;
  const page = start + 'x'.repeat(SPLICE_MAX_BYTES - new TextEncoder().encode(start).length);
  edit(page.slice(0, -5));
  for (const source of [page, `${page}x`]) {
    const loaded = load(source);
    loaded.doc.descendants((node, pos) => {
      if (node.text === 'Text') editor.view.dispatch(editor.state.tr.insertText('New ', pos));
    });
    expect(emitPreservingSource(editor, loaded)).toEqual(baseline(loaded));
  }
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
  editor.commands.setNodeSelection(0);
  const { dom } = editor.view.serializeForClipboard(editor.state.selection.content());
  editor.commands.focus('end', { scrollIntoView: false });
  editor.view.pasteHTML(dom.innerHTML, new Event('paste') as ClipboardEvent);
  const saved = emitPreservingSource(editor, loaded).markdown;
  expect(saved).toBe('<Note>First</Note>\n\nLastFirst');
  expect(load(saved).doc.textContent).toBe('FirstLastFirst');
});

it('writes dragged components at their new positions and restores their source on undo', () => {
  const source = '<Note>First</Note>\n\n<Note>Second</Note>';
  const loaded = load(source);
  editor.commands.setNodeSelection(0);
  const view = editor.view;
  view.dragging = { slice: editor.state.selection.content(), move: true };
  const target = loaded.doc.child(0).nodeSize + loaded.doc.child(1).nodeSize;
  const coords = vi.spyOn(view, 'posAtCoords').mockReturnValue({ pos: target, inside: -1 });
  try {
    view.dispatchEvent(Object.assign(new Event('drop', { cancelable: true }), { dataTransfer: { files: [], getData: () => '' } }));
  } finally {
    coords.mockRestore();
  }
  const saved = emitPreservingSource(editor, loaded).markdown;
  expect(saved).toBe('<Note>\n\nSecond\n\n</Note>\n\n<Note>\n\nFirst\n\n</Note>');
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

function baseline(loaded: ReturnType<typeof load>) {
  const disabled = vi.spyOn(componentSource, 'editedComponentSource').mockReturnValue(undefined);
  try {
    return emitPreservingSource(editor, loaded);
  } finally {
    disabled.mockRestore();
  }
}

const examples = [
  '<Note>\n    Text\n\n    {/*\n      comment\n    */}\n</Note>',
  '<Note>\n    Text\n\n    {fn(\n      arg\n    )}\n</Note>',
  '<Card\n  title="SDK"\n>\n    Text\n\n    <Unknown>\n      foo\n    </Unknown>\n</Card>',
  '<Note>\n    Text\n\n    <Unknown>\n      foo\n    </Unknown>\n</Note>',
  '<Tabs>\n  <Tab>\n    <Note>\n    Text\n    </Note>\n  </Tab>\n</Tabs>',
  tabs,
  '<Tabs>\n<Tab>\n  Text\n</Tab>\n<Tab>\n    Second\n</Tab>\n</Tabs>',
  'Lead\n\n- item\n\n  <Note>\n    Text\n  </Note>',
];

it.each(examples)('keeps neighboring bytes while typing in %s', (page) => {
  for (const ending of ['\n', '\r\n']) {
    const source = page.replaceAll('\n', ending);
    const target = source.startsWith('Lead') ? 'Lead' : 'Text';
    for (const [at, added] of [
      [4, ' more'],
      [2, 'x'],
      [2, ''],
      [4, ' more '],
    ] as const) {
      const loaded = load(source);
      loaded.doc.descendants((node, pos) => {
        if (node.text?.startsWith(target)) editor.view.dispatch(editor.state.tr.insertText(added, pos + at, pos + at + (added ? 0 : 1)));
      });
      expect
        .soft(emitPreservingSource(editor, loaded).markdown, JSON.stringify({ ending, added }))
        .toBe(source.replace(target, target.slice(0, at) + added + target.slice(at + (added ? 0 : 1))));
    }
  }
});

it.each(['[^1]: ', 'H~2~O', '~5~', '*', '_', '`', '\\', '|', '# ', '- ', '1. ', '> ', '![', '](', '&amp;', '$', ':::', 'https://example.test'])(
  'shows the same edited block as the regular writer for %s',
  (typed) => {
    for (const suffix of ['', ' العربية']) {
      const lead = typed === '~5~' ? '~ 5~' : 'Lead';
      const first = typed === '|' ? '| Lead |\n| --- |\n| Cell |' : lead;
      const loaded = load(`${first}\n\n${tabs}`);
      loaded.doc.descendants((node, pos) => {
        if (node.text !== lead) return;
        const text = typed === '~5~' ? typed : typed === 'H~2~O' ? `Lead ${typed}` : typed + lead;
        editor.view.dispatch(editor.state.tr.insertText(text + suffix, pos, pos + lead.length));
      });
      const expected = baseline(loaded).markdown;
      const saved = emitPreservingSource(editor, loaded).markdown;
      expect(readerBlocks(saved.split('<Tabs>')[0] ?? '')).toEqual(readerBlocks(expected.split('<Tabs>')[0] ?? ''));
    }
  },
);

it('still preserves unedited blocks when the component check throws', () => {
  const loaded = load(`Lead\n\n${tabs}`);
  editor.view.dispatch(editor.state.tr.insertText('New ', 1));
  const expected = baseline(loaded);
  const check = vi.spyOn(componentSource, 'editedComponentSource').mockImplementationOnce(() => {
    throw new Error('cannot read candidate');
  });
  try {
    expect(emitPreservingSource(editor, loaded)).toEqual(expected);
  } finally {
    check.mockRestore();
  }
});
