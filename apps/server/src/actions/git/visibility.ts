import type { Prisma } from '@nibleaf/database';
import { isAlias, isMap, isScalar, isSeq, parseDocument, visit } from 'yaml';
import { pageNoindex, parseFrontmatter } from '../importers/content';

export type Visibility = { hidden?: boolean; noindex?: boolean; unreadable?: boolean; restrictionRemoved?: boolean };
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const flag = (value: unknown, expected = true) =>
  (expected ? /^(true|yes|on|1)$/i : /^(false|no|off|0)$/i).test(
    typeof value === 'string' ? value.trim() : typeof value === 'boolean' || typeof value === 'number' ? String(value) : '',
  );
const restrictionLine = /^[ \t]*["']?(?:hidden|draft|unlisted|published|noindex|norobotsindex|robots|metadata|if)["']?[ \t]*:/im;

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
  const unreadable = () => ({ ...plain, body, flags: { hidden: true, unreadable: true } as Visibility });
  if (!closing) return isRule(text) ? plain : unreadable();
  const header = text.slice(0, closing.index);
  if (header.split('\n').every((line) => !line.trim() || line.trimStart().startsWith('#'))) return { ...plain, body };
  try {
    const doc = parseDocument(header, { uniqueKeys: false, logLevel: 'silent' });
    if (doc.errors.length || !isMap(doc.contents)) return !restrictionLine.test(header) && isRule(text) ? plain : unreadable();
    // Resolve each alias against the latest preceding anchor in document order.
    const anchors = new Map<string, unknown>();
    const aliases = new Map<unknown, unknown>();
    const resolve = (node: unknown): unknown => (isAlias(node) ? aliases.get(node) : node);
    const scalar = (node: unknown) => {
      const value = resolve(node);
      return isScalar(value) ? String(value.value) : '';
    };
    const nameOf = (key: unknown) => scalar(key).toLowerCase();
    // Merge keys are not expanded in this parser mode. Never guess at inherited settings.
    visit(doc, {
      Node(key, node) {
        if (isAlias(node)) {
          const target = anchors.get(node.source);
          if (!target) throw new Error('Missing alias target');
          aliases.set(node, target);
        } else if (node.anchor) anchors.set(node.anchor, node);
        if (key === 'key' && nameOf(node) === '<<') throw new Error('Unsupported merge key');
      },
    });
    const seen = new Set<unknown>();
    const excludesIndex = (node: unknown): boolean => {
      const value = resolve(node);
      if (isSeq(value)) {
        if (seen.has(value)) return false;
        seen.add(value);
        return value.items.some(excludesIndex);
      }
      if (isMap(value))
        return value.items.some((pair) => {
          const name = nameOf(pair.key);
          return (name === 'noindex' && flag(scalar(pair.value))) || (name === 'index' && flag(scalar(pair.value), false));
        });
      return /(?:^|[\s,;])(?:none|noindex)(?:$|[\s,;])/i.test(scalar(value));
    };
    const flags: Visibility = {};
    for (const { key, value } of doc.contents.items) {
      const name = nameOf(key);
      const setting = scalar(value);
      if (name === 'if' || (['hidden', 'draft', 'unlisted'].includes(name) && flag(setting)) || (name === 'published' && flag(setting, false)))
        flags.hidden = true;
      if ((name === 'noindex' || name === 'norobotsindex') && flag(setting)) flags.noindex = true;
      if (name === 'robots' && excludesIndex(value)) flags.noindex = true;
      const metadata = resolve(value);
      if (name === 'metadata' && isMap(metadata) && metadata.items.some((pair) => nameOf(pair.key) === 'robots' && excludesIndex(pair.value)))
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
