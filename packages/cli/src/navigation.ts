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

interface Division {
  children: NavigationNode[];
}
interface Version extends Division {
  version: string;
  isDefault: boolean;
}
type NavigationNode = NavigationPage | Division | Version;

const CONTAINERS = ['languages', 'versions', 'tabs', 'products', 'dropdowns', 'anchors', 'menu', 'menus'];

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

const pageNode = (value: string | undefined, title?: string): NavigationPage[] => {
  const path = !value || /^https?:\/\//i.test(value) ? '' : pagePath(value);
  return path ? [{ path, title }] : [];
};

/** What a container holds, in the order an import creates it. */
function readContainer(container: Dict): NavigationNode[] {
  const nodes: NavigationNode[] = [];
  for (const key of CONTAINERS) {
    for (const item of dicts(container[key])) {
      const children = readContainer(item);
      if (children.length === 0) continue;
      nodes.push(key === 'versions' ? { children, version: text(item.version) ?? 'Untitled', isDefault: item.default === true } : { children });
    }
  }
  nodes.push(...dicts(container.groups).flatMap(readEntry));
  for (const entry of Array.isArray(container.pages) ? container.pages : []) {
    if (!isDict(entry)) {
      nodes.push(...pageNode(text(entry)));
      continue;
    }
    const page = text(entry.page) ?? text(entry.path);
    nodes.push(...(page ? pageNode(page, text(entry.label) ?? text(entry.title)) : readEntry(entry)));
  }
  return nodes;
}

/** A group, with its own page first, or an object that only holds containers. */
function readEntry(entry: Dict): NavigationNode[] {
  const children = readContainer(entry);
  if (!text(entry.group)) return children;
  const [root] = pageNode(text(entry.root));
  if (root && !children.some((child) => 'path' in child && child.path === root.path)) children.unshift(root);
  return children.length > 0 ? [{ children }] : [];
}

/** Every page except those of the other versions. Only top-level versions become versions of a site. */
function defaultVersionPages(nodes: readonly NavigationNode[]): NavigationPage[] {
  const versions = nodes.filter((node) => 'version' in node);
  const current = (versions.find(({ isDefault }) => isDefault) ?? versions[0])?.version;
  const pages = new Map<string, NavigationPage>();
  const add = (node: NavigationNode): void => {
    if ('children' in node) node.children.forEach(add);
    else if (!pages.has(node.path)) pages.set(node.path, node);
  };
  nodes.filter((node) => !('version' in node)).forEach(add);
  versions.filter(({ version }) => version === current).forEach(add);
  return [...pages.values()];
}

/** The pages inside each language entry. The first entry for a language counts, and the default one is never hidden. */
function readLanguages(navigation: Dict): NavigationLanguage[] {
  const seen = new Set<string>();
  const languages = dicts(navigation.languages).flatMap((entry) => {
    const code = text(entry.language);
    if (!code || seen.has(code.toLowerCase())) return [];
    seen.add(code.toLowerCase());
    const pages = defaultVersionPages(readContainer(entry));
    return pages.length > 0 ? [{ code, pages, hidden: entry.hidden === true, isDefault: entry.default === true }] : [];
  });
  const first = languages.find(({ isDefault }) => isDefault) ?? languages[0];
  if (!first) return [];
  return [first, ...languages.filter((language) => language !== first && !language.hidden)].map(({ code, pages }) => ({ code, pages }));
}

const usesReference = (value: unknown): boolean =>
  Array.isArray(value) ? value.some(usesReference) : isDict(value) && (Boolean(text(value.$ref)) || Object.values(value).some(usesReference));

export function readNavigation(config: Dict): Navigation {
  const { navigation } = config;
  const hasReferences = Boolean(text(config.$ref)) || usesReference(navigation);
  const languages = isDict(navigation) ? readLanguages(navigation) : [];
  if (languages.length > 0) return { languages, hasReferences };

  const nodes = isDict(navigation)
    ? readContainer(navigation)
    : dicts(navigation).flatMap((entry): NavigationNode[] => {
        // `mint.json` names the version on each group.
        const children = readEntry(entry);
        const version = text(entry.version);
        return version && children.length > 0 ? [{ children, version, isDefault: false }] : children;
      });
  const pages = defaultVersionPages(nodes);
  return { languages: pages.length > 0 ? [{ pages }] : [], hasReferences };
}
