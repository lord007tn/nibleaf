import { documentationComponentContractEntries } from './documentation-component-contract';
import { fencedMarkdownLines } from './markdown-code';
import { inlineCodeSpans } from './markup-scan';

const known = new Set<string>(documentationComponentContractEntries().map(([name]) => name));
const kinds = { note: 'Note', tip: 'Tip', info: 'Info', warning: 'Warning', caution: 'Warning', danger: 'Danger' } as const;
export type MdxWarning = { code: 'mdx-component' | 'mdx-partial' | 'mdx-label' | 'mdx-heading'; line: number };
type Block = { start: number; end: number; name: string };
type Note = { index: number; width: number; tag: string; title: string; start: number };

export const headingId = (text: string) => /[ \t]\{#([\p{L}\p{N}_][\p{L}\p{N}_.:-]*)\}[ \t]*$/u.exec(text)?.[1];
// Deliberately match complete module lines. In particular "import a file" is prose.
const importLine = /^import[ \t]+(?:(?:([\w$]+)\s+|(?:([\w$]+)\s*,\s*)?(?:\{[^}]*\}|\*\s+as\s+[\w$]+)\s*)from\s*)?(['"])([^'"]+)\3(?:\s*;)?$/;
const exportLine = /^export[ \t]+(?:(?:const|let|var)[ \t]+[a-zA-Z_$][\w$]*\s*=\s*\S|\{[^}]*\}(?:\s*;)?$)/;
const opener = /^ {0,3}(:{3,})(note|tip|info|warning|danger|caution)(?:\[([^\]]*)\]|[ \t](.*))?$/;
const closer = /^ {0,3}(:{3,})[ \t]*$/;
// A quoted '>' or an arrow in a label expression does not end a tag.
const componentTag = /<(\/?)([A-Z][\w.]*)(?=[\s/>])((?:[^<>"'{]|"[^"]*"|'[^']*'|\{[^{}]*\})*)>/g;
const attribute = /([\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|(\{[^}]*\})))?/g;

function attributes(raw: string) {
  const props = new Map<string, string | boolean>();
  for (const [, key, double, single, expression] of raw.matchAll(attribute)) {
    if (key) props.set(key, double ?? single ?? (!expression || (key === 'default' && /^\{\s*true\s*\}$/.test(expression))));
  }
  return props;
}

const literal = (value: unknown) => (typeof value === 'string' ? value : undefined);

// Offsets always refer to the original Markdown. Only the reader consumes the
// replacement lines. Pair delimiters with a stack, never by searching ahead.
export function scanDocusaurus(source: string) {
  const blocks: Block[] = [];
  const warnings: MdxWarning[] = [];
  if (!/:::|<[/A-Z]|\{#|^(?:import|export)\s/m.test(source)) return { blocks, warnings, markdown: source };
  const lines = source.split('\n');
  const fenced = fencedMarkdownLines(lines);
  const notes: Note[] = [];
  const tabs: { start: number; value?: string; item: boolean }[] = [];
  const components: string[] = [];
  const partials = new Set<string>();
  const ids = new Set<string>();
  let offset = 0;
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index] ?? '';
    const start = offset;
    offset += raw.length + 1;
    if (fenced[index]) continue;
    let line = raw.replace(/\r$/, '');
    const first = index;
    // Join a component opener only through its own closing line. Preserve
    // original offsets and line numbers for the editor and sync report.
    if (/^\s*<[A-Z][\w.]*\b[^<>]*$/.test(line)) {
      let last = index + 1;
      while (last < lines.length && last - index < 32 && !fenced[last]) {
        const part = lines[last] ?? '';
        if (!part.trim() || part.includes('<')) break;
        if (part.trimEnd().endsWith('>')) {
          line = lines.slice(index, last + 1).join('\n');
          offset = start + line.length + 1;
          index = last;
          break;
        }
        last++;
      }
    }
    const end = start + line.length;
    let seen: Set<MdxWarning['code']> | undefined;
    const warn = (code: MdxWarning['code']) => {
      seen ??= new Set<MdxWarning['code']>();
      if (!seen.has(code)) warnings.push({ code, line: first + 1 });
      seen.add(code);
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
    const imported = importLine.exec(trimmed);
    if ((imported || exportLine.test(trimmed)) && !components.length && !notes.length) {
      const binding = imported?.[1] ?? imported?.[2];
      if (binding && /\.mdx?$/.test(imported?.[4] ?? '')) partials.add(binding);
      lines[index] = '';
      blocks.push({ start, end, name: 'MDX module' });
      continue;
    }
    const id = /^ {0,3}#{1,6}[ \t]/.test(line) ? headingId(trimmed.replace(/(?:^|[ \t])#+$/, '')) : undefined;
    if (id) {
      if (ids.has(id)) warn('mdx-heading');
      ids.add(id);
      blocks.push({ start, end, name: 'Markdown' });
    }
    if (!line.includes('<') || !line.includes('>')) continue;
    const spans = inlineCodeSpans(line);
    let cursor = 0;
    const rendered = line.replace(componentTag, (tag: string, closing: string, name: string, rawProps: string, at: number) => {
      while ((spans[cursor]?.[1] ?? Number.POSITIVE_INFINITY) <= at) cursor++;
      if ((spans[cursor]?.[0] ?? Number.POSITIVE_INFINITY) <= at || line[at - 1] === '\\') return tag;
      if (closing) {
        if (components.at(-1) === name) components.pop();
      } else if (!tag.endsWith('/>')) components.push(name);
      if (name === 'Tabs') {
        if (!closing) tabs.push({ start: start + at, value: literal(attributes(rawProps).get('defaultValue')), item: false });
        else {
          const group = tabs.pop();
          if (group?.item) blocks.push({ start: group.start, end: start + at + tag.length, name });
        }
        return tag;
      }
      const group = tabs.at(-1);
      if (name === 'TabItem' && group) {
        if (closing) return '</Tab>';
        group.item = true;
        const props = attributes(rawProps);
        const value = literal(props.get('value'));
        const label = literal(props.get('label')) ?? value;
        if (props.get('label') === false) warn('mdx-label');
        const selected = group.value === undefined ? props.get('default') === true : group.value === value;
        return `<Tab${label === undefined ? '' : ` title="${label.replaceAll('"', '&quot;')}"`}${selected ? ' selected' : ''}>`;
      }
      if (!closing && !known.has(name) && name !== 'TabItem') warn(partials.has(name) ? 'mdx-partial' : 'mdx-component');
      return tag;
    });
    if (rendered !== line) {
      lines[first] = rendered;
      for (let i = first + 1; i <= index; i++) lines[i] = '';
    }
  }
  return { blocks, warnings, markdown: lines.join('\n') };
}
