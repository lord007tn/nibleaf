import * as english from './generated/dashboard/browser/en';
import type { Locale } from './locales';
import type { MESSAGE_IDS } from './message-ids';
import type { MessageFn } from './message-types';
import { registerLanguagePreparation } from './runtime';

// The app typechecks against this same conditional export. Literal keys,
// computed unions and keys passed through helpers must all resolve here.
type Keys = typeof MESSAGE_IDS;
export type MessageKey = { [K in keyof Keys]: Keys[K] extends keyof typeof english ? K : never }[keyof Keys];

type Catalog = Readonly<Record<string, MessageFn>>;

// Literal import paths keep each locale an independent dynamic entry point.
// English is always available for a missing key or an unavailable download.
const imports = {
  ar: () => import('./generated/dashboard/browser/ar'),
  'zh-CN': () => import('./generated/dashboard/browser/zh-CN'),
  hi: () => import('./generated/dashboard/browser/hi'),
  es: () => import('./generated/dashboard/browser/es'),
  fr: () => import('./generated/dashboard/browser/fr'),
  bn: () => import('./generated/dashboard/browser/bn'),
  'pt-BR': () => import('./generated/dashboard/browser/pt-BR'),
  ru: () => import('./generated/dashboard/browser/ru'),
  ur: () => import('./generated/dashboard/browser/ur'),
  id: () => import('./generated/dashboard/browser/id'),
  de: () => import('./generated/dashboard/browser/de'),
};

const englishCatalog = english as unknown as Catalog;
const catalogs = new Map<Locale, Catalog>([['en', englishCatalog]]);
const pending = new Map<Locale, Promise<boolean>>();
const failures = new Map<Locale, unknown>();

/** Why the latest download of `locale` failed, for the app's recovery. */
export const dashboardLocaleFailure = (locale: Locale): unknown => failures.get(locale);

export const dashboardMessage = (id: string, locale: Locale): MessageFn | undefined => catalogs.get(locale)?.[id] ?? englishCatalog[id];

// The app supplies its optional-load wrapper: a failed catalog is reported to
// the caller and never triggers the stale-route document reload.
let optionalLoad = (load: () => Promise<unknown>): Promise<unknown> => load();
let isDashboardActive = () => true;

export function configureDashboardLocaleLoading(wrapper: typeof optionalLoad, active = () => true): void {
  optionalLoad = wrapper;
  isDashboardActive = active;
}

export function prepareDashboardLocale(locale: Locale): Promise<boolean> {
  if (catalogs.has(locale)) return Promise.resolve(true);
  const inFlight = pending.get(locale);
  if (inFlight) return inFlight;
  const download = optionalLoad(() => imports[locale as Exclude<Locale, 'en'>]())
    .then((catalog) => {
      // Vite resolves a failed import with nothing when the failure was cancelled.
      if (!catalog) throw new Error(`The ${locale} catalog did not load`);
      catalogs.set(locale, catalog as unknown as Catalog);
      failures.delete(locale);
      return true;
    })
    .catch((error: unknown) => {
      failures.set(locale, error);
      return false;
    })
    .finally(() => pending.delete(locale));
  pending.set(locale, download);
  return download;
}

registerLanguagePreparation((locale) => (isDashboardActive() ? prepareDashboardLocale(locale) : Promise.resolve(true)));
