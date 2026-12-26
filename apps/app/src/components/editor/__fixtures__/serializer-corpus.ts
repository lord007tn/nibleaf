/*
 * A seeded corpus of editor documents for the serializer differential (#612):
 * pages built from the shapes the save path handles specially (fences in lists,
 * quotes and components, hard-wrapped paragraphs, MDX components, tables, nested
 * containers, RTL text), each loaded into the editor and, for most, edited the
 * way a writer would before it is saved. The same seed always gives the same
 * pages and edits, so main's output for each can be recorded once and compared
 * byte for byte (serializer-differential.generate.mjs).
 */

export const SERIALIZER_CORPUS_SEED = 0x6_12_5e_ed;
export const SERIALIZER_CORPUS_SIZE = 1000;

/** An edit applied to the loaded page before it is saved, at positions picked from the seed. */
export type CorpusEdit =
  | { kind: 'insert'; at: number; text: string }
  | { kind: 'bold' | 'italic' | 'strike' | 'code' | 'delete'; from: number; length: number }
  | { kind: 'split'; at: number }
  | { kind: 'language'; index: number; language: string };

export interface CorpusCase {
  index: number;
  source: string;
  edits: CorpusEdit[];
}

/** mulberry32: small, fast and the same everywhere. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const WORDS = [
  'the',
  'page',
  'editor',
  'saves',
  'Markdown',
  'with',
  '**bold**',
  '*italic*',
  '~~gone~~',
  '`code`',
  '[a link](/guide)',
  '[external](https://example.com/a_b)',
  'snake_case_name',
  'a*b',
  'tab\there',
  // A `!` right before a link, which the serializer escapes, and an image after a word.
  'Wow\\![a link](/x)',
  'See![an image](/x.png)',
  '**bold at the end**',
  'دليل',
  // Astral characters, which markdown-it reads as surrogate pairs around a delimiter.
  '🚀',
  '**🚀**',
  'المحرر',
  'يحفظ',
  'الصفحة',
  '<kbd>K</kbd>',
  '{value}',
  '2 < 3',
  'x_y_z',
  '#hash',
  '\\*escaped\\*',
];
const LANGUAGES = ['js', 'ts', 'bash', 'md', 'python', ''];

/**
 * Blocks whose meaning is on another line, for the source guard (source-splice.ts): link
 * definitions, used and unused, footnotes and setext headings. Labels are the page's own.
 */
function referenceBlocks(next: () => number): string[] {
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
  const blocks: string[] = [];
  for (let label = 1; label <= 1 + Math.floor(next() * 3); label++) {
    const text = pick(['the page', 'دليل', 'snake_case', '_words_']);
    blocks.push(
      ...pick([
        [`See [${text}][r${label}] first.`, `[r${label}]: https://example.com/r${label}`],
        [`See [r${label}] and [${text}][R${label}].`, `[r${label}]: /r${label} "A title"`],
        [`![${text}][r${label}]`, `[r${label}]: </r ${label}.png>`],
        [`Keys expire.[^${label}]`, `[^${label}]: After ninety ${text}.`],
        [`Keys expire.[^${label}]`, `[^${label}]: See [${text}](/guide), ${text}.\n\n    ${text} again.`],
        [`See the spec.[^${label}]`, `[^${label}]: https://example.com/spec-${label}`],
        [`See the spec.[^n${label}] And more.[^n${label}]`, `[^n${label}]: Soon`],
        [`Keys expire.[^a${label}][^b${label}]`, `[^a${label}]: After ninety ${text}.`, `[^b${label}]: Sooner on ${text}.`],
        [`Keys expire.[^${label}]`, `~~~md\nKeys expire.[^${label}]\n~~~`, `[^${label}]: After ninety ${text}.`],
        [`~~~\n[r${label}]\n~~~`, `See [${text}][r${label}] first.`, `[r${label}]: /r${label}`],
        [`* Listed.[^${label}]\n* Two\n\n  [^${label}]: In a list, ${text}.`],
        [`* Listed.[^${label}]\n* Two`, `[^${label}]: Under a list, ${text}.`],
        [`> Quoted.[^${label}]\n>\n> [^${label}]: In a quote, ${text}.`],
        [`Keys expire.[^${label}]`, `> _Quoted_.\n>\n> [^${label}]: In a quote, ${text}.`],
        [`Keys.[^a${label}]`, `Locks.[^b${label}]`, `[^a${label}]: First ${text}.\n[^b${label}]: Second ${text}.`],
        [`Keys expire.[^${label}]`, `[^${label}]: First ${text}.\n\n    Then[^n${label}] ${text}.`, `[^n${label}]: Nested ${text}.`],
        [`[r${label}]: /unused\n[//]: # (a comment)`],
        [`A ${text} title\n===`],
        [`A ${text} section\n---`],
      ]),
    );
  }
  return blocks;
}

/** Short pages with a footnote nothing calls right above one that is called, and some text deleted: now and then, that call. */
function uncalledAbovePages(next: () => number, from: number): CorpusCase[] {
  return Array.from({ length: 150 }, (_, page) => ({
    index: from + page,
    source: `${['Use _short_ names.', 'Keys expire.[^low]', ...referenceBlocks(next), '[^up]: Old note.\n[^low]: After ninety days.'].join('\n\n')}\n`,
    edits: [{ kind: 'delete', from: Math.floor(next() * 1e6), length: 1 + Math.floor(next() * 16) }],
  }));
}

/**
 * `references` adds `referenceBlocks` to each page, from a random stream of their own: the
 * recorded pages and edits stay as they are without it. It also adds `uncalledAbovePages`
 * after them.
 */
export function serializerCorpus(seed = SERIALIZER_CORPUS_SEED, size = SERIALIZER_CORPUS_SIZE, { references = false } = {}): CorpusCase[] {
  const next = random(seed);
  const nextReference = random(seed ^ 0x5_0c_e5);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
  const chance = (p: number) => next() < p;
  const words = (count: number) => Array.from({ length: count }, () => pick(WORDS)).join(' ');

  const wrapped = () => {
    const lines = Array.from({ length: 1 + Math.floor(next() * 4) }, () => words(3 + Math.floor(next() * 6)));
    // A hard break (two spaces or a backslash) now and then.
    return lines.map((line, i) => (i < lines.length - 1 && chance(0.1) ? `${line}${pick(['  ', '\\'])}` : line)).join('\n');
  };
  const fence = (depth: number): string => {
    const marker = pick(['```', '~~~', '````']);
    const indent = chance(0.2) ? pick([' ', '  ', '\t']) : '';
    const body = Array.from({ length: Math.floor(next() * 4) }, () =>
      pick(['const a = 1;', '\tindented', '', '  two', '<Card title="x" />', '| a | b |', '```']),
    ).join('\n');
    const closer = chance(0.1) ? `${marker}\`` : marker;
    const open = `${indent}${marker}${pick(LANGUAGES)}${chance(0.1) ? ' title="x"' : ''}`;
    return depth === 0 && chance(0.05) ? `${open}\n${body}` : `${open}\n${body}${body ? '\n' : ''}${indent}${closer}`;
  };
  const table = () => {
    const columns = 1 + Math.floor(next() * 3);
    const row = () => `| ${Array.from({ length: columns }, () => pick(['a', 'b \\| c', '**x**', '`y`', 'دليل', ''])).join(' | ')} |`;
    const delimiter = `| ${Array.from({ length: columns }, () => pick(['---', ':---', ':---:', '---:'])).join(' | ')} |`;
    return [row(), delimiter, ...Array.from({ length: 1 + Math.floor(next() * 3) }, row)].join('\n');
  };
  const indentLines = (text: string, first: string, rest: string) =>
    text
      .split('\n')
      .map((line, i) => (i === 0 ? first : line === '' ? '' : rest) + line)
      .join('\n');

  const block = (depth: number): string => {
    const roll = next();
    if (depth < 3 && roll < 0.12) {
      // A list: bullet, ordered or task, tight or loose, items holding blocks.
      const ordered = chance(0.3);
      const task = !ordered && chance(0.2);
      const loose = chance(0.3);
      const start = ordered ? pick([1, 3, 10]) : 0;
      const items = Array.from({ length: 1 + Math.floor(next() * 3) }, (_, i) => {
        const marker = ordered ? `${start + i}. ` : task ? `- [${pick([' ', 'x'])}] ` : `${pick(['-', '*', '+'])} `;
        const body = chance(0.25) ? fence(depth + 1) : [block(depth + 1), ...(chance(0.3) ? [block(depth + 1)] : [])].join('\n\n');
        return indentLines(body, marker, ' '.repeat(marker.length));
      });
      return items.join(loose ? '\n\n' : '\n');
    }
    if (depth < 3 && roll < 0.2) {
      const inner = [block(depth + 1), ...(chance(0.4) ? [block(depth + 1)] : [])].join('\n\n');
      return indentLines(inner, '> ', '> ').replace(/^> $/gm, '>');
    }
    if (depth < 3 && roll < 0.3) {
      const inner = [block(depth + 1), ...(chance(0.4) ? [fence(depth + 1)] : [])].join('\n\n');
      return pick([
        `<Note>\n\n${inner}\n\n</Note>`,
        `<Card title="${pick(['Start', 'ابدأ', 'A & B'])}" icon="rocket">\n\n${inner}\n\n</Card>`,
        `<Steps>\n<Step title="One">\n\n${inner}\n\n</Step>\n<Step title="Two">\n\n${words(4)}\n\n</Step>\n</Steps>`,
        `<Tabs>\n<Tab title="A">\n\n${inner}\n\n</Tab>\n</Tabs>`,
        `<AccordionGroup>\n<Accordion title="Q">\n\n${inner}\n\n</Accordion>\n</AccordionGroup>`,
        `<CodeGroup>\n\n${fence(depth + 1)}\n\n${fence(depth + 1)}\n\n</CodeGroup>`,
        `> [!${pick(['NOTE', 'TIP', 'WARNING'])}]\n${indentLines(inner, '> ', '> ').replace(/^> $/gm, '>')}`,
        `<Callout type="info">\n\n${inner}\n\n</Callout>`,
      ]);
    }
    if (roll < 0.45) return fence(depth);
    if (roll < 0.52) return table();
    if (roll < 0.58) return `${'#'.repeat(1 + Math.floor(next() * 3))} ${words(2 + Math.floor(next() * 3))}`;
    if (roll < 0.62)
      return pick([
        '![A diagram](https://example.com/a.png)',
        '<img src="https://example.com/b.png" alt="B" width="200" />',
        '---',
        '<Foo bar="1" />',
        '<div class="x">\n<p>raw</p>\n</div>',
        '<!-- a comment -->',
        '<iframe src="https://www.youtube.com/embed/abcdefghijk"></iframe>',
        'Inline <Tooltip tip="hi">word</Tooltip> and <Icon icon="star" /> here.',
        '$$\nx^2\n$$',
      ]);
    return wrapped();
  };

  const cases: CorpusCase[] = [];
  for (let index = 0; index < size; index++) {
    const blocks = Array.from({ length: 1 + Math.floor(next() * 8) }, () => block(0));
    if (references) {
      const added = referenceBlocks(nextReference);
      // In order, so that a definition can be far from what uses it.
      let at = 0;
      for (const block of added) {
        at += Math.floor(nextReference() * (blocks.length - at + 1));
        blocks.splice(at++, 0, block);
      }
    }
    const source = blocks.join(pick(['\n\n', '\n\n', '\n\n\n'])) + pick(['', '\n', '\n\n']);
    const edits: CorpusEdit[] = [];
    // About a third of the pages are saved as loaded; the rest get one to three edits.
    const count = chance(0.33) ? 0 : 1 + Math.floor(next() * 3);
    for (let e = 0; e < count; e++) {
      const kind = pick(['insert', 'insert', 'bold', 'italic', 'strike', 'code', 'delete', 'split', 'language'] as const);
      const at = next();
      if (kind === 'insert')
        edits.push({ kind, at: Math.floor(at * 1e6), text: pick(['x', ' ', 'new words', '**', '[', '!', 'دليل', '\\', '`', '|']) });
      else if (kind === 'split') edits.push({ kind, at: Math.floor(at * 1e6) });
      else if (kind === 'language') edits.push({ kind, index: Math.floor(at * 1e6), language: pick(LANGUAGES) });
      else edits.push({ kind, from: Math.floor(at * 1e6), length: 1 + Math.floor(next() * 12) });
    }
    cases.push({ index, source, edits });
  }
  if (references) cases.push(...uncalledAbovePages(random(seed ^ 0x0_ca_11), size));
  return cases;
}

/** The editor surface the differential drives: `buildEditorExtensions` and friends from tiptap-editor.tsx. */
export interface DifferentialEditor {
  commands: {
    setContent(content: string, options?: { emitUpdate?: boolean }): boolean;
    setTextSelection(position: number | { from: number; to: number }): boolean;
    insertContent(content: string): boolean;
    toggleBold(): boolean;
    toggleItalic(): boolean;
    toggleStrike(): boolean;
    toggleCode(): boolean;
    deleteSelection(): boolean;
    splitBlock(): boolean;
    updateAttributes(type: string, attributes: Record<string, unknown>): boolean;
  };
  state: {
    doc: {
      content: { size: number };
      descendants(
        f: (node: { isText: boolean; isTextblock: boolean; nodeSize: number; type: { name: string } }, pos: number) => boolean | undefined,
      ): void;
    };
  };
}

/** Text positions in the document, in order: where an edit can land. */
function textPositions(editor: DifferentialEditor): number[] {
  const positions: number[] = [];
  editor.state.doc.descendants((node, pos) => {
    // These recorded edits target the page's body. File names were attributes
    // when the baseline was recorded; #670's new text must not move the edit
    // schedule onto different characters. File-name editing has its own tests.
    if (node.type.name === 'mdxFile') return false;
    if (node.isText) for (let offset = 0; offset <= node.nodeSize; offset++) positions.push(pos + offset);
    return true;
  });
  return positions;
}

/** Apply `edits` the way the editor's commands would for a writer. An edit that
 *  can't apply where it lands (no text, a node that refuses it) is skipped. */
export function applyCorpusEdits(editor: DifferentialEditor, edits: readonly CorpusEdit[]): void {
  for (const edit of edits) {
    const positions = textPositions(editor);
    if (positions.length === 0) return;
    try {
      if (edit.kind === 'language') {
        const blocks: number[] = [];
        editor.state.doc.descendants((node, pos) => {
          if (node.type.name === 'codeBlock') blocks.push(pos + 1);
          return true;
        });
        const at = blocks[edit.index % Math.max(1, blocks.length)];
        if (at === undefined) continue;
        editor.commands.setTextSelection(at);
        editor.commands.updateAttributes('codeBlock', { language: edit.language || null });
        continue;
      }
      if (edit.kind === 'insert' || edit.kind === 'split') {
        editor.commands.setTextSelection(positions[edit.at % positions.length] as number);
        if (edit.kind === 'insert') editor.commands.insertContent(edit.text);
        else editor.commands.splitBlock();
        continue;
      }
      const startIndex = edit.from % positions.length;
      const from = positions[startIndex] as number;
      const to = positions[Math.min(positions.length - 1, startIndex + edit.length)] as number;
      if (to <= from) continue;
      editor.commands.setTextSelection({ from, to });
      if (edit.kind === 'bold') editor.commands.toggleBold();
      else if (edit.kind === 'italic') editor.commands.toggleItalic();
      else if (edit.kind === 'strike') editor.commands.toggleStrike();
      else if (edit.kind === 'code') editor.commands.toggleCode();
      else editor.commands.deleteSelection();
    } catch {
      // Positions inside atoms and node views can refuse a selection; the page is saved as it is.
    }
  }
}

/**
 * The corpus pages (by index) whose edits toggle code over part of a link (#660).
 * Main's code mark kept every other mark out, so adding code to linked text
 * dropped the link there; the editor's keeps it. These pages save differently
 * from main's recorded output, and only because of that: replayed with main's
 * toggle (`withMainCodeToggle`), each saves exactly as main did. The list is
 * exact, so a page that starts differing for another reason fails the suites.
 */
export const CODE_TOGGLE_KEEPS_LINK_PAGES: readonly number[] = [109, 123, 143, 184, 194, 265, 283, 322, 337, 517, 550, 560, 776, 889];

/** An editor whose commands can also set and unset a mark by name, and say if one is active. */
export interface MarkEditor extends DifferentialEditor {
  commands: DifferentialEditor['commands'] & { setMark(name: string): boolean; unsetMark(name: string): boolean };
  isActive(name: string): boolean;
}

/**
 * `editor` with main's code toggle (#660): TipTap's `toggleMark`, removing code
 * where it is active and otherwise setting it, with the link taken off the range
 * first, as main's code mark (`excludes: '_'`) did when it was added. Every other
 * command is the editor's own. TipTap's `commands` holds the transaction it was
 * read with, so each read here reads the editor's afresh.
 */
export function withMainCodeToggle(editor: MarkEditor): DifferentialEditor {
  return {
    get commands() {
      return {
        ...editor.commands,
        toggleCode: () => {
          if (editor.isActive('code')) return editor.commands.toggleCode();
          editor.commands.unsetMark('link');
          return editor.commands.setMark('code');
        },
      };
    },
    get state() {
      return editor.state;
    },
  };
}
