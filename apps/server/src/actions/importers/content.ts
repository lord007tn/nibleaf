import { createHash } from 'node:crypto';

/**
 * Shared, dependency-free content helpers used by the Git import and the
 * importer framework (Mintlify, Ghost, …). Kept pure — no prisma / fetch /
 * `@/…` imports (node builtins are fine) — so unit tests run without a database.
 */

/** Hard cap so an accidental import of a huge source can't fan out unbounded.
 * This matches the current Cloud beta page allowance, so an allowed project can
 * be migrated in one pass without silently losing the tail of its source. */
export { MAX_IMPORT_FILES } from '@nibleaf/shared/import-rehearsal';

/** Deterministic 8-hex digest of a string. Used to derive stable fallback slugs
 *  for content whose name has no Latin characters (e.g. Arabic titles), so
 *  distinct items never collapse onto one shared literal like `post`. */
export const stableHash = (value: string): string => createHash('sha1').update(value).digest('hex').slice(0, 8);

/** Minimal YAML-frontmatter reader: enough for `title`/`sidebarTitle`/`description`/`icon`. */
/** A scalar as written in frontmatter. Double-quoted values use YAML escapes,
 *  which for the strings `serializeGitPage` writes are JSON escapes, so decode
 *  them; anything JSON can't decode (for example `"C:\docs"`) keeps the old
 *  behaviour of dropping the quotes. Single-quoted values double their quotes. */
const unquoteFrontmatterValue = (value: string): string => {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      const decoded: unknown = JSON.parse(value);
      if (typeof decoded === 'string') return decoded;
    } catch {
      // Not a JSON string literal; fall through to the plain unquote.
    }
    return value.slice(1, -1);
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replaceAll("''", "'");
  return value;
};

export function parseFrontmatter(raw: string): { meta: Record<string, string>; body: string } {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match?.[1]) {
    return { meta: {}, body: raw };
  }
  return { meta: readDisplaySettings(match[1]), body: raw.slice(match[0].length) };
}

export function readDisplaySettings(source: string) {
  const meta: Record<string, string> = {};
  for (const line of source.split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (kv?.[1]) {
      meta[kv[1].toLowerCase()] = unquoteFrontmatterValue((kv[2] ?? '').trim());
    }
  }
  return meta;
}

const frontmatterValue = (value: string): string => JSON.stringify(value);

export const pageNoindex = (config: unknown): boolean => {
  if (!config || typeof config !== 'object' || !('seo' in config)) return false;
  const seo = config.seo;
  return !!seo && typeof seo === 'object' && 'noindex' in seo && seo.noindex === true;
};

/** A page as one Markdown file: a YAML frontmatter block (title, then the
 *  optional description, icon and visibility flags) followed by the body. This is the exact file
 *  Git sync pushes, and `parseFrontmatter` reads it back. */
export const serializeGitPage = (page: {
  title: string;
  description: string | null;
  icon: string | null;
  content: string;
  hidden?: boolean;
  config?: unknown;
}): string => {
  const fields = [`title: ${frontmatterValue(page.title)}`];
  if (page.description) fields.push(`description: ${frontmatterValue(page.description)}`);
  if (page.icon) fields.push(`icon: ${frontmatterValue(page.icon)}`);
  if (page.hidden) fields.push('hidden: true');
  if (pageNoindex(page.config)) fields.push('noindex: true');
  // Drop leading blank lines only: leading spaces can matter (an indented code block).
  return `---\n${fields.join('\n')}\n---\n\n${page.content.replace(/^(?:[ \t]*\r?\n)+/, '')}`;
};

export const humanize = (name: string): string =>
  name
    .replace(/[-_]+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase()) || 'Untitled';

/** The file name Nibleaf gives an untitled page (`untitled`, `untitled-2`, …). */
const UNTITLED_FILE_NAME = /^untitled(?:-\d+)?$/i;

export function deriveTitle(meta: Record<string, string>, body: string, fallbackName: string): string {
  if (meta.title?.trim()) {
    return meta.title.slice(0, 200);
  }
  if (meta.sidebartitle?.trim()) {
    return meta.sidebartitle.slice(0, 200);
  }
  const h1 = body.match(/^#\s+(.+)$/m);
  if (h1?.[1]) {
    return h1[1].trim().slice(0, 200);
  }
  // An untitled page (exported or synced with an empty title, or with none
  // under its untitled-N file name) stays untitled instead of becoming
  // "Untitled 2". Other files keep their humanized file name as before.
  if ('title' in meta || UNTITLED_FILE_NAME.test(fallbackName)) {
    return '';
  }
  return humanize(fallbackName);
}
