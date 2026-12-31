import { type MdxNode, parseMdxWithRanges } from '@nibleaf/shared/mdx-tokens';
import { readerBlocks } from '@nibleaf/shared/reader-blocks';
import { MDX_BLOCK_TAGS } from '@nibleaf/shared/reader-markdown';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { LoadedPage } from './source-splice';

const components = new Set(MDX_BLOCK_TAGS.map((name) => name.toLowerCase()));
type Span = { start: number; end: number };
type Line = Span & { offset: number };

// Keep locations on the loaded page only. Clipboard HTML, undo steps and
// dragged nodes never receive a source attribute.
const locations = new WeakMap<LoadedPage, Map<PMNode, Line[]>>();

function locate(loaded: LoadedPage) {
  const cached = locations.get(loaded);
  if (cached) return cached;
  const result = new Map<PMNode, Line[]>();
  locations.set(loaded, result);
  const { source } = loaded;
  const { nodes, ranges } = parseMdxWithRanges(source, components);
  const spans: Span[] = [];
  let hasComponent = false;
  const collect = (node: MdxNode) => {
    if (node.kind === 'element') {
      if (components.has(node.name)) hasComponent = true;
      node.children.forEach(collect);
    } else if (node.kind === 'text' || node.kind === 'code') {
      const span = ranges.get(node);
      if (span) spans.push(span);
    }
  };
  nodes.forEach(collect);
  if (!hasComponent) return result;

  // Match literal lines in document order, skipping component attributes,
  // expressions and generated markup. These are only candidate locations:
  // the caller checks the whole document after substituting the edit.
  let cursor = 0;
  let index = 0;
  // Bound failed searches for text the parser introduced or decoded.
  let budget = source.length * 4;
  loaded.doc.descendants((node) => {
    if (!node.text) return;
    const lines: Line[] = [];
    for (const line of node.text.matchAll(/[^\n]+/g)) {
      if (budget <= 0) return;
      let at = index;
      let start = cursor;
      while (true) {
        start = source.indexOf(line[0], start);
        if (start < 0) break;
        while ((spans[at]?.end ?? Number.POSITIVE_INFINITY) <= start) at++;
        const span = spans[at];
        if (!span) {
          start = -1;
          break;
        }
        if (span.start <= start && start + line[0].length <= span.end) break;
        start = start < span.start ? span.start : span.end;
      }
      budget -= (start < 0 ? source.length : start) - cursor;
      if (start < 0) continue;
      const end = start + line[0].length;
      lines.push({ start, end, offset: line.index });
      cursor = end;
      index = at;
    }
    if (lines.length) result.set(node, lines);
  });
  return result;
}

// A code block can include editor placeholders and generated closing tags
// on later lines. Only take the changed line from the writer's fenced body.
function writtenLine(block: PMNode, written: string, offset: number) {
  if (block.type.name === 'paragraph') return written;
  if (block.type.name !== 'codeBlock') return;
  const body = written.slice(written.indexOf('\n') + 1, written.lastIndexOf('\n'));
  if (body !== block.textContent) return;
  return body.slice(offset).split('\n', 1)[0];
}

/** Preserve the surrounding source for in-place typing. A structural change
 * (including moving or duplicating a block) uses the normal block writer. */
export function editedComponentSource(
  loaded: LoadedPage,
  doc: PMNode,
  serialize: (block: PMNode) => string,
  parse: (source: string) => PMNode,
): string | undefined {
  if (!loaded.source.includes('<') || loaded.source.includes('[^')) return;
  const originals = new Map<PMNode, number>();
  loaded.doc.descendants((node, pos) => {
    originals.set(node, pos);
  });
  let checkedSpace = false;
  const edits: (Span & { value: string })[] = [];
  const visit = (before: PMNode, after: PMNode, parent?: PMNode): boolean => {
    if (before === after) return true;
    if (originals.has(after)) return false;
    if (!before.sameMarkup(after) || before.childCount !== after.childCount) return false;
    if (before.isText) {
      const old = before.text ?? '';
      const value = after.text ?? '';
      if (old === value) return true;
      let start = 0;
      while (start < old.length && old[start] === value[start]) start++;
      let end = old.length;
      let tail = value.length;
      while (end > start && tail > start && old[end - 1] === value[tail - 1]) {
        end--;
        tail--;
      }
      const line = locate(loaded)
        .get(before)
        ?.find((item) => item.offset <= start && end <= item.offset + item.end - item.start);
      if (!line) return false;
      if (parent?.childCount !== 1 || value.slice(start, tail).includes('\n')) return false;
      const replacement = writtenLine(parent, serialize(parent), line.offset);
      if (replacement === undefined || replacement.includes('\n')) return false;
      // Opaque children can contain the same words without a corresponding
      // editor text node. The first match may belong to one of them, and
      // the whitespace-tolerant reparse cannot distinguish a moved space.
      const literal = loaded.source.slice(line.start, line.end);
      if (loaded.source.indexOf(literal, line.start + 1) !== -1) return false;
      // A decoded entity can make the first literal match a later copy.
      // When trimming would hide the entire edit, check the proposed position
      // with a visible character in a temporary parse of the original page.
      if (literal.trimEnd() === value.slice(line.offset).split('\n', 1)[0]?.trimEnd()) {
        const pos = originals.get(before);
        if (pos === undefined || checkedSpace) return false; // At most one extra parse per save.
        checkedSpace = true;
        const probe = `${loaded.source.slice(0, line.end)}x${loaded.source.slice(line.end)}`;
        const at = line.offset + literal.length;
        if (parse(probe).nodeAt(pos)?.text !== `${old.slice(0, at)}x${old.slice(at)}`) return false;
      }
      const from = loaded.source.lastIndexOf('\n', line.start - 1) + 1;
      const to = loaded.source.indexOf('\n', line.end);
      const prefix = loaded.source.slice(from, line.start);
      const suffix = loaded.source.slice(line.end, to < 0 ? undefined : to).replace(/\r$/, '');
      // Compare only the edited line: a neighboring line in the editor's
      // code block may be a placeholder which must never reach the reader.
      const code = parent.type.name === 'codeBlock';
      // A list note can be a paragraph in the editor but code in the reader.
      // Keep the actual indentation whenever it could expose writer escapes.
      const margin = code || replacement !== value ? prefix : prefix.trimStart();
      const actual = readerBlocks(margin + replacement + suffix);
      const expected = readerBlocks(code ? `~~~\n${replacement}\n~~~` : replacement);
      if (actual.length !== expected.length || actual.some((block, i) => block !== expected[i])) return false;
      edits.push({ start: line.start, end: line.end, value: replacement });
      return true;
    }
    for (let i = 0; i < before.childCount; i++) if (!visit(before.child(i), after.child(i), after)) return false;
    return true;
  };
  if (!visit(loaded.doc, doc) || !edits.length) return;
  let cursor = 0;
  let output = '';
  for (const edit of edits) {
    output += loaded.source.slice(cursor, edit.start) + edit.value;
    cursor = edit.end;
  }
  return output + loaded.source.slice(cursor);
}
