// Reads which pages a `docs.json` or `mint.json` navigation lists, following the
// rules of the Mintlify importer.

type Dict = Record<string, unknown>;

interface NavigationPage {
  /** Path from the docs folder, without an extension. */
  path: string;
  title?: string;
}

export interface NavigationLanguage {
  /** Missing when the navigation does not name languages. */
  code?: string;
  pages: NavigationPage[];
}

export interface Navigation {
  /** The default language comes first. */
  languages: NavigationLanguage[];
  /** Whether part of the navigation is in another file, which is not read. */
  hasReferences: boolean;
}

const CONTAINERS = ['tabs', 'products', 'dropdowns', 'anchors', 'menu', 'menus', 'groups', 'pages'];

const isDict = (value: unknown): value is Dict => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
const dicts = (value: unknown): Dict[] => (Array.isArray(value) ? value.filter(isDict) : []);

/** One spelling for a page path, however the navigation, a question or the file system writes it. */
export const pagePath = (value: string): string =>
  value
    .trim()
    .replaceAll('\\', '/')
    .replace(/^(?:\.?\/)+/, '')
    .replace(/\.mdx?$/i, '')
    .normalize('NFC');

export function readNavigation(config: Dict): Navigation {
  const byLanguage = new Map<string | undefined, { pages: Map<string, NavigationPage>; isDefault: boolean }>();
  let hasReferences = false;

  const addPage = (path: string, code: string | undefined, title?: string) => {
    if (/^https?:\/\//i.test(path)) return;
    const page = { path: pagePath(path), title };
    if (!page.path) return;
    const language = byLanguage.get(code) ?? { pages: new Map(), isDefault: false };
    byLanguage.set(code, language);
    if (!language.pages.has(page.path)) language.pages.set(page.path, page);
  };

  const visit = (value: unknown, code: string | undefined): void => {
    const page = text(value);
    if (page) {
      addPage(page, code);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, code);
      return;
    }
    if (!isDict(value)) return;
    if (text(value.$ref)) hasReferences = true;

    const ownPage = text(value.page) ?? text(value.path);
    if (ownPage) {
      addPage(ownPage, code, text(value.label) ?? text(value.title));
      return;
    }
    const root = text(value.group) ? text(value.root) : undefined;
    if (root) addPage(root, code);

    for (const entry of dicts(value.languages)) {
      const language = text(entry.language);
      // Readers cannot search a hidden language.
      if (!language || entry.hidden === true) continue;
      const known = [...byLanguage.keys()].find((existing) => existing?.toLowerCase() === language.toLowerCase()) ?? language;
      visit(entry, known);
      const added = byLanguage.get(known);
      if (added && entry.default === true) added.isDefault = true;
    }
    // Readers search one version at a time, and start on the default one.
    const versions = dicts(value.versions);
    visit(versions.find((version) => version.default === true) ?? versions[0], code);
    for (const key of CONTAINERS) visit(value[key], code);
  };

  if (Array.isArray(config.navigation)) {
    const entries = dicts(config.navigation);
    const firstVersion = entries.map((entry) => text(entry.version)).find(Boolean);
    visit(
      entries.filter((entry) => !text(entry.version) || text(entry.version) === firstVersion),
      undefined,
    );
  } else {
    visit(config.navigation, undefined);
  }

  const shared = byLanguage.get(undefined)?.pages ?? new Map<string, NavigationPage>();
  const named = [...byLanguage].filter(([code]) => code);
  const first = named.find(([, { isDefault }]) => isDefault) ?? named[0];
  if (!first) return { languages: shared.size > 0 ? [{ pages: [...shared.values()] }] : [], hasReferences };
  const ordered = [first, ...named.filter((entry) => entry !== first)];
  return {
    languages: ordered.map(([code, { pages }]) => ({
      code,
      // Pages listed outside the language entries belong to the default language.
      pages: [...(code === first[0] ? new Map([...shared, ...pages]) : pages).values()],
    })),
    hasReferences,
  };
}
