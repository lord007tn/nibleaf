import { parse as parseYaml } from 'yaml';

const lineFeeds = (text: string): string => text.replace(/\r\n?/g, '\n');

/** The settings in front matter; undefined when it isn't a valid YAML mapping. */
const readSettings = (source: string): Record<string, unknown> | undefined => {
  try {
    // A condition can look like a YAML tag (`!visitor…`). The parser would print it in a warning.
    const text = lineFeeds(source);
    const data: unknown = parseYaml(text, { logLevel: 'error', merge: true });
    // Empty and comment-only blocks have no settings. An explicit YAML null is a scalar.
    if (data === null) return text.split('\n').every((line) => !line.trim() || line.trimStart().startsWith('#')) ? {} : undefined;
    return Object.getPrototypeOf(data) === Object.prototype ? (data as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

/** Whether `---` at the top is a line across the page: an empty line follows it, and no line of the next paragraph is a setting (`key:`, `? key` or `{`). */
const isRule = (after: string): boolean => {
  const text = lineFeeds(after);
  const [paragraph = ''] = text.replace(/^(?:[ \t]*\n)+/, '').split(/\n[ \t]*\n/, 1);
  return /^[ \t]*(?:\n|$)/.test(text) && !/^[ \t]*(?:\?(?:[ \t]|$)|\{(?!%)|["']?[\w.-]+["']?[ \t]*:(?:[ \t]|$))/m.test(paragraph);
};

export const readImportFrontmatter = (raw: string): { data?: Record<string, unknown>; body: string; source?: string } => {
  const opening = /^\uFEFF?---[ \t]*(?:\r\n?|\n)/.exec(raw);
  if (!opening) return { data: {}, body: raw };
  const text = raw.slice(opening[0].length);
  const closing = /(?:^|\r\n?|\n)---[ \t]*(?:\r\n?|\n|$)/.exec(text);
  const source = closing
    ? text.slice(0, closing.index)
    : lineFeeds(text)
        .split('\n', 50)
        .join('\n')
        .split(/(?:^|\n)[ \t]*\n/, 1)[0];
  const data = closing ? readSettings(source ?? '') : undefined;
  if (!closing || !data) return isRule(text) ? { data: {}, body: raw } : { body: text, source };
  const body = text.slice(closing.index + closing[0].length);
  return { data, body, source };
};
