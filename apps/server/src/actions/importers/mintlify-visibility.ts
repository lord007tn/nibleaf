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

const visibilityTag = /<\s*(\/?)\s*visibility\b/gi;

// Recheck restored text, including code. A missed opener or premature close must never expose the rest.
const unsafeRemainder = (body: string) => {
  let depth = 0;
  for (const tag of body.matchAll(visibilityTag)) {
    const { end, complete, selfClosing } = readImportComponentTag(body, tag.index);
    if (!complete) return true;
    const attributes = body.slice(tag.index + tag[0].length, end - 1).trim();
    if (tag[1]) {
      if (attributes || depth === 0) return true;
      depth--;
    } else {
      if (!visible(attributes)) return true;
      if (!selfClosing) depth++;
    }
  }
  return depth !== 0;
};

export const filterVisibility = (body: string) => {
  const tags = new RegExp(visibilityTag);
  if (!tags.test(body)) return { body, omitted: false, unsafe: false };
  tags.lastIndex = 0;
  const code = protectMarkdownCode(body, { maxFenceIndent: Number.POSITIVE_INFINITY, inlineByParagraph: true });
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
    if (tag[1]) {
      if (!attributes && stack.length) {
        stack.pop();
        if (blocked) blocked--;
      } else if (!blocked) result += code.content.slice(tag.index, end);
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
  const restored = code.restore(result);
  return { body: restored, unsafe: unsafeRemainder(restored), omitted: omitted || stack.length > 0 };
};
