import { protectMarkdownCode } from '@nibleaf/shared/markdown-code';
import { readImportComponentTag } from './import-markdown-code';

// Accept only static rules known to render for signed-out visitors.
const visible = (attributes: string) => {
  const rule = attributes.trim().replace(/^for\s*=\s*/, '');
  if (rule === attributes.trim()) return false;
  if (/^(["'])(humans|signed-out)\1$/.test(rule)) return true;
  const excluded = /^\{\s*\{\s*groups\s*:\s*\{\s*excludes\s*:\s*(\[[\s\S]*\])\s*,?\s*\}\s*,?\s*\}\s*\}$/.exec(rule);
  if (!excluded) return false;
  try {
    const groups: unknown = JSON.parse(excluded[1] ?? '');
    return Array.isArray(groups) && groups.every((name) => typeof name === 'string' && name !== '*');
  } catch {
    return false;
  }
};

export const filterVisibility = (body: string) => {
  if (!body.includes('<Visibility')) return { body, omitted: false };
  const code = protectMarkdownCode(body, { maxFenceIndent: Number.POSITIVE_INFINITY });
  const tags = /<\/?Visibility\b/g;
  const stack: number[] = [];
  let blocked = 0;
  let omitted = false;
  let cursor = 0;
  let result = '';
  for (let tag = tags.exec(code.content); tag; tag = tags.exec(code.content)) {
    if (!blocked) result += code.content.slice(cursor, tag.index);
    const { end, complete, selfClosing } = readImportComponentTag(code.content, tag.index);
    if (!complete) {
      omitted = true;
      cursor = code.content.length;
      break;
    }
    const attributes = code.content.slice(tags.lastIndex, end - 1).trim();
    cursor = end;
    tags.lastIndex = cursor;
    if (tag[0].startsWith('</')) {
      if (!attributes && stack.length) {
        stack.pop();
        if (blocked) blocked--;
      }
    } else if (!selfClosing) {
      stack.push(result.length);
      if (blocked || !visible(attributes)) {
        blocked++;
        omitted = true;
      }
    }
  }
  if (stack.length) result = result.slice(0, stack[0]);
  else result += code.content.slice(cursor);
  return { body: code.restore(result), omitted: omitted || stack.length > 0 };
};
