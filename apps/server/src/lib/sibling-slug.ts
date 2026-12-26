import { slugifyUnicode } from '@nibleaf/shared/utils';

/** The first free address segment for a page among its siblings: the wanted one, then `-2`, `-3`, …
 *  Unicode-aware so an Arabic (or any non-Latin) title keeps its own slug; the 'page' placeholder is
 *  only reached when the text has no letters or digits at all (emoji-only, punctuation-only). */
export const nextSiblingSlug = async (desired: string, isTaken: (slug: string) => boolean | Promise<boolean>): Promise<string> => {
  const base = slugifyUnicode(desired) || 'page';
  let slug = base;
  for (let suffix = 2; await isTaken(slug); suffix++) slug = `${base}-${suffix}`;
  return slug;
};
