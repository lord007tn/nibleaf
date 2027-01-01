// @vitest-environment jsdom
import { readerBlocks, readerNodes, readerTree } from '@nibleaf/shared/testing/reader-tree';
import { Editor } from '@tiptap/core';
import { EditorState } from '@tiptap/pm/state';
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

it('limits the check to a standalone component when the page crosses 64 KiB', () => {
  const start = `${tabs}\n\nعربي `;
  const page = start + 'x'.repeat(SPLICE_MAX_BYTES - new TextEncoder().encode(start).length);
  for (const source of [page.slice(0, -5), page, `${page}x`, `Lead\n\n${page}x`, `Long ${'x'.repeat(SPLICE_MAX_BYTES)}\n\n${tabs}`]) edit(source);
}, 30_000);

it('uses the regular save for ambiguous or oversized component slices', () => {
  const padding = 'word '.repeat(13_108);
  for (const [source, inserted] of [
    [`${tabs}\n${padding}`, 'New '],
    [`${tabs}\n\n${tabs}\n\n${padding}`, 'New '],
    [`${tabs}\n\n${padding}`, padding],
  ] as const) {
    const loaded = load(source);
    let start = -1;
    loaded.doc.descendants((node, pos) => {
      if (node.text === 'Text') start = pos;
    });
    expect(start).toBeGreaterThan(0);
    // Use the real transaction document without dispatching a 64 KiB paste in jsdom.
    const doc = editor.state.tr.insertText(inserted, start).doc;
    const state = vi.spyOn(editor, 'state', 'get').mockReturnValue(EditorState.create({ doc }));
    try {
      const result = emitPreservingSource(editor, loaded);
      expect(result.markdown).toContain(`${inserted}Text`);
      expect(result).toEqual(baseline(loaded));
    } finally {
      state.mockRestore();
    }
  }
}, 30_000);

it.each([
  ['empty item in a quote', '<Tip>\n\ttab\n\n> - beta\n\n</Tip>', 'empty'],
  ['heading against the next block', '<Tip>\n## beta\n\ttab\n</Tip>', 'split'],
  ['marker below a heading', '<Tip>\n## beta\n</Tip>', 'marker'],
  ['last row with mixed endings', '<Tip>\n| h |\n| --- |\n| one |\n| beta |\r\n</Tip>', 'row'],
  ['quote inside a list', '- item\n\n  <Note>\n  > - beta\n  </Note>', 'empty'],
] as const)('skips the standalone check on a large page for %s', (_name, component, action) => {
  const loaded = load(`${'x'.repeat(SPLICE_MAX_BYTES)}\n\n${component}`);
  let pos = -1;
  loaded.doc.descendants((node, at) => {
    if (node.text === 'beta') pos = at;
  });
  expect(pos).toBeGreaterThan(0);
  editor.commands.setTextSelection(pos + (action === 'split' ? 2 : 4));
  if (action === 'empty') editor.view.dispatch(editor.state.tr.delete(pos, pos + 4));
  else if (action === 'row') expect(editor.commands.deleteRow()).toBe(true);
  else {
    expect(editor.commands.keyboardShortcut('Enter')).toBe(true);
    if (action === 'marker') editor.view.dispatch(editor.state.tr.insertText('~~~'));
  }
  const { markdown } = editor.storage as unknown as { markdown: { parser: { parse(text: string): string } } };
  const parse = vi.spyOn(markdown.parser, 'parse');
  try {
    const result = emitPreservingSource(editor, loaded);
    expect(parse.mock.calls.some(([text]) => text.includes('</'))).toBe(false);
    expect(result).toEqual(baseline(loaded));
  } finally {
    parse.mockRestore();
  }
});

const largePadding = 'x'.repeat(SPLICE_MAX_BYTES);
const expanding = '[y] zz '.repeat(8800);
const prose = `${'A line of **prose** with some words.\n\n'.repeat(1900)}done`;
const definition = '<Note>\n- Text here\n\n  [foo]: /x\n</Note>';
const edited = '<Note>\n- New Text here\n</Note>';

it.each([
  ['shortcut', `See [foo].\n\n${definition}`, `See [foo](/x).\n\n${edited}`, largePadding],
  ['image', `![a][foo]\n\n${definition}`, `![a](/x)\n\n${edited}`, largePadding],
  ['shadowed target', `See [foo].\n\n${definition.replace('/x', '/right')}\n\n[foo]: /wrong`, `See [foo](/right).\n\n${edited}`, prose],
  ['expanded page', `${expanding} see [foo]\n\n${definition}`, `${'\\[y\\] zz '.repeat(8800)}see [foo](/x)\n\n${edited}`, 'last'],
  [
    'numbered step',
    'See [foo].\n\n<Steps>\n<Step title="A">\n1. Text here\n\n   [foo]: /x\n</Step>\n</Steps>',
    'See [foo](/x).\n\n<Steps>\n<Step title="A">\n1. New Text here\n</Step>\n</Steps>',
    largePadding,
  ],
  [
    'tab',
    'See [foo].\n\n<Tabs>\n<Tab title="A">\n- Text here\n\n  [foo]: /x\n</Tab>\n</Tabs>',
    'See [foo](/x).\n\n<Tabs>\n<Tab title="A">\n- New Text here\n</Tab>\n</Tabs>',
    largePadding,
  ],
])('keeps the resolved link when editing a list containing its definition (%s)', (_name, source, expected, tail) => {
  const loaded = load(`${source}\n\n${tail}`);
  loaded.doc.descendants((node, pos) => {
    if (node.text === 'Text here') editor.view.dispatch(editor.state.tr.insertText('New ', pos));
  });
  const saved = emitPreservingSource(editor, loaded).markdown;
  expect(saved.endsWith(`\n\n${tail}`)).toBe(true);
  expect(saved.slice(0, -tail.length - 2)).toBe(expected);
});

it('uses the page ending for new lines in a large page with an LF component', () => {
  const source = `<Note>\n  Text here\n</Note>\r\n\r\n${largePadding}\r\n\r\nother\r\n`;
  const loaded = load(source);
  loaded.doc.descendants((node, pos) => {
    if (node.text === 'Text here') editor.commands.setTextSelection(pos + node.text.length);
  });
  expect(editor.commands.keyboardShortcut('Enter')).toBe(true);
  editor.view.dispatch(editor.state.tr.insertText('typed'));
  expect(emitPreservingSource(editor, loaded).markdown).toBe(source.replace('Text here\n', 'Text here\n\r\n  typed\r\n'));
});

const commented = 'See [foo].\n\n<Note>\n- Target\n\n  [foo]{/* c */}: /right\n</Note>\n\n[foo]{/* c */}: /wrong';
const sentence = 'Target text here with **bold** words.';
const note = (body: string) => `<Note>\n${body}\n</Note>`;
const paragraph = note(sentence);
const limit = note(`  Target\n\n${'x'.repeat(1024 - note('  Target\n\n').length)}`);

it.each([
  ['reference inside a quote', `${note('Target [foo]')}\n\n> [foo]: /x`],
  ['comment inside a definition', commented],
  ['footnote', note('Target [^foot]')],
  ['duplicate opening tag', `${paragraph}\n\n<Note>`],
  ['duplicate closing tag', `${paragraph}\n\n</Note>`],
  ['no blank line before', `Intro\n${paragraph}`],
  ['no blank line after', `${paragraph}\nMore`],
  ['oversized source', limit.replace('xxx', 'xxxx')],
  ['oversized output', limit],
  ['replacement alone over the cap', limit.replace('xxx', 'x')],
  ['oversized UTF-8 source', limit.replace('x', 'س')],
  ['repeated words in a list', note('- Target\n- Target')],
  ['unmatched block prefix', note('<Tip>Target</Tip>')],
  ['empty new paragraph', note('Target'), 'split'],
  ['changed block type', paragraph, 'heading'],
  ['leading space', paragraph, 'leading'],
  ['trailing space', paragraph, 'trailing'],
  ['double space', paragraph, 'space'],
  ['new word and a space', paragraph, 'word'],
  ['space after Enter', paragraph, 'split'],
  ['space before Enter', paragraph, 'after'],
  ['different emphasis in a quote', note('> Target text here __b__\n>\n> More')],
  ['different marker in a quoted list', note('> * Target text here\n> * More')],
  ['lazy continuation', note('> Target text here\nmore')],
  ['compact table', note('|Name|Flag|Notes|\n|---|---|---|\n|Target text here|x|y|')],
  ['fenced code', note('\nIntro\n```js\nbeta\n```\n'), 'fence'],
  ['ambiguous paragraph', note('Target\n\nTarget')],
  ['changed mark', paragraph, 'mark'],
  ['multiple edits', note('Target\n\nOther'), 'multiple'],
  ['syntax in the edit', paragraph, 'syntax'],
] as const)('uses the regular save without parsing or building a replacement for %s', (_reason, component, action?: string) => {
  const fenced = action === 'fence';
  const target = fenced ? 'beta' : 'Target';
  const tail = fenced ? largePadding : `__untouched__\n\n${largePadding}`;
  const loaded = load(`${component}\n\n${tail}`);
  let start = -1;
  loaded.doc.descendants((node, pos) => {
    if (node.text?.startsWith(target)) start = pos;
  });
  expect(start).toBeGreaterThan(0);
  editor.commands.setTextSelection(start);
  const middle = start + target.length;
  if (fenced) editor.view.dispatch(editor.state.tr.insertText('X', start + 2));
  else if (action === 'heading') expect(editor.commands.setHeading({ level: 2 })).toBe(true);
  else if (action === 'mark') {
    editor.commands.setTextSelection({ from: start, to: middle });
    editor.commands.toggleBold();
  } else if (action === 'multiple') editor.view.dispatch(editor.state.tr.insertText('X', middle + 2).insertText('X', start));
  else if (action === 'trailing') editor.view.dispatch(editor.state.tr.insertText(' ', start + sentence.replaceAll('**', '').length));
  else if (action === 'leading') editor.view.dispatch(editor.state.tr.insertText(' ', start));
  else if (action === 'space' || action === 'word') editor.view.dispatch(editor.state.tr.insertText(action === 'space' ? ' ' : ' new ', middle));
  else if (action === 'split' || action === 'after') {
    editor.commands.setTextSelection(middle + Number(action === 'after'));
    expect(editor.commands.keyboardShortcut('Enter')).toBe(true);
  } else editor.view.dispatch(editor.state.tr.insertText(action === 'syntax' ? '# ' : 'New ', start));
  expect(editor.state.doc.eq(loaded.doc)).toBe(false);
  expect(loaded.serialized).not.toBe(loaded.source);
  const { markdown } = editor.storage as unknown as { markdown: { parser: { parse(text: string): string } } };
  const parse = vi.spyOn(markdown.parser, 'parse');
  const candidate = vi.spyOn(componentSource, 'checkedComponentSource');
  try {
    const result = emitPreservingSource(editor, loaded);
    expect(candidate).not.toHaveBeenCalled();
    expect(parse).not.toHaveBeenCalled();
    expect(result).toEqual(baseline(loaded));
  } finally {
    candidate.mockRestore();
    parse.mockRestore();
  }
});

it.each([
  ['prose', sentence],
  ['list', '- Target text here\n- other'],
  ['quote', '> Target text here'],
  ['table', '| Name | Flag |\n| --- | --- |\n| Target text here | x |'],
])('checks just the replacement once for a large page with %s', (_kind, body) => {
  const component = note(body);
  const loaded = load(`${component}\n\n__untouched__\n\n${largePadding}`);
  loaded.doc.descendants((node, pos) => {
    if (node.text?.startsWith('Target')) editor.view.dispatch(editor.state.tr.insertText('New ', pos));
  });
  const { markdown } = editor.storage as unknown as { markdown: { parser: { parse(text: string): string } } };
  const parse = vi.spyOn(markdown.parser, 'parse');
  const candidate = vi.spyOn(componentSource, 'checkedComponentSource');
  try {
    const result = emitPreservingSource(editor, loaded);
    expect(candidate).toHaveBeenCalledTimes(1);
    expect(parse.mock.calls.map(([source]) => source)).toEqual([component.replace('Target', 'New Target')]);
    expect(result.markdown).toBe(loaded.source.replace('Target', 'New Target'));
  } finally {
    candidate.mockRestore();
    parse.mockRestore();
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
  const bounded = vi.spyOn(componentSource, 'checkedComponentSource').mockReturnValue(undefined);
  try {
    return emitPreservingSource(editor, loaded);
  } finally {
    disabled.mockRestore();
    bounded.mockRestore();
  }
}

// The page splice owns footnote labels, including escaped labels that the
// editor displays differently. A successful reparse alone cannot restore them.
it.each([
  ['only the component', true, false],
  ['only the footnote', false, true],
  ['the component and the footnote', true, true],
] as const)('keeps footnote handling when editing %s', (_name, child, note) => {
  for (const label of ['1', 'a\\]b']) {
    const call = `Read this[^${label}].`;
    const definition = `[^${label}]: See the _guide_.`;
    const loaded = load(`${call}\n\n<Note>\n  Text\n</Note>\n\n${definition}\n`);
    const insertBefore = (text: string) => {
      let at = -1;
      editor.state.doc.descendants((node, pos) => {
        if (node.text?.includes(text)) at = pos + node.text.indexOf(text);
      });
      expect(at).toBeGreaterThan(0);
      editor.view.dispatch(editor.state.tr.insertText('New ', at));
    };
    if (child) insertBefore('Text');
    if (note) insertBefore('See');
    const candidate = vi.spyOn(componentSource, 'editedComponentSource');
    const saved = emitPreservingSource(editor, loaded);
    try {
      expect(candidate).toHaveReturnedWith(undefined);
    } finally {
      candidate.mockRestore();
    }
    expect(saved).toEqual(baseline(loaded));
    expect(saved.markdown).toContain(call);
    expect(saved.markdown).toContain(child ? 'New Text' : 'Text');
    expect(saved.markdown).toContain(note ? `[^${label}]: New See` : definition);
  }
});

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

const numbered = (text: string) => `1. Step\n\n    <Note>\n    ${text}\n    </Note>`;
const bullet = (text: string) => `- item\n\n  <Note>\n    ${text}\n  </Note>`;

function changeText(source: string, target: string, at: number, removed: number, added: string) {
  const loaded = load(source);
  let start = -1;
  loaded.doc.descendants((node, pos) => {
    if (node.text?.startsWith(target)) start = pos;
  });
  expect(start).toBeGreaterThan(0);
  editor.view.dispatch(editor.state.tr.insertText(added, start + at, start + at + removed));
  const visible = editor.state.doc.nodeAt(start)?.text?.split('\n')[0];
  return { loaded, saved: emitPreservingSource(editor, loaded).markdown, visible };
}

it.each(['\n', '\r\n'])('shows the original characters in list notes with %j endings', (ending) => {
  for (const [page, target, count, added, shown] of [
    [numbered('Run 5 * 3 if a < b'), 'Run', 0, 'New ', 'New Run 5 * 3 if a < b'],
    [bullet('Text'), 'Text', 0, '5 * 3 ', '5 * 3 Text'],
    [numbered('Run a_ b [x]'), 'Run', 1, '', 'un a_ b [x]'],
  ] as const) {
    const { loaded, saved } = changeText(page.replaceAll('\n', ending), target, 0, count, added);
    const text = [...readerNodes(readerTree(saved))].filter((node) => node.type === 'text').map((node) => node.value);
    expect.soft(text).toContain(shown);
    expect.soft(readerBlocks(saved)).toEqual(readerBlocks(baseline(loaded).markdown));
  }
});

it.each([
  '<Unknown>\n  Text here\n</Unknown>\n\nText here',
  '<Tabs>\n<Tab title="A">\n  Text here\n</Tab>\n<Tab title="B">\n  Text here\n</Tab>\n</Tabs>',
  '<Note>\n<Unknown>\n  Text here\n</Unknown>\n\nText here\n</Note>',
])('never puts a trailing space into an earlier copy of the edited text in %s', (source) => {
  const { loaded, saved } = changeText(source, 'Text here', 9, 0, ' ');
  if (source.startsWith('<Note>')) {
    expect(saved).toContain('<Unknown>\n  Text here\n</Unknown>');
    expect(saved).toBe(baseline(loaded).markdown);
    return;
  }
  const last = source.lastIndexOf('Text here');
  expect(saved.slice(0, last)).toBe(source.slice(0, last));
  expect(saved.slice(last)).toBe(source.slice(last).replace('Text here', 'Text here '));
});

const punctuation = '*_[]<>&~\\|#`';

// The regular save is the reference here. Keep an asterisk in both list
// paragraphs so even a deletion can leave text that needs escaping.
const ordinary = [
  'Text\n\n<Note>Other</Note>',
  '<Note>\n  Text\n</Note>',
  numbered('Text 5 * 3'),
  bullet('Text 5 * 3'),
  '<Note>\n  <Note>\n  Text\n  </Note>\n</Note>',
  '<Tabs>\n<Tab title="A">\n  Text\n</Tab>\n</Tabs>',
];

// The regular writer changes unrelated content in these four #1245 pages.
// Use the original reader tree instead, changing only the edited node's
// visible string. Comparing the full tree also pins its original block type.
const damaged = [
  '<Note>\n    Text\n\n    <Unknown>\n      foo\n    </Unknown>\n</Note>',
  '<Tabs>\n  <Tab>\n    <Note>\n    Text\n    </Note>\n  </Tab>\n</Tabs>',
  tabs,
  'Lead\n\n- item\n\n  <Note>\n    Text\n  </Note>',
];

it('checks generated edits at the start, middle and end of paragraphs and code samples', () => {
  let cases = 0;
  for (const page of [...ordinary, ...damaged]) {
    const target = page.startsWith('Lead') ? 'Lead' : page.includes('Text 5 * 3') ? 'Text 5 * 3' : 'Text';
    for (const at of [0, Math.floor(target.length / 2), target.length]) {
      for (const [removed, added] of [
        [1, ''],
        ...[...punctuation].flatMap((character) => [
          [0, character],
          [1, character],
        ]),
      ] as [number, string][]) {
        const offset = Math.min(at, target.length - removed);
        const { loaded, saved, visible } = changeText(page, target, offset, removed, added);
        const label = JSON.stringify({ page, offset, removed, added });
        if (ordinary.includes(page)) {
          const original = baseline(loaded).markdown;
          if (saved !== original) expect.soft(readerBlocks(saved), label).toEqual(readerBlocks(original));
        } else {
          expect(visible, label).toBeDefined();
          const expected = readerBlocks(page).map((block) => block.replace(target, () => JSON.stringify(visible).slice(1, -1)));
          expect.soft(readerBlocks(saved), label).toEqual(expected);
        }
        cases++;
      }
    }
  }
  // Delete punctuation in a real indented code block, four spaces past the tab margin.
  const codeTabs = tabs.replace('    Text', '    Example\n\n        Text');
  for (const character of punctuation) {
    for (const at of [0, 2, 4]) {
      const initial = 'Text'.slice(0, at) + character + 'Text'.slice(at);
      const { saved, visible } = changeText(codeTabs.replace('Text', initial), initial, at, 1, '');
      expect(visible).toBe('Text');
      expect(saved).toBe(codeTabs);
      expect(readerBlocks(saved)).toEqual(readerBlocks(codeTabs));
      cases++;
    }
  }
  expect(cases).toBe(786);
}, 60_000);
it.each([
  ['another note', 'Te&#120;t here\n\n<Note>\n  Text here\n</Note>', '<Note>\n  Text here\n</Note>'],
  ['the same note', '<Note>\nTe&#120;t here\n\nText here\n</Note>', 'Text here\n</Note>'],
  ['an unknown block', '<Note>\nTe&#120;t here\n\n<Unknown>\n  Text here\n</Unknown>\n</Note>', '<Unknown>\n  Text here\n</Unknown>'],
])('keeps the later copy in %s untouched when a space is typed after a decoded entity', (_name, source, untouched) => {
  const loaded = load(source);
  let start = -1;
  loaded.doc.descendants((node, pos) => {
    if (node.text === 'Text here' && start === -1) start = pos;
  });
  expect(start).toBeGreaterThan(0);
  editor.view.dispatch(editor.state.tr.insertText(' ', start + 'Text here'.length));
  const { markdown } = emitPreservingSource(editor, loaded);
  expect(markdown).toContain(untouched);
  expect(markdown).toBe(baseline(loaded).markdown);
});
