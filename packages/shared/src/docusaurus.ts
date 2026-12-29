import { documentationComponentContractEntries } from './documentation-component-contract';
import { fencedMarkdownLines } from './markdown-code';
import { inlineCodeSpans } from './markup-scan';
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
const attr = /\s+([\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|(\{)))?/y;
function readTag(text: string, at: number) {
  const props = new Map<string, string>();
  let i = at;
  while (i < text.length) {
    attr.lastIndex = i;
    const part = attr.exec(text);
    if (!part?.[1]) break;
    i = attr.lastIndex;
    if (part[4]) {
      const end = balanced(text, i - 1);
      if (end < 0) return;
      props.set(part[1], text.slice(i - 1, end));
      i = end;
    } else props.set(part[1], part[2] ?? part[3] ?? '{true}');
  }
  while (i < text.length && /\s/.test(text[i] ?? '')) i++;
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
    while (i < entries.length && /\s/.test(entries[i] ?? '')) i++;
    if (entries[i++] !== '}' || fields.size !== 2) return;
    labels.set(fields.get('value') ?? '', fields.get('label') ?? '');
    while (i < entries.length && /\s/.test(entries[i] ?? '')) i++;
    if (i < entries.length && entries[i++] !== ',') return;
    while (i < entries.length && /\s/.test(entries[i] ?? '')) i++;
  }
  return labels;
}
// Lines touching comments or raw code are left intact, including both
// delimiters. Scan inline code separately in each non-fenced run.
function protectedLines(lines: string[]) {
  const skip = fencedMarkdownLines(lines);
  let close = '';
  let from = 0;
  for (let end = 0; end <= lines.length; end++) {
    if (end < lines.length && !skip[end]) continue;
    const spans = inlineCodeSpans(lines.slice(from, end).join('\n'));
    let offset = 0,
      cursor = 0;
    for (let i = from; i < end; i++) {
      const line = lines[i] ?? '';
      if (close) skip[i] = true;
      while ((spans[cursor]?.[1] ?? Number.POSITIVE_INFINITY) <= offset) cursor++;
      if ((spans[cursor]?.[0] ?? Number.POSITIVE_INFINITY) < offset) skip[i] = true;
      const tokens = /\{\/\*|\*\/\}|<!--|-->|<\/?(?:pre|code)(?=[\s>])/gi;
      for (const token of line.matchAll(tokens)) {
        const at = offset + token.index;
        while ((spans[cursor]?.[1] ?? Number.POSITIVE_INFINITY) <= at) cursor++;
        if (!close && (spans[cursor]?.[0] ?? Number.POSITIVE_INFINITY) <= at) continue;
        const key = token[0].toLowerCase();
        if (close) {
          if (key === close) close = '';
        } else if (key === '<!--' || key === '{/*' || key === '<pre' || key === '<code') {
          close = key === '<!--' ? '-->' : key === '{/*' ? '*/}' : `</${key.slice(1)}`;
          skip[i] = true;
        }
      }
      offset += line.length + 1;
    }
    from = end + 1;
  }
  return skip;
}

// Offsets always refer to the original Markdown. Only the reader consumes the
// replacement lines. Pair delimiters with a stack, never by searching ahead.
export function scanDocusaurus(source: string) {
  const blocks: Block[] = [];
  const warnings: MdxWarning[] = [];
  if (!/:::|<[/A-Z]|\{#|^(?:import|export)\s/m.test(source)) return { blocks, warnings, markdown: source };
  const lines = source.split('\n');
  const fenced = protectedLines(lines);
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
    const open = opener.exec(line);
    if (open?.[1]) {
      notes.push({ index, start, width: open[1].length, tag: kinds[open[2] as keyof typeof kinds], title: (open[3] ?? open[4] ?? '').trim() });
      continue;
    }
    const close = closer.exec(line);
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
      let last = index;
      if (/[({[]$/.test(trimmed)) {
        while (last + 1 < lines.length && last - index < 64 && !fenced[last + 1]) {
          last++;
          if (/^\s*[}\]]/.test(lines[last] ?? '')) break;
        }
      }
      const statement = lines
        .slice(index, last + 1)
        .join('\n')
        .trimEnd();
      const module = declaration(statement);
      if (module) {
        if (module.partial) partials.add(module.partial);
        blocks.push({ start, end: start + statement.length, name: 'MDX module' });
        for (let i = index; i <= last; i++) {
          if (i > index) offset += (lines[i]?.length ?? 0) + 1;
          lines[i] = '';
        }
        index = last;
        continue;
      }
    }
    const id = /^ {0,3}#{1,6}[ \t]/.test(line) ? headingId(trimmed.replace(/(?:^|[ \t])#+$/, '')) : undefined;
    if (id) {
      if (ids.has(id)) warn('mdx-heading');
      ids.add(id);
      blocks.push({ start, end, name: 'Markdown' });
    }
    if (!line.includes('<')) continue;
    // A bounded lookahead for openers split over multiple lines.
    if (/^\s*<[A-Z][\w.]*(?=[\s/]|$)/.test(line) && !line.trimEnd().endsWith('>')) {
      let last = index + 1;
      while (last < lines.length && last - index < 32 && !fenced[last]) {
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
    const spans = inlineCodeSpans(line);
    let cursor = 0,
      prev = 0,
      rendered = '';
    tagName.lastIndex = 0;
    for (let match = tagName.exec(line); match; match = tagName.exec(line)) {
      const [, closing, name] = match;
      const at = match.index;
      while ((spans[cursor]?.[1] ?? Number.POSITIVE_INFINITY) <= at) cursor++;
      if (!name || (spans[cursor]?.[0] ?? Number.POSITIVE_INFINITY) <= at || line[at - 1] === '\\') continue;
      if (name === name.toUpperCase() && isHtmlElement(name.toLowerCase())) continue;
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
