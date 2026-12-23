import { Prisma } from '@nibleaf/database';

/** Space, tab, line feed and carriage return. */
const BLANK = () => Prisma.sql`(' ' || chr(9) || chr(10) || chr(13))`;

/** A page body as the fingerprint reads it (see `textFingerprint`), from a SQL
 *  expression. Null stays null. A comparison shows this text too, so it never
 *  lists a difference the fingerprint ignores. */
export const comparableBody = (content: Prisma.Sql) =>
  Prisma.sql`regexp_replace(rtrim(replace(replace(${content}, chr(13) || chr(10), chr(10)), chr(13), chr(10)), ${BLANK()}), '^(?:[ \\t]*\\n)+', '')`;

/** A title or description as the fingerprint reads it. None is the same as an empty one. */
export const comparableLine = (line: Prisma.Sql) => Prisma.sql`btrim(coalesce(${line}, ''), ${BLANK()})`;

/**
 * The text a translator works from (title, description and body) as one hash,
 * from SQL expressions for each. The only definition of it: a review stores
 * this hash, and a translation is out of date when its source no longer has it.
 *
 * COMPATIBILITY CONTRACT. Hashes are stored, so any change to what is hashed
 * marks every reviewed translation on every site out of date. Changing it needs
 * a migration that recomputes the stored hashes from the stored source text.
 *
 * Ignored, because a Git client, an import, a text editor or Git sync changes
 * it without changing what a reader sees:
 * - how lines end (CRLF, CR or LF);
 * - blank lines before the first text, and any space or blank line after the
 *   last: Git sync writes a blank line under the frontmatter and reads it back
 *   as part of the page, and editors add or remove the final newline;
 * - space around the title and the description, and an empty description
 *   compared with none.
 *
 * Everything else counts, even where it may render the same: spaces that open
 * the first text line (they can start a code block), spaces at the end of a
 * line inside the text (they can be a line break), and another Markdown
 * spelling of the same thing. Telling those apart needs a Markdown parser, and
 * a needless review is better than a missed one.
 *
 * Path, icon, visibility, position and settings are not part of the text, so
 * changing them never asks for a new review.
 */
export const textFingerprint = (title: Prisma.Sql, description: Prisma.Sql, content: Prisma.Sql) =>
  Prisma.sql`md5(json_build_array(${comparableLine(title)}, ${comparableLine(description)}, ${comparableBody(content)})::text)`;

/** `textFingerprint` of the `"page"` row aliased `s`. */
export const sourceFingerprint = () => textFingerprint(Prisma.sql`s."title"`, Prisma.sql`s."description"`, Prisma.sql`s."content"`);
