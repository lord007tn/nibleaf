import type { PathLanguage } from '@nibleaf/shared/site-language';
import { parseSiteLanguagePath } from '@nibleaf/shared/site-language-prefix';
import { legacySiteLanguageTarget } from '@nibleaf/shared/site-language-redirect';

/** Exactly `?embed=panel`. Repeated or different values are an ordinary page. */
export const isHelpPanelSearch = (search: URLSearchParams): boolean => {
  const values = search.getAll('embed');
  return values.length === 1 && values[0] === 'panel';
};

/** The site language for a product's locale: `ar_SA` finds `ar`, `pt` finds `pt-BR`. */
function helpPanelLanguage(requested: string, languages: readonly PathLanguage[]): PathLanguage | undefined {
  const wanted = requested.trim().replaceAll('_', '-').toLowerCase();
  if (!wanted) return undefined;
  const base = wanted.split('-')[0];
  return (
    languages.find((item) => item.code.toLowerCase() === wanted) ??
    languages.find((item) => item.code.toLowerCase() === base) ??
    languages.find((item) => item.code.toLowerCase().split('-')[0] === base)
  );
}

/**
 * Where a panel address with `?lang=` leads: the same page under that
 * language's own path. A language the site doesn't have keeps the one in the
 * path, so the panel always opens on something. Null when there is no `lang`.
 */
export function helpPanelLanguageTarget(input: {
  path: string;
  languages: readonly PathLanguage[];
  basePath: string;
  search: URLSearchParams;
}): string | null {
  const requested = input.search.get('lang');
  if (requested === null) return null;
  const parsed = parseSiteLanguagePath(input.path, input.languages);
  const language = helpPanelLanguage(requested, input.languages) ?? parsed.language ?? input.languages.find((item) => item.isDefault);
  if (!language) return null;
  const search = new URLSearchParams(input.search);
  search.set('lang', language.code);
  return legacySiteLanguageTarget({ path: parsed.path, languages: input.languages, basePath: input.basePath, search: search.toString() });
}

/** A redirect within the docs keeps the panel; one to another website is left as it is. */
export function helpPanelRedirect(location: string, origin: string): string {
  const url = new URL(location, origin);
  if (url.origin !== origin || url.searchParams.has('embed')) return location;
  url.searchParams.set('embed', 'panel');
  return location.startsWith('/') ? `${url.pathname}${url.search}${url.hash}` : url.href;
}
