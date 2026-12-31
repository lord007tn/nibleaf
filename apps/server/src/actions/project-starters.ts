import { normalizeStarterBody, starterBodyHash } from '@nibleaf/auth/starter-body.server';
import { INTERFACE_LOCALES } from '@nibleaf/i18n/locales';
// One module per message: the full catalog index is thousands of modules,
// too heavy for everything that imports site creation (route guards included).
import { newsite_starter_faq_content } from '@nibleaf/i18n/messages/newsite_starter_faq_content';
import { newsite_starter_firstguide_content } from '@nibleaf/i18n/messages/newsite_starter_firstguide_content';
import { newsite_starter_gettingstarted_content } from '@nibleaf/i18n/messages/newsite_starter_gettingstarted_content';
import { newsite_starter_guides_content } from '@nibleaf/i18n/messages/newsite_starter_guides_content';
import { newsite_starter_welcome_content } from '@nibleaf/i18n/messages/newsite_starter_welcome_content';

export { createStarterPages } from '@nibleaf/auth/starter-site';

const starterBodies = new Set(
  INTERFACE_LOCALES.flatMap(({ code: locale }) =>
    [
      newsite_starter_welcome_content,
      newsite_starter_gettingstarted_content,
      newsite_starter_guides_content,
      newsite_starter_firstguide_content,
      newsite_starter_faq_content,
    ].map((message) => normalizeStarterBody(message(undefined, { locale }))),
  ),
);

/** Current authored content, not page count or edit timestamps. Ignore empty
 * bodies and untouched new-site starters in every locale, including whitespace
 * changes made by the Markdown editor's round trip. New sites compare against
 * their creation-time set; sites without baselines keep the catalog fallback. */
export const hasRealPageContent = (pages: readonly { kind: string; content: string }[], baselines: readonly { bodyHash: string }[] = []) => {
  const initialBodies = new Set(baselines.map(({ bodyHash }) => bodyHash));
  return pages.some((page) => {
    if (page.kind !== 'PAGE') return false;
    const body = normalizeStarterBody(page.content);
    return body.length > 0 && (initialBodies.size > 0 ? !initialBodies.has(starterBodyHash(body)) : !starterBodies.has(body));
  });
};
