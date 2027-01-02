import { STARTER_GETTING_STARTED_CONTENT, STARTER_GETTING_STARTED_ICON, STARTER_GETTING_STARTED_TITLE } from '@nibleaf/auth/starter-content';
import { starterWelcome } from '@nibleaf/auth/starter-site';
import { INTERFACE_LOCALES } from '@nibleaf/i18n/locales';

const normalizeWhitespace = (value: string) => value.replace(/\s+/g, ' ').trim();
// Only the first page of each signup template. Other samples stay in the draft.
const introductions = [
  { slug: 'getting-started', title: STARTER_GETTING_STARTED_TITLE, icon: STARTER_GETTING_STARTED_ICON, content: STARTER_GETTING_STARTED_CONTENT },
  ...INTERFACE_LOCALES.filter(({ code }) => code !== 'en').map(({ code }) => ({ ...starterWelcome(code), icon: null })),
];
export const introductionSlugs = [...new Set(introductions.map((page) => page.slug))];

type StarterCandidate = {
  slug: string;
  title: string;
  icon: string | null;
  description: string | null;
  hidden: boolean;
  config: unknown;
  translationKey: string | null;
  content: string;
};

/** Whether a root starter page is exactly as Nibleaf created it: every field
 * sign-up sets (title, icon, text) still matches, and every field it leaves
 * empty (description, settings, translation key, hidden) still is.
 */
const matchesStarter = (page: StarterCandidate, normalize: (text: string) => string): boolean => {
  const untouchedSettings = page.description === null && !page.hidden && page.config === null && page.translationKey === null;
  if (!untouchedSettings) return false;
  const content = normalize(page.content);
  return introductions.some(
    (initial) => page.slug === initial.slug && page.title === initial.title && page.icon === initial.icon && content === normalize(initial.content),
  );
};

export const isPristineStarterPage = (page: StarterCandidate) => matchesStarter(page, normalizeWhitespace);
export const isExactStarterPage = (page: StarterCandidate) => matchesStarter(page, (text) => text);
