// @vitest-environment jsdom
import { readerBlocks, readerNodes, readerTree } from '@nibleaf/shared/testing/reader-tree';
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
  expect(saved).toBe(source.replace('Use', 'Please Use'));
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

it.each([
  '<Card\n  title="SDK"\n>\n    Use the SDK.\n</Card>',
  '<Note>\n{/* todo */}\n    Use the SDK.\n</Note>',
  '<Note>\n{/* first line\n   second line */}\n    Use the SDK.\n</Note>',
  '<Note>\n    Use the SDK.\n\n    {show && (\n      <Widget />\n    )}\n</Note>',
  '<Tabs>\n  <Tab>\n    <Note>\n    Use the SDK.\n    </Note>\n  </Tab>\n</Tabs>',
  '<Tabs>\n  <Tab>\n      <Note>\n    Use the SDK.\n      </Note>\n  </Tab>\n</Tabs>',
  '<Note>\n    Use the SDK.\n\n    <Card>\n      <div>Raw</div>\n    </Card>\n</Note>',
  '<Note>\n    Use the SDK.\n\n    <Unknown>\n      foo\n    </Unknown>\n</Note>',
])('edits the paragraph in %s without rewriting its neighbors', (source) => {
  const original = load(source);
  const { position } = inspect();
  expect(position).toBeGreaterThan(0);
  editor.commands.insertContentAt(position, 'Please ');
  const saved = emitPreservingSource(editor, original).markdown;
  expect(saved).toBe(source.replace('Use', 'Please Use'));
  expect([...readerNodes(readerTree(saved))].filter((n) => n.type === 'code')).toEqual([]);
  expect(load(saved).doc.textContent).toContain('Please Use the SDK.');
});

it('keeps indentation between lines when the example starts left of the fence', () => {
  const source = '<Tab title="A">\n    ~~~python\ndef f():\n    return 1\n    ~~~\n</Tab>';
  const original = load(source);
  const expected = ['def f():\n    return 1'];
  expect(inspect().code).toEqual(expected);
  expect([...readerNodes(readerTree(source))].flatMap((n) => (n.type === 'code' ? [n.value] : []))).toEqual(expected);
  expect(emitPreservingSource(editor, original).markdown).toBe(source);
});

it.each(['def f():\n    return 1', '        def f():\n            return 1'])(
  'keeps relative whitespace in a sample deeper than the paragraph above it (%s)',
  (body) => {
    const source = ['<Note>', '    Use the SDK.', '', '        ~~~python', body, '        ~~~', '</Note>'].join('\n');
    const expected = ['def f():\n    return 1'];
    const original = load(source);
    expect([...readerNodes(readerTree(source))].flatMap((n) => (n.type === 'code' ? [n.value] : []))).toEqual(expected);
    expect(inspect().code).toEqual(expected);
    editor.commands.insertContentAt(inspect().position, 'Please ');
    const saved = emitPreservingSource(editor, original).markdown;
    expect(saved).toBe(source.replace('Use', 'Please Use'));
    load(saved);
    expect(inspect().code).toEqual(expected);
  },
);

const bodies = [
  'Text',
  'Text\n\nSecond',
  'Text\n\n- first\n- next',
  'Text\n\n~~~py\ndef f():\n    return 1\n~~~',
  'Text\n\n<Unknown>\n  raw\n</Unknown>',
  'Text\n\n<Tip>\n  Child\n</Tip>',
  '- Text\n\n  <Tip>\n    Child\n  </Tip>\n\n- next',
  '1. Text\n\n   ~~~py\n   def f():\n       return 1\n   ~~~\n\n   after\n\n1. next',
];
function* layouts() {
  for (const unit of ['', '  ', '    ', '\t']) {
    for (const depth of [1, 2, 3]) {
      for (const container of ['', '  ', '> ']) {
        for (const open of ['<Card title="A">', '<Card\n  title="A"\n>', '<Card title="A">\n{/* todo */}']) {
          for (const body of bodies) {
            const pad = (s: string) =>
              s
                .split('\n')
                .map((line) => (line ? unit + line : ''))
                .join('\n');
            let block = [open, pad(body), '</Card>'].join('\n');
            for (let n = 1; n < depth; n++) block = ['<Note>', pad(block), '</Note>'].join('\n');
            const source =
              (container === '  ' ? '- item\n\n' : '') +
              block
                .split('\n')
                .map((line) => (line ? container + line : container.trimEnd()))
                .join('\n');
            yield source;
          }
        }
      }
    }
  }
}
it('keeps the same text, code and untouched blocks across component layouts', () => {
  let count = 0;
  for (const source of layouts()) {
    const original = load(source);
    expect(emitPreservingSource(editor, original).markdown, source).toBe(source);
    let position = -1;
    original.doc.descendants((node, pos, parent) => {
      if (node.text === 'Text' && parent?.type.name === 'paragraph') position = pos;
    });
    expect(position, source).toBeGreaterThan(0);
    const code = source.includes('~~~') ? ['def f():\n    return 1'] : [];
    expect(inspect().code, source).toEqual(code);
    const nodes = [...readerNodes(readerTree(source))];
    expect(
      nodes.some((node) => node.type === 'text' && node.value === 'Text'),
      source,
    ).toBe(true);
    expect(
      nodes.flatMap((node) => (node.type === 'code' ? [node.value] : [])),
      source,
    ).toEqual(code);
    editor.commands.insertContentAt(position, 'New ');
    const expected = source.replace('Text', 'New Text');
    const edited = editor.state.doc;
    const saved = emitPreservingSource(editor, original).markdown;
    expect(saved, source).toBe(expected);
    for (const output of [saved, getMarkdown(editor)]) {
      expect(readerBlocks(output), source).toEqual(readerBlocks(expected));
      const reopened = load(output);
      expect(reopened.doc.toString(), `${source}\n${output}`).toBe(edited.toString());
      expect(inspect().code, source).toEqual(code);
      count++;
    }
  }
  expect(count).toBe(1728);
}, 60_000);

it('keeps the sample as code when deleting the last paragraph removes the indentation reference', () => {
  const source = '<Note>\n\nText\n\n    sample\n\n</Note>';
  const original = load(source);
  const paragraph = original.doc.firstChild?.firstChild;
  if (!paragraph) throw new Error('Missing paragraph');
  editor.view.dispatch(editor.state.tr.delete(1, 1 + paragraph.nodeSize));
  const saved = emitPreservingSource(editor, original).markdown;
  expect([...readerNodes(readerTree(saved))].flatMap((n) => (n.type === 'code' ? [n.value] : []))).toEqual(['sample']);
  load(saved);
  expect(inspect().code).toEqual(['sample']);
});

it.each(['Note', 'Card', 'Step'])('keeps a nested component inside its list item in %s', (tag) => {
  for (const indent of ['', '  ', '    ']) {
    for (const marker of ['- ', '1. ']) {
      const item = indent + ' '.repeat(marker.length);
      const body = [`${indent + marker}Alpha`, '', `${item}<Tip>`, `${item}  Inside`, `${item}</Tip>`, '', `${indent + marker}Beta`];
      const block = [`<${tag}>`, ...body, `</${tag}>`].join('\n');
      const source = tag === 'Step' ? `<Steps>\n${block}\n</Steps>` : block;
      for (const word of ['Alpha', 'Beta']) {
        const original = load(source);
        let position = -1;
        original.doc.descendants((node, pos) => {
          if (node.text === word) position = pos;
        });
        expect(position, source).toBeGreaterThan(0);
        expect(original.doc.toString(), source).toContain('callout(paragraph("Inside"))');
        editor.commands.insertContentAt(position, 'ZZ');
        const saved = emitPreservingSource(editor, original).markdown;
        expect(saved, source).toBe(source.replace(word, `ZZ${word}`));
        expect(load(saved).doc.toString()).toBe(original.doc.toString().replace(word, `ZZ${word}`));
      }
    }
  }
});
