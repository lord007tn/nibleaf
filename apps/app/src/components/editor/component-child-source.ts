import { type MdxNode, parseMdxWithRanges } from '@nibleaf/shared/mdx-tokens';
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

/** Preserve the surrounding source for in-place typing. A structural change
 * (including moving or duplicating a block) uses the normal block writer. */
export function editedComponentSource(loaded: LoadedPage, doc: PMNode): string | undefined {
  if (!loaded.source.includes('<') || loaded.source.includes('[^')) return;
  const originals = new Set<PMNode>();
  loaded.doc.descendants((node) => {
    originals.add(node);
  });
  const edits: (Span & { value: string })[] = [];
  const visit = (before: PMNode, after: PMNode): boolean => {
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
      const replacement = value.slice(start, tail);
      if (/[<>\r\n{}]/.test(replacement)) return false;
      const base = line.start - line.offset;
      edits.push({ start: base + start, end: base + end, value: replacement });
      return true;
    }
    for (let i = 0; i < before.childCount; i++) if (!visit(before.child(i), after.child(i))) return false;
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
