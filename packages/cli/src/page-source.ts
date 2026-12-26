// How an import reads a Markdown file, kept identical to
// apps/server/src/actions/importers/content.ts so a page has the same title and
// body here as after an import. page-source.test.ts compares the two.

const unquote = (value: string): string => {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      const decoded: unknown = JSON.parse(value);
      if (typeof decoded === 'string') return decoded;
    } catch {
      // Not a JSON string literal; only drop the quotes.
    }
    return value.slice(1, -1);
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replaceAll("''", "'");
  return value;
};

export function parseFrontmatter(raw: string): { meta: Record<string, string>; body: string } {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match?.[1]) return { meta: {}, body: raw };
  const meta: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const field = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (field?.[1]) meta[field[1].toLowerCase()] = unquote((field[2] ?? '').trim());
  }
  return { meta, body: raw.slice(match[0].length) };
}

const humanize = (name: string): string =>
  name
    .replace(/[-_]+/g, ' ')
    .trim()
    .replace(/\b\w/g, (letter) => letter.toUpperCase()) || 'Untitled';

export function deriveTitle(meta: Record<string, string>, body: string, fileName: string): string {
  if (meta.title?.trim()) return meta.title.slice(0, 200);
  if (meta.sidebartitle?.trim()) return meta.sidebartitle.slice(0, 200);
  const heading = body.match(/^#\s+(.+)$/m)?.[1];
  if (heading) return heading.trim().slice(0, 200);
  if ('title' in meta || /^untitled(?:-\d+)?$/i.test(fileName)) return '';
  return humanize(fileName);
}
