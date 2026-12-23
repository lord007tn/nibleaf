import { Prisma } from '@nibleaf/database';

/**
 * The text a translator works from (title, description and body) as one hash,
 * from SQL expressions for each. The only definition of it: a review stores
 * this hash, and a translation is out of date when its source no longer has it.
 *
 * Path, icon, visibility, position and settings are left out, so changing them
 * never asks for a new review. Line endings are normalized because a Git client
 * may convert them, and an empty description counts as none.
 */
export const textFingerprint = (title: Prisma.Sql, description: Prisma.Sql, content: Prisma.Sql) =>
  Prisma.sql`md5(json_build_array(${title}, coalesce(${description}, ''), replace(${content}, chr(13) || chr(10), chr(10)))::text)`;

/** `textFingerprint` of the `"page"` row aliased `s`. */
export const sourceFingerprint = () => textFingerprint(Prisma.sql`s."title"`, Prisma.sql`s."description"`, Prisma.sql`s."content"`);
