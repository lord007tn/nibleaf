import { matchOneLineElement } from '@nibleaf/shared/markup-scan';
import { type MdxNode, parseMdxWithRanges } from '@nibleaf/shared/mdx-tokens';
import { authoredBlocks, readerBlocks } from '@nibleaf/shared/reader-blocks';
import { MDX_BLOCK_TAGS } from '@nibleaf/shared/reader-markdown';
import { Fragment, type Node as PMNode, Slice } from '@tiptap/pm/model';
import { type LineEnding, matchLines, normalizeLineEndings, readLineEndings, restoreLineEndings } from './line-endings';
import type { LoadedPage } from './source-splice';

const components = new Set(MDX_BLOCK_TAGS.map((name) => name.toLowerCase()));
// Looking up block offsets parses the component. Bound that extra work
// even when a single component contains nearly the entire page.
const MAX_STRUCTURED_BODY = 4096;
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

interface ChildEditOptions {
  pageEnding?: LineEnding;
  onSplit?: (normalized: PMNode) => void;
  literalOnly?: boolean;
}

// Rewrite only the changed children of a uniquely identified component.
// The editor can normalize entities, line wrapping and marks, so use block
// positions from the authored Markdown instead of searching for visible text.
function editedChildren(
  loaded: LoadedPage,
  doc: PMNode,
  serialize: (block: PMNode) => string,
  parse: (source: string) => PMNode,
  { pageEnding, onSplit }: ChildEditOptions,
) {
  let before = loaded.doc;
  let after = doc;
  while (before.sameMarkup(after) && !before.isTextblock) {
    let first = 0;
    while (first < Math.min(before.childCount, after.childCount) && before.child(first) === after.child(first)) first++;
    let left = before.childCount;
    let right = after.childCount;
    while (left > first && right > first && before.child(left - 1) === after.child(right - 1)) {
      left--;
      right--;
    }
    if (left === first || right === first) return;
    const old = Fragment.fromArray(before.content.content.slice(first, left));
    let next = Fragment.fromArray(after.content.content.slice(first, right));
    const opening = String(before.attrs.sourceOpen ?? '').trim();
    const kind = old.childCount === 1 ? old.firstChild?.type.name : undefined;
    const structured = kind === 'heading' || kind === 'blockquote' || kind === 'table' || kind === 'codeBlock';
    const structuredEdit =
      structured &&
      next.firstChild?.type.name === kind &&
      (next.childCount === 1 || (kind === 'heading' && next.childCount === 2 && ['heading', 'paragraph'].includes(next.lastChild?.type.name ?? '')));
    if (opening && (structuredEdit || (old.content.every(isEditable) && next.content.every(isEditable)))) {
      // A deletion can join a quote in a list to text in another component.
      // The individual block pass cannot see the other end of that edit.
      if (kind === 'blockquote' && pageEnding && loaded.doc.firstChild?.type.name.endsWith('List')) return;
      if (kind === 'codeBlock' && (!old.firstChild?.attrs.sourceFenceOpen || !old.firstChild.attrs.sourceFenceClose)) return;
      const { source } = loaded;
      // The tokenizer splits on LF. Keep offsets into the original page
      // while letting it recognize fences followed by CRLF or a lone CR.
      const markup = kind === 'codeBlock' ? source.replace(/\r(?=\n)/g, ' ').replace(/\r/g, '\n') : source;
      const { nodes, ranges } = parseMdxWithRanges(markup, components);
      const matches: (Span & { parent: Span | undefined })[] = [];
      const collect = (node: MdxNode, parent?: Span) => {
        if (node.kind !== 'element') return;
        const span = ranges.get(node);
        if (span && node.raw.trim() === opening && node.closeRaw) {
          matches.push({ start: span.start + node.raw.length, end: span.end - node.closeRaw.length, parent });
        }
        for (const child of node.children) collect(child, span);
      };
      for (const node of nodes) collect(node);
      const match = matches[0];
      if (!match || matches.length !== 1) return;
      const body = source.slice(match.start, match.end);
      if (structured && body.length > MAX_STRUCTURED_BODY) return;
      // The snippet writer omits empty paragraphs. It cannot add the blank
      // line needed by Enter at the start, but can keep one already there.
      if (
        first === 0 &&
        next.childCount > old.childCount &&
        next.firstChild?.type.name === 'paragraph' &&
        next.firstChild.content.size === 0 &&
        /^[ \t]*\r?\n[ \t]*\S/.test(body)
      )
        return;
      const blocks = authoredBlocks(body);
      if (blocks.length !== before.childCount) return;
      const from = blocks[first]?.position?.start.offset;
      const to = blocks[left - 1]?.position?.end.offset;
      if (from === undefined || to === undefined) return;
      const previous = blocks[first - 1]?.position;
      const following = blocks[left]?.position;
      const tightBefore = structured && previous && previous.end.line + 1 === blocks[first]?.position?.start.line;
      const tightAfter = structured && following && following.start.line - 1 === blocks[left - 1]?.position?.end.line;
      if (kind === 'heading' && next.childCount > 1) {
        // A split can change how the following line or a new Markdown marker reads.
        if (tightAfter) return;
        const last = next.lastChild;
        if (last?.type.name === 'paragraph' && /^[ \t]*(?:=+|-+|~{3,}|`{3,}|\$\$)/.test(last.textContent)) return;
        // Splitting a heading ends a raw HTML block. A list or table
        // exposed by that break can absorb a later tab's continuation.
        if (match.parent && !/\n[ \t]*\r?\n/.test(body.slice(0, from))) {
          const tail = source.slice(match.end, match.parent.end);
          const nextType = blocks[left]?.type;
          if (/\n[ \t]*\r?\n/.test(tail) && (nextType === 'list' || nextType === 'table' || /^[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]/m.test(tail))) return;
        }
      }
      const indent = body.slice(body.lastIndexOf('\n', from - 1) + 1, from);
      if (!/^ {0,3}$/.test(indent)) return;
      const original = body.slice(from, to);
      // The first line's prefix is outside the slice. Only put that prefix
      // back on subsequent lines when they already share it.
      if (indent && original.split(/\r\n?|\n/).some((line, i) => i > 0 && line.trim() && !line.startsWith(indent))) return;
      const read = parse(original).content;
      const list = old.childCount === 1 && old.firstChild?.type.name.endsWith('List');
      if (
        list &&
        read.firstChild &&
        next.childCount === 1 &&
        next.firstChild?.type === read.firstChild.type &&
        read.firstChild.type === old.firstChild?.type
      ) {
        // A component can make the editor mark even a tight list loose.
        // Retain the list layout the reader sees in the source.
        if (read.childCount !== 1 || !read.firstChild.content.eq(old.firstChild.content)) return;
        next = Fragment.from(read.firstChild.copy(next.firstChild.content));
      } else if (!read.eq(old)) return;
      if (
        old.textBetween(0, old.size).trimEnd() === next.textBetween(0, next.size).trimEnd() &&
        old.size !== next.size &&
        left === right &&
        old.firstChild?.isTextblock
      )
        return;
      // The table's final newline is already outside the source range.
      // Empty paragraphs must not add extra blank lines between blocks.
      const write = (fragment: Fragment) => {
        const text = fragment.content.map(serialize).filter(Boolean).join('\n\n');
        return kind === 'table' ? text.replace(/\n$/, '') : text;
      };
      const written = write(next);
      if (!written) return;
      const usual = pageEnding ?? readLineEndings(source)?.dominant ?? '\n';
      const endings = readLineEndings(original, usual);
      const indentLines = (text: string) => text.replace(/\n(?=[^\n])/g, `\n${indent}`);
      if (structured) {
        // Don't reflow an existing quote or rewrite unrelated rows. Reject
        // unsupported edits before building and reopening the entire page.
        if (indentLines(write(old)) !== normalizeLineEndings(original)) return;
        if (kind === 'table' && !written.startsWith('|')) return;
        // Empty markers can become literal text without a surrounding blank line.
        if (kind === 'blockquote' && /^[ \t]*>(?:[ \t>+*-]|\d{1,9}[.)])*$/m.test(written)) return;
        // Removing the last line leaves its ending outside the replacement.
        // Let the page writer match the surviving line to its own ending.
        if (body.includes('\r')) {
          const lines = endings?.lines ?? original.split('\n');
          const saved = indentLines(written).split('\n');
          if (saved.length < lines.length && saved.at(-1) !== lines.at(-1) && new Set(readLineEndings(body)?.endings).size > 1) return;
        }
        if (kind !== 'codeBlock' && !parse(written).content.eq(next)) return;
      }
      const reindent = (text: string) => restoreLineEndings(endings, indentLines(text));
      let replacement = reindent(written);
      // The reader must see the same neighbours around the new blocks as
      // it sees in isolation. Include only blocks touching this edit.
      const prefix = tightBefore ? body.slice(body.lastIndexOf('\n', (previous.start.offset ?? 0) - 1) + 1, from - indent.length) : '';
      const suffix = tightAfter ? body.slice(to, following.end.offset) : '';
      const precedingBlocks = prefix ? readerBlocks(prefix) : [];
      const followingBlocks = suffix ? readerBlocks(suffix) : [];
      const context = prefix + indent + (kind === 'codeBlock' ? normalizeLineEndings(replacement) : replacement) + suffix;
      // Comments disappear in the reader. Check that the editor still
      // sees them as separate blocks instead of a lazy continuation.
      const hiddenNeighbor = (prefix && !precedingBlocks.length) || (suffix && !followingBlocks.length);
      if (hiddenNeighbor && authoredBlocks(context).length !== next.childCount + (prefix ? 1 : 0) + (suffix ? 1 : 0)) return;
      const actual = readerBlocks(context);
      const expected = [...precedingBlocks, ...readerBlocks(written), ...followingBlocks];
      if (actual.length !== expected.length || actual.some((block, i) => block !== expected[i])) return;
      // Enter immediately before a space leaves that space in the new
      // paragraph. Markdown consumes it on reload. Compare only this split
      // against the standalone writer's reload, keeping all other nodes.
      if (
        onSplit &&
        next.textBetween(0, next.size) === old.textBetween(0, old.size) &&
        (right === left + 1 || (list && next.firstChild?.childCount === (old.firstChild?.childCount ?? 0) + 1))
      ) {
        const reopened = parse(written).content;
        const at = next.findDiffStart(reopened);
        const end = next.findDiffEnd(reopened);
        if (at != null && end && end.b === at && /^ +$/.test(next.textBetween(at, end.a))) {
          let pos = -1;
          doc.descendants((node, offset) => {
            if (node === after.child(first)) pos = offset;
          });
          if (pos >= 0 && doc.resolve(pos + at).parentOffset === 0) {
            // Extra marker padding can absorb the next component into the list.
            const normalized = write(reopened);
            if (!normalized) return;
            replacement = reindent(normalized);
            const blocks = readerBlocks(indent + replacement);
            if (blocks.length !== expected.length || blocks.some((block, i) => block !== expected[i])) return;
            onSplit(doc.replace(pos + at, pos + end.a, Slice.empty));
          }
        }
      }
      // Usually the ending after the block stays at the boundary. If Enter
      // moved the last source line above a new one, include that ending in
      // the line match so it follows its owner, even with repeated text.
      let end = match.start + to;
      const tail = /^(?:\r\n?|\n)/.exec(source.slice(end, end + 2))?.[0];
      if (tail && tail !== usual) {
        const lines = endings?.lines ?? original.split('\n');
        const saved = normalizeLineEndings(replacement);
        const matches = matchLines(lines, saved.split('\n'));
        if (matches.subarray(0, -1).includes(lines.length - 1)) {
          replacement = restoreLineEndings(readLineEndings(original + tail, usual), `${saved}\n`);
          end += tail.length;
        }
      }
      return source.slice(0, match.start + from) + replacement + source.slice(end);
    }
    if (left !== first + 1 || right !== first + 1) return;
    before = before.child(first);
    after = after.child(first);
  }
}

function isEditable(node: PMNode) {
  return ['paragraph', 'bulletList', 'orderedList'].includes(node.type.name);
}

/** Try literal edits first, then a local rewrite of the affected blocks. */
export function editedComponentSource(
  loaded: LoadedPage,
  doc: PMNode,
  serialize: (block: PMNode) => string,
  parse: (source: string) => PMNode,
  options: ChildEditOptions = {},
): string | undefined {
  if (!loaded.source.includes('<') || loaded.source.includes('[^')) return;
  const originals = new Map<PMNode, number>();
  loaded.doc.descendants((node, pos) => {
    originals.set(node, pos);
  });
  let checkedSpace = false;
  const edits: (Span & { value: string })[] = [];
  const visit = (before: PMNode, after: PMNode, parent?: PMNode, inComponent = false): boolean => {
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
      if (!parent || value.slice(start, tail).includes('\n')) return false;
      // A plain leading run can precede emphasis or a link. Leave those
      // marks and their original syntax outside the edit.
      const leading =
        parent.type.name === 'paragraph' &&
        parent.firstChild === after &&
        !after.marks.length &&
        parent.childCount > 1 &&
        !!parent.child(1).marks.length &&
        /^[\p{L}\p{N} ]+$/u.test(value);
      if (parent.childCount !== 1 && !leading) return false;
      const replacement = leading ? value : writtenLine(parent, serialize(parent), line.offset);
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
      // Check the line in its own Markdown context. A paragraph loses the
      // component margin, and an indented sample retains four columns of code.
      const quoted = prefix.includes('>') && /^[ \t]*>[ \t]*</m.test(loaded.source);
      const margin = code ? prefix.replace(/^ {4,}$/, '    ') : quoted ? prefix.replace(/^(?:[ \t]*>)+ ?/, '').trimStart() : prefix.trimStart();
      // For a plain edit at the start of a list item, the marker belongs to
      // the containing list. The caller still reparses the complete candidate.
      // A reference definition elsewhere may supply the link in this item.
      const plain = !code && /^[\p{L}\p{N} ]+$/u.test(replacement);
      const item = inComponent && plain && !loaded.source.includes(']:') && /^(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?$/.test(margin);
      // A one-line component owns both tags. Only its body is a paragraph.
      const inline =
        inComponent && plain && margin.startsWith('<') && matchOneLineElement(margin + literal + suffix, MDX_BLOCK_TAGS)?.body === literal;
      const actual = readerBlocks(inline ? replacement : (item ? '' : margin) + replacement + (leading ? '' : suffix));
      const expected = readerBlocks(code ? `~~~\n${replacement}\n~~~` : replacement);
      if (actual.length !== expected.length || actual.some((block, i) => block !== expected[i])) return false;
      edits.push({ start: line.start, end: line.end, value: replacement });
      return true;
    }
    // A list can itself contain the component. Editing a sibling item
    // should not expand the one-line component to a multi-line block.
    const ownsComponent = before.type.name.endsWith('List') && before.children.some((item) => item.children.some((node) => node.attrs.sourceOpen));
    const within = inComponent || Boolean(before.attrs.sourceOpen) || ownsComponent;
    for (let i = 0; i < before.childCount; i++) if (!visit(before.child(i), after.child(i), after, within)) return false;
    return true;
  };
  if (!visit(loaded.doc, doc) || !edits.length) {
    if (options.literalOnly) return;
    return editedChildren(loaded, doc, serialize, parse, options);
  }
  let cursor = 0;
  let output = '';
  for (const edit of edits) {
    output += loaded.source.slice(cursor, edit.start) + edit.value;
    cursor = edit.end;
  }
  return output + loaded.source.slice(cursor);
}

// Check the one bounded replacement against the transaction, including
// opaque children and marks. Never retry a failed check on a large page.
export function checkedComponentSource(
  source: string,
  at: number,
  length: number,
  value: string,
  expected: PMNode,
  parse: (source: string) => PMNode,
) {
  const candidate = source.slice(0, at) + value + source.slice(at + length);
  const reopened = parse(candidate);
  if (reopened.childCount === 1 && reopened.firstChild?.eq(expected)) return candidate;
}
