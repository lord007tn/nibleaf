import { documentationComponentContractEntries } from './documentation-component-contract';
import { fencedMarkdownLines } from './markdown-code';
import { inlineCodeSpans, removeMdxCommentsOutsideCode } from './markup-scan';
import { isHtmlElement } from './page-limits';
import { headingId } from './reader-heading-ids';

const known = new Set<string>(documentationComponentContractEntries().map(([name]) => name));
const kinds = { note: 'Note', tip: 'Tip', info: 'Info', warning: 'Warning', caution: 'Warning', danger: 'Danger' } as const;
export type MdxWarning = { code: 'mdx-component' | 'mdx-partial' | 'mdx-label' | 'mdx-heading'; line: number };
type Block = { start: number; end: number; name: string };
type Note = { index: number; width: number; tag: string; title: string; start: number };

const opener = /^ {0,3}(:{3,})(note|tip|info|warning|danger|caution)(?:\[([^\]]*)\]|[ \t](.*))?$/;
const closer = /^ {0,3}(:{3,})[ \t]*$/;
// Read delimiters once, skipping quoted text. A broken expression cannot
// consume the rest of the document on each successive tag.
function balanced(text: string, start: number) {
  const stack: string[] = [];
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'" || c === '`') {
      while (++i < text.length && text[i] !== c) if (text[i] === '\\') i++;
    } else if (c === '{' || c === '(' || c === '[') stack.push(c === '{' ? '}' : c === '(' ? ')' : ']');
    else if (c === '}' || c === ')' || c === ']') {
      if (stack.pop() !== c) return -1;
      if (!stack.length) return i + 1;
    }
  }
  return -1;
}

// Keep module recognition deliberately narrow. A declaration must occupy
// whole lines, including its terminator. Never evaluate an initializer.
const importLine =
  /^import\s+(?:type\s+)?(?:(?:([\w$]+)\s+|(?:([\w$]+)\s*,\s*)?(?:\{[^}]*\}|\*\s+as\s+[\w$]+)\s*)from\s*)?(['"])([^'"\n]+)\3(?:\s*;)?$/;
const assignment = /^export\s+(?:const|let|var)\s+[\w$]+\s*=\s*/;
const fn = /^export\s+(?:default\s+)?function(?:\s+[\w$]+)?\s*\([^()]*\)\s*/;
function declaration(text: string): { partial?: string } | undefined {
  const comment = text.indexOf('//');
  const statement = comment < 0 ? text : text.slice(0, comment).trimEnd();
  if (comment >= 0 && text.indexOf('\n', comment) >= 0) return;
  const imported = importLine.exec(statement);
  if (imported) return { partial: /\.mdx?$/.test(imported[4] ?? '') ? (imported[1] ?? imported[2]) : undefined };
  const functionStart = fn.exec(statement);
  const prefix = functionStart ?? assignment.exec(statement);
  if (!prefix) return;
  const value = statement.slice(prefix[0].length).replace(/;$/, '').trimEnd();
  if (value.startsWith('{') || (!functionStart && value.startsWith('['))) {
    if (balanced(value, 0) === value.length) return {};
  } else if (!functionStart && /^(?:[\w$]+|"[^"\n]*"|'[^'\n]*')$/.test(value)) return {};
}

const tagName = /<(\/?)([A-Z][\w.]*)(?=[\s/>]|$)/g;
const attr = /[\w-]+/y;
function skipSpace(text: string, at: number) {
  let i = at;
  while (i < text.length && /\s/.test(text[i] ?? '')) i++;
  return i;
}

function readTag(text: string, at: number) {
  const props = new Map<string, string>();
  let i = at;
  while (i < text.length) {
    const start = skipSpace(text, i);
    if (start === i) break;
    i = start;
    attr.lastIndex = i;
    const name = attr.exec(text)?.[0];
    if (!name) break;
    i = attr.lastIndex;
    const equals = skipSpace(text, i);
    if (text[equals] !== '=') {
      props.set(name, '{true}');
      continue;
    }
    i = skipSpace(text, equals + 1);
    const quote = text[i];
    if (quote === '{') {
      const end = balanced(text, i);
      if (end < 0) return;
      props.set(name, text.slice(i, end));
      i = end;
    } else if (quote === "'" || quote === '"') {
      const end = text.indexOf(quote, i + 1);
      if (end < 0) return;
      props.set(name, text.slice(i + 1, end));
      i = end + 1;
    } else return;
  }
  if (text[i] === '/') i++;
  if (text[i] === '>') return { props, end: i + 1 };
}
const literal = (v?: string) => (v?.startsWith('{') ? undefined : v);
// Only string pairs in a literal array are supported. No JavaScript runs.
function tabLabels(input?: string) {
  const labels = new Map<string, string>();
  if (input === undefined) return labels;
  const array = input.slice(1, -1).trim();
  if (!array.startsWith('[') || !array.endsWith(']')) return;
  const entries = array.slice(1, -1).trim().replace(/,$/, '').trimEnd();
  const pair = /\s*(label|value)\s*:\s*(?:"([^"]*)"|'([^']*)')\s*/y;
  let i = 0;
  while (i < entries.length) {
    if (entries[i++] !== '{') return;
    const fields = new Map<string, string>();
    for (let n = 0; n < 2; n++) {
      pair.lastIndex = i;
      const match = pair.exec(entries);
      if (!match?.[1]) return;
      fields.set(match[1], match[2] ?? match[3] ?? '');
      i = pair.lastIndex;
      if (!n && entries[i++] !== ',') return;
    }
    if (entries[i] === ',') i++;
    i = skipSpace(entries, i);
    if (entries[i++] !== '}' || fields.size !== 2) return;
    labels.set(fields.get('value') ?? '', fields.get('label') ?? '');
    i = skipSpace(entries, i);
    if (i < entries.length && entries[i++] !== ',') return;
    i = skipSpace(entries, i);
  }
  return labels;
}
// Use the reader's MDX comment ranges. Only their characters are opaque
// to the tag scanner: a closing TabItem may precede a comment on one line.
function protectedLines(lines: string[], length: number) {
  const skip = fencedMarkdownLines(lines);
  const protectedBlock = skip.slice();
  const mask = new Uint8Array(length);
  let from = 0,
    base = 0;
  let close = '';
  for (let end = 0; end <= lines.length; end++) {
    if (end < lines.length && !skip[end]) continue;
    const text = lines.slice(from, end).join('\n');
    const removed: Array<[number, number]> = [];
    if (text.includes('/*')) removeMdxCommentsOutsideCode(text, removed);
    for (const [start, stop] of removed) mask.fill(1, base + start, base + stop);
    // Inline code cannot span a paragraph break, but comments can.
    let paragraph = from,
      offset = base;
    for (let i = from; i <= end; i++) {
      if (i < end && lines[i]?.trim()) continue;
      const prose = lines.slice(paragraph, i).join('\n');
      for (const [start, stop] of inlineCodeSpans(prose)) {
        if (!mask[offset + start]) mask.fill(1, offset + start, offset + stop);
      }
      if (i > paragraph) offset += prose.length + 1;
      offset += (lines[i]?.length ?? 0) + 1;
      paragraph = i + 1;
    }
    let start = base;
    for (let i = from; i < end; i++) {
      const line = lines[i] ?? '';
      let opaque = close ? 0 : -1;
      for (const token of line.matchAll(/<!--|--!?>|<\/?(?:pre|code)(?=[\s>])/gi)) {
        const key = token[0].toLowerCase();
        if (close) {
          if (key === close || (close === '-->' && key === '--!>')) {
            mask.fill(1, start + opaque, start + token.index + key.length);
            close = '';
            opaque = -1;
          }
        } else if (!mask[start + token.index] && (key === '<!--' || key === '<pre' || key === '<code')) {
          close = key === '<!--' ? '-->' : `</${key.slice(1)}`;
          opaque = token.index;
        }
      }
      if (close) mask.fill(1, start + opaque, start + line.length + 1);
      protectedBlock[i] = mask.subarray(start, start + line.length).includes(1);
      start += line.length + 1;
    }
    base = start + (lines[end]?.length ?? 0) + 1;
    from = end + 1;
  }
  return { skip, mask, protectedBlock };
}
// Commit a run only once we know it occupies a whole Markdown block.
// If prose follows any declaration, all earlier lines stay visible too.
function moduleBlock(lines: string[], skip: boolean[], first: number, offset: number) {
  const ranges: Block[] = [];
  const bindings: string[] = [];
  let start = offset;
  let i = first;
  while (i < lines.length && lines[i]?.trim()) {
    if (skip[i]) return;
    let last = i;
    if (/[({[]$/.test(lines[i]?.trimEnd() ?? '')) {
      while (last + 1 < lines.length && last - i < 64 && !skip[last + 1]) {
        last++;
        if (/^\s*[}\]]/.test(lines[last] ?? '')) break;
      }
    }
    const raw = lines.slice(i, last + 1).join('\n');
    const statement = raw.trimEnd();
    const parsed = declaration(statement);
    if (!parsed) return;
    if (parsed.partial) bindings.push(parsed.partial);
    ranges.push({ start, end: start + statement.length, name: 'MDX module' });
    start += raw.length + 1;
    i = last + 1;
  }
  return { ranges, bindings, next: i, offset: start };
}

// Offsets always refer to the original Markdown. Only the reader consumes the
// replacement lines. Pair delimiters with a stack, never by searching ahead.
export function scanDocusaurus(source: string) {
  const blocks: Block[] = [];
  const warnings: MdxWarning[] = [];
  if (!/:::|<[/A-Z]|\{#|^(?:import|export)\s/m.test(source)) return { blocks, warnings, markdown: source };
  const lines = source.split('\n');
  const { skip: fenced, mask, protectedBlock } = protectedLines(lines, source.length);
  const frontmatter = lines[0]?.trim() === '---' ? lines.findIndex((line, i) => i > 0 && line.trim() === '---') + 1 : 0;
  const notes: Note[] = [];
  const tabs: { start: number; value?: string; item: boolean; labels?: Map<string, string> }[] = [];
  const components: string[] = [];
  const partials = new Set<string>();
  const ids = new Set<string>();
  const lastWarning = new Map<string, number>();
  let offset = 0;
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index] ?? '';
    const start = offset;
    offset += raw.length + 1;
    if (index < frontmatter || fenced[index]) continue;
    let line = raw.replace(/\r$/, '');
    const first = index;
    const end = start + line.length;
    const warn = (code: MdxWarning['code']) => {
      if (lastWarning.get(code) === first) return;
      lastWarning.set(code, first);
      warnings.push({ code, line: first + 1 });
    };
    const open = !protectedBlock[index] ? opener.exec(line) : null;
    if (open?.[1]) {
      notes.push({ index, start, width: open[1].length, tag: kinds[open[2] as keyof typeof kinds], title: (open[3] ?? open[4] ?? '').trim() });
      continue;
    }
    const close = !mask[start] ? closer.exec(line) : null;
    const note = notes.at(-1);
    if (note && close && note.width === close[1]?.length) {
      notes.pop();
      const title = note.title.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
      lines[note.index] = `<${note.tag}>${title ? `\n\n**${title}**\n` : ''}`;
      lines[index] = `</${note.tag}>`;
      blocks.push({ start: note.start, end, name: note.tag });
      continue;
    }
    const trimmed = line.trimEnd();
    if (
      !components.length &&
      !notes.length &&
      /^(?:import|export)\s/.test(line) &&
      (index === 0 || !lines[index - 1]?.trim() || index === frontmatter)
    ) {
      const run = moduleBlock(lines, protectedBlock, index, start);
      if (run) {
        for (const binding of run.bindings) partials.add(binding);
        for (const range of run.ranges) blocks.push(range);
        lines.fill('', index, run.next);
        index = run.next - 1;
        offset = run.offset;
        continue;
      }
    }
    const id = !mask[start] && /^ {0,3}#{1,6}[ \t]/.test(line) ? headingId(trimmed.replace(/(?:^|[ \t])#+$/, '')) : undefined;
    if (id) {
      if (ids.has(id)) warn('mdx-heading');
      ids.add(id);
      blocks.push({ start, end, name: 'Markdown' });
    }
    if (!line.includes('<')) continue;
    // A bounded lookahead for openers split over multiple lines.
    if (!protectedBlock[index] && /^\s*<[A-Z][\w.]*(?=[\s/]|$)/.test(line) && !line.trimEnd().endsWith('>')) {
      let last = index + 1;
      while (last < lines.length && last - index < 32 && !protectedBlock[last]) {
        const part = lines[last] ?? '';
        if (!part.trim()) break;
        if (part.trimEnd().endsWith('>')) {
          line = lines.slice(index, last + 1).join('\n');
          index = last;
          offset = start + line.length + 1;
          break;
        }
        last++;
      }
    }
    let prev = 0,
      rendered = '';
    tagName.lastIndex = 0;
    for (let match = tagName.exec(line); match; match = tagName.exec(line)) {
      const [, closing, name] = match;
      const at = match.index;
      if (!name || mask[start + at] || line[at - 1] === '\\') continue;
      if (!known.has(name) && !partials.has(name) && isHtmlElement(name.toLowerCase())) continue;
      const tag = readTag(line, tagName.lastIndex);
      if (!tag) {
        warn('mdx-component');
        break;
      }
      const { props, end: stop } = tag;
      tagName.lastIndex = stop;
      if (closing) {
        if (components.at(-1) === name) components.pop();
      } else if (line[stop - 2] !== '/') components.push(name);
      let replacement: string | undefined;
      const group = tabs.at(-1);
      if (name === 'Tabs') {
        if (!closing) {
          const labels = tabLabels(props.get('values'));
          if (!labels) warn('mdx-label');
          tabs.push({ start: start + at, value: literal(props.get('defaultValue')), item: false, labels });
          if (props.has('values')) replacement = '<Tabs>';
        } else {
          tabs.pop();
          if (group?.item) blocks.push({ start: group.start, end: start + stop, name });
        }
      } else if (name === 'TabItem' && group) {
        if (closing) replacement = '</Tab>';
        else {
          group.item = true;
          const value = literal(props.get('value'));
          const label = literal(props.get('label')) ?? (value === undefined ? undefined : (group.labels?.get(value) ?? value));
          if (props.get('label')?.startsWith('{')) warn('mdx-label');
          const selected = group.value === undefined ? props.get('default') === '{true}' : group.value === value;
          replacement = `<Tab${label === undefined ? '' : ` title="${label.replaceAll('"', '&quot;')}"`}${selected ? ' selected' : ''}>`;
        }
      } else if (!closing && !known.has(name)) warn(partials.has(name) ? 'mdx-partial' : 'mdx-component');
      if (replacement !== undefined) {
        rendered += line.slice(prev, at) + replacement;
        prev = stop;
      }
    }
    if (prev) {
      lines[first] = rendered + line.slice(prev);
      for (let i = first + 1; i <= index; i++) lines[i] = '';
    }
  }
  return { blocks, warnings, markdown: lines.join('\n') };
}
