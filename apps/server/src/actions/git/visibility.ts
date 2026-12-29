import type { Prisma } from '@nibleaf/database';
import { isMap, isNode, parseDocument } from 'yaml';
import { pageNoindex, parseFrontmatter } from '../importers/content';

export type Visibility = { hidden?: boolean; noindex?: boolean; unreadable?: boolean; restrictionRemoved?: boolean };
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const flag = (value: unknown, expected = true) =>
  (expected ? /^(true|yes|on|1)$/i : /^(false|no|off|0)$/i).test(
    typeof value === 'string' ? value.trim() : typeof value === 'boolean' || typeof value === 'number' ? String(value) : '',
  );
const excludesIndex = (value: unknown): boolean => {
  if (Array.isArray(value)) return value.some((item) => typeof item === 'string' && excludesIndex(item));
  if (record(value)) return flag(value.noindex) || flag(value.index, false);
  return typeof value === 'string' && /(?:^|[\s,;])(?:none|noindex)(?:$|[\s,;])/i.test(value);
};

const isRule = (text: string) => {
  const after = text.replaceAll('\r\n', '\n');
  const paragraph = after.replace(/^(?:[ \t]*\n)+/, '').split(/\n[ \t]*\n/, 1)[0] ?? '';
  return /^[ \t]*(?:\n|$)/.test(after) && !/^[ \t]*(?:\?(?:[ \t]|$)|\{(?!%)|["']?[\w.-]+["']?[ \t]*:(?:[ \t]|$))/m.test(paragraph);
};

/** Keep duplicate keys until every restriction has been checked. Parser diagnostics can contain source text. */
export const readGitFile = (raw: string) => {
  const plain = { meta: {} as Record<string, string>, body: raw, flags: {} as Visibility };
  const opening = /^\uFEFF?---[ \t]*(?:\r?\n|$)/.exec(raw);
  if (!opening) return plain;
  const text = raw.slice(opening[0].length);
  const closing = /^---[ \t]*(?:\r?\n|$)/m.exec(text);
  const body = closing ? text.slice(closing.index + closing[0].length) : text;
  const unreadable = () => (isRule(text) ? plain : { ...plain, body, flags: { hidden: true, unreadable: true } as Visibility });
  if (!closing) return unreadable();
  const header = text.slice(0, closing.index);
  if (header.split('\n').every((line) => !line.trim() || line.trimStart().startsWith('#'))) return { ...plain, body };
  try {
    const doc = parseDocument(header, { uniqueKeys: false, logLevel: 'silent' });
    if (doc.errors.length || !isMap(doc.contents)) return unreadable();
    const flags: Visibility = {};
    for (const { key, value } of doc.contents.items) {
      const name = String(key).toLowerCase();
      const scalar = String(value ?? '');
      if (name === 'if' || (['hidden', 'draft', 'unlisted'].includes(name) && flag(scalar)) || (name === 'published' && flag(scalar, false)))
        flags.hidden = true;
      if ((name === 'noindex' || name === 'norobotsindex') && flag(scalar)) flags.noindex = true;
      if (name === 'robots' && excludesIndex(isNode(value) ? value.toJSON() : null)) flags.noindex = true;
      if (
        name === 'metadata' &&
        isMap(value) &&
        value.items.some((pair) => String(pair.key).toLowerCase() === 'robots' && excludesIndex(isNode(pair.value) ? pair.value.toJSON() : null))
      )
        flags.noindex = true;
    }
    return { ...parseFrontmatter(`---\n${header}---\n${body}`), flags };
  } catch {
    return unreadable();
  }
};

export const gitVisibility = (raw: string) => readGitFile(raw).flags;

/** A missing line never grants access. A restriction already agreed on yields to the dashboard. */
export const settleVisibility = (page: { hidden: boolean; config: unknown }, base: Visibility, incoming: Visibility): Visibility => {
  const hidden = page.hidden || (incoming.hidden && !base.hidden);
  const noindex = pageNoindex(page.config) || (incoming.noindex && !base.noindex);
  const removed = (base.hidden && !incoming.hidden && hidden) || (base.noindex && !incoming.noindex && noindex);
  return {
    ...(hidden && { hidden: true }),
    ...(noindex && { noindex: true }),
    ...(hidden && incoming.unreadable && { unreadable: true }),
    ...(removed && { restrictionRemoved: true }),
  };
};

/** Change just the SEO switch, leaving sidebar, layout and other SEO values intact. */
export const visibilityFields = (flags: Visibility, config?: Prisma.JsonValue) => {
  const hidden = flags.hidden === true;
  if (!flags.noindex || pageNoindex(config)) return { hidden };
  const settings = record(config) ? config : {};
  const seo = record(settings.seo) ? settings.seo : {};
  return { hidden, config: { ...settings, seo: { ...seo, noindex: true } } as Prisma.JsonObject };
};
