import type { Prisma } from '@nibleaf/database';
import { parse } from 'yaml';
import { pageNoindex } from '../importers/content';

const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const flag = (value: unknown, expected = true) =>
  value === expected || (typeof value === 'string' && value.trim().toLowerCase() === String(expected));
const excludesIndex = (value: unknown): boolean => {
  if (Array.isArray(value)) return value.some((item) => typeof item === 'string' && excludesIndex(item));
  if (record(value)) return flag(value.noindex) || flag(value.index, false);
  return typeof value === 'string' && /(?:^|[\s,;])(?:none|noindex)(?:$|[\s,;])/i.test(value);
};

/** Read only visibility here. Other Git fields keep their existing scalar and body rules. */
export const gitVisibility = (raw: string) => {
  const header = raw.match(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/)?.[1];
  if (!header || !/hidden|draft|unlisted|published|\bif\b|robots|noindex/i.test(header)) return {};
  let fields: unknown;
  try {
    fields = parse(header, { logLevel: 'error', maxAliasCount: 50 });
  } catch {
    // Some exports contain invalid YAML elsewhere. Never surface a parser error with source text.
    fields = Object.fromEntries(
      header.split(/\r?\n/).flatMap((line) => {
        const match = line.match(/^([\w-]+):\s*([^#]*)/);
        return match ? [[match[1], match[2]?.trim().replace(/^['"]|['"]$/g, '')]] : [];
      }),
    );
  }
  if (!record(fields)) return {};
  const hidden = flag(fields.hidden) || flag(fields.draft) || flag(fields.unlisted) || flag(fields.published, false) || Object.hasOwn(fields, 'if');
  const noindex =
    flag(fields.noindex) ||
    flag(fields.noIndex) ||
    flag(fields.noRobotsIndex) ||
    excludesIndex(fields.robots) ||
    (record(fields.metadata) && excludesIndex(fields.metadata.robots));
  return { ...(hidden && { hidden: true }), ...(noindex && { noindex: true }) };
};

/** Change just the SEO switch, leaving sidebar, layout and other SEO values intact. */
export const visibilityFields = (raw: string, config?: Prisma.JsonValue) => {
  const { hidden = false, noindex = false } = gitVisibility(raw);
  if (pageNoindex(config) === noindex) return { hidden };
  const settings = { ...(record(config) ? config : {}) } as Prisma.JsonObject;
  const seo = { ...(record(settings.seo) ? settings.seo : {}) } as Prisma.JsonObject;
  if (noindex) seo.noindex = true;
  else delete seo.noindex;
  if (Object.keys(seo).length) settings.seo = seo;
  else delete settings.seo;
  return { hidden, config: settings };
};
