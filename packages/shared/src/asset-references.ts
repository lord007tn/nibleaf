import { type DefaultTreeAdapterTypes, parseFragment } from 'parse5';
import type { SiteSnapshot, SnapshotPage, SnapshotPageConfig, SnapshotProject } from './site';

export class AssetReferenceBudgetExceeded extends Error {
  constructor() {
    super('Published asset references exceed the processing budget.');
  }
}
export class AssetReferenceBudget {
  remaining: number;
  constructor(remaining: number) {
    this.remaining = remaining;
  }
  spend(units = 1): void {
    this.remaining -= units;
    if (this.remaining < 0) throw new AssetReferenceBudgetExceeded();
  }
}

/** Work tokens count characters and metadata steps, rather than request keys. */
export class AssetBuildTokens {
  private tokens: number;
  private at: number;
  constructor(
    readonly capacity: number,
    private readonly perSecond: number,
    private readonly clock = Date.now,
  ) {
    this.tokens = capacity;
    this.at = clock();
  }
  take(units: number): boolean {
    if (!Number.isFinite(units) || units < 0) return false;
    const now = this.clock();
    this.tokens = Math.min(this.capacity, this.tokens + (Math.max(0, now - this.at) * this.perSecond) / 1000);
    this.at = now;
    if (units > this.tokens) return false;
    this.tokens -= units;
    return true;
  }
}

export type PublishedAssetReferences = {
  version: 1;
  projectId: string;
  pageIds: string[];
  parents: number[];
  entries: [string, number[], number[]][];
  chromeKeys: string[];
  chromeBase: SnapshotProject;
  /** The files readers can reach: used by a visible page (in any language or
   *  version, also one that is switched off), the API reference or a published
   *  redirect. Sorted. Absent when it could not be made, and in publishes from
   *  before it existed: then nobody can tell, and every file stays readable. */
  readerKeys?: string[];
  weight: number;
};
export const MAX_PUBLISHED_ASSET_INDEX_BYTES = 16 * 1024 * 1024;
const MAX_BINDINGS = 1_000_000;
/** Limits for the readers' file list alone. Past them a publish goes through without the list. */
const MAX_READER_KEY_CHARACTERS = 4 * 1024 * 1024;
const MAX_OPENAPI_WORK = 64 * 1024 * 1024;
/** No stored name is this long: storage takes keys of at most 1,024 bytes, and
 *  the longest one Nibleaf makes (an import's) has about 700 characters. */
const MAX_NAME = 2048;
const REFERENCE = /projects\/[A-Za-z0-9._~%+-]+\/assets\/[A-Za-z0-9._~%+/@!=;:$&-]+/g;

const decodePercent = (text: string): string =>
  text.replace(/(?:%[0-9a-f]{2})+/gi, (part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });

/** Named character references by name, as the HTML parser reads them. A name it does not know stands for itself. */
const namedReferences = new Map<string, string>();
/** More than the names HTML has (about 2,200), so only made-up ones run into it. */
const MAX_NAMES = 4096;
const namedReference = (name: string): string => {
  let text = namedReferences.get(name);
  if (text === undefined) {
    const [element] = parseFragment(`<a title="&${name};">`).childNodes;
    text = (element as DefaultTreeAdapterTypes.Element).attrs[0]?.value ?? `&${name};`;
    if (namedReferences.size >= MAX_NAMES) namedReferences.clear();
    namedReferences.set(name, text);
  }
  return text;
};
/** As a browser reads them: numbers of any length, with or without the semicolon. */
const decodeReferences = (text: string): string => {
  const names = new Set<string>();
  return text.replace(
    /&(?:#(?:[xX]([0-9a-fA-F]+)|([0-9]+));?|([A-Za-z][A-Za-z0-9]{1,31});|(amp|AMP|gt|GT|lt|LT|quot|QUOT)(?![A-Za-z0-9=]))/g,
    (reference, hex?: string, decimal?: string, name?: string, legacy?: string) => {
      const named = name ?? legacy;
      if (named) return names.add(named).size > MAX_NAMES ? reference : namedReference(named);
      const code = hex ? Number.parseInt(hex, 16) : Number(decimal);
      return code > 0 && code <= 0x10_ff_ff ? String.fromCodePoint(code) : reference;
    },
  );
};

const unescapeBackslashes = (text: string): string => text.replace(/\\([!-/:-@[-`{-~])/g, '$1');

/** Only the path of a resolved address is read, so any host does. */
const ANY_SITE = 'https://site.invalid/';
/** What can't be inside an address: spaces, quotes and brackets. */
const ADDRESS = /[^\s"'<>()[\]{}|`,]+/g;
const MAX_ADDRESS = 4096;

/** The path a browser requests for each address in the text, percent-decoded
 *  once as the file route does. The URL parser resolves dot segments and
 *  backslashes. An address inside another one (`?src=/api/…`) is read too. */
function* requestedPaths(text: string): Generator<string> {
  for (const [run] of text.matchAll(ADDRESS)) {
    if (run.length > MAX_ADDRESS || !(run.includes('assets') || run.includes('%'))) continue;
    const starts = new Set([0, run.indexOf('/'), run.search(/https?:/i)]);
    for (let at = run.indexOf('='); at >= 0 && starts.size < 8; at = run.indexOf('=', at + 1)) starts.add(at + 1);
    for (const start of starts) {
      if (start < 0) continue;
      const url = URL.parse(run.slice(start), ANY_SITE);
      if (url?.pathname.includes('assets') || url?.pathname.includes('%')) yield decodePercent(url.pathname);
    }
  }
}

/** The texts to look for file names in: the text with character references,
 *  percent-encoding and backslash escapes (Markdown, JSON) undone, with and
 *  without the last step because a backslash can also end an address, and then
 *  the paths a browser would request. A browser drops tabs and line breaks
 *  inside an address, so the text is read without them too; between addresses
 *  they still separate, in the text as it is. */
function* readings(text: string): Generator<string> {
  const plain = text.includes('&') ? decodeReferences(text) : text;
  const versions = plain.includes('\\') ? [plain, unescapeBackslashes(plain)] : [plain];
  const joined = plain.replace(/[\t\n\r]+/g, '');
  if (joined !== plain && joined.includes('assets')) versions.push(joined);
  for (const version of versions) yield decodePercent(version);
  if (!text.includes('assets') && !joined.includes('assets') && !plain.includes('%')) return;
  for (const version of versions) yield* requestedPaths(version);
}

/** The names a match can stand for. Punctuation after an address can also be the
 *  end of a stored name (`photo.png@2x`), so the match is kept as it is and
 *  shorter readings are added: without what trails the last letter or digit, and
 *  cut where a parameter or a new clause can begin. */
const candidates = (match: string): Set<string> => {
  const found = new Set<string>();
  const add = (text: string) => {
    let end = text.length;
    while (end > 0 && !/[A-Za-z0-9]/.test(text[end - 1] ?? '')) end--;
    found.add(text.slice(0, end));
  };
  found.add(match);
  add(match);
  const name = match.indexOf('/assets/') + '/assets/'.length;
  let cuts = 0;
  for (let at = name; at < match.length && cuts < 8; at++) {
    if (!'&;:!=$'.includes(match[at] ?? '')) continue;
    cuts++;
    add(match.slice(0, at));
  }
  return found;
};

/** How an imported file's name goes on from the hash of its source. Files from
 *  one source can share the hash, so only hash and file name together name one. */
const IMPORTED = /^imports\/[a-z0-9-]*?([0-9a-f]{24}-.+)$/s;

/** The part of a stored name that no other file shares: the random id of an
 *  upload, or an imported file's source hash with its file name. Null for a name without one. */
const uniqueId = (key: string): string | null => {
  const name = key.slice(key.indexOf('/assets/') + '/assets/'.length);
  return (IMPORTED.exec(name) ?? /^([A-Za-z0-9_-]{20})(?=[-.])/.exec(name))?.[1] ?? null;
};

/** Punctuation that can close a sentence or emphasis right after a name. */
const CLOSING = new Set('.,:;!*_~/');
/** What can't continue a name or address. */
const DELIMITER = /[\s"'`<>()[\]{}?#&|\\]/;
/** Whether the text at `at` is this name, whole, and not the start of a longer
 *  one: after closing punctuation comes a delimiter or the end of the text. The
 *  work over a whole text is linear: a name is never only punctuation, so the
 *  punctuation after one occurrence is not read again after another. */
const isNameAt = (text: string, name: string, at: number): boolean => {
  if (!text.startsWith(name, at)) return false;
  let end = at + name.length;
  while (CLOSING.has(text.charAt(end))) end++;
  return end === text.length || DELIMITER.test(text.charAt(end));
};

/** The safety net for an address no reading above gets right: a file counts as
 *  used where its unique id stands in the text. Where the text could name two
 *  imported files, it names neither: only their address tells them apart. */
class StoredFiles {
  /** By the 20 characters of an upload's id or the 24 of an import's hash. */
  private readonly byStart = new Map<string, { id: string; key: string }[]>();
  constructor(stored: readonly string[]) {
    for (const key of stored) {
      const id = uniqueId(key);
      if (!id) continue;
      const start = id.slice(0, 24);
      const same = this.byStart.get(start);
      if (same) same.push({ id, key });
      else this.byStart.set(start, [{ id, key }]);
    }
  }
  *find(text: string, accept: (key: string) => void): Generator<number> {
    if (this.byStart.size === 0) return;
    for (const { 0: run, index } of text.matchAll(/[A-Za-z0-9_-]{20,}/g)) {
      yield run.length * 2;
      for (let at = 0; at + 20 <= run.length; at++) {
        for (const file of this.byStart.get(run.slice(at, at + 20)) ?? []) accept(file.key);
        const imported = this.byStart.get(run.slice(at, at + 24))?.filter(({ id }) => isNameAt(text, id, index + at));
        if (imported?.length === 1 && imported[0]) accept(imported[0].key);
      }
    }
  }
}

/** Yield work before executing it. Drivers reserve global tokens outside the request callback. */
function* references(value: unknown, accept: (key: string) => void, stored?: StoredFiles): Generator<number> {
  yield 1;
  if (typeof value === 'string') {
    yield value.length;
    for (const text of readings(value)) {
      yield 1;
      for (const match of text.matchAll(REFERENCE)) {
        yield match[0].length + 1;
        // What goes on past the longest name is no stored file, but can begin with one (`a.png&…`).
        for (const key of candidates(match[0].slice(0, MAX_NAME))) accept(key);
        yield 1;
      }
      if (stored) yield* stored.find(text, accept);
    }
  } else if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      yield* references(key, accept, stored);
      yield* references((value as Record<string, unknown>)[key], accept, stored);
    }
  }
}

/** Which of the site's stored files a value uses, by the same reading as the published index. */
export const assetKeysIn = (value: unknown, stored: readonly string[]): Set<string> => {
  const known = new Set(stored);
  const used = new Set<string>();
  const accept = (key: string) => {
    if (known.has(key)) used.add(key);
  };
  for (const _work of references(value, accept, new StoredFiles(stored)));
  return used;
};

/** Every reading of all text in a value, for {@link mentionsAsset}. */
export const assetReferenceText = (value: unknown): string => {
  const texts = new Set<string>();
  const walk = (item: unknown): void => {
    if (typeof item === 'string') for (const text of readings(item)) texts.add(text);
    else if (item && typeof item === 'object') for (const [key, child] of Object.entries(item)) [key, child].forEach(walk);
  };
  walk(value);
  return [...texts].join('\n');
};

/** Whether text from {@link assetReferenceText} holds a stored file's whole name,
 *  or the random id of an upload. */
export const mentionsAsset = (text: string, key: string): boolean => {
  const id = uniqueId(key);
  if (id?.length === 20) return text.includes(id);
  const name = id ?? key;
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) if (isNameAt(text, name, at)) return true;
  return false;
};

/** Only the presentation fields the navigation tree reads. */
const navigationConfig = (config: SnapshotPageConfig | null): SnapshotPageConfig | null => {
  if (!config) return null;
  const kept: SnapshotPageConfig = {};
  if (config.sidebarTitle !== undefined) kept.sidebarTitle = config.sidebarTitle;
  if (config.tag !== undefined) kept.tag = config.tag;
  if (config.category !== undefined) kept.category = config.category;
  if (config.categoryIcon !== undefined) kept.categoryIcon = config.categoryIcon;
  if (config.categoryOrder !== undefined) kept.categoryOrder = config.categoryOrder;
  return Object.keys(kept).length > 0 ? kept : null;
};

/** An ancestor kept for navigation becomes a body-less group: it can label and
 *  nest the granted pages, but no content surface treats it as a readable page. */
export const navigationOnly = (page: SnapshotPage): SnapshotPage => ({
  id: page.id,
  parentId: page.parentId,
  versionId: page.versionId,
  ...(page.createdAt !== undefined ? { createdAt: page.createdAt } : {}),
  updatedAt: page.updatedAt,
  languageCode: page.languageCode,
  kind: 'GROUP',
  title: page.title,
  slug: page.slug,
  path: page.path,
  icon: page.icon,
  description: null,
  content: '',
  config: navigationConfig(page.config),
  translationKey: page.translationKey,
  position: page.position,
  hidden: page.hidden,
});

/** Measure the traversal and serialization before fingerprinting a live chrome value in the background. */
export const serializedAssetReferenceValue = (value: unknown, spend: (units: number) => void): string => {
  let total = 0;
  for (const work of references(value, () => undefined)) {
    spend(work);
    total += work;
  }
  spend(total);
  return JSON.stringify(value);
};

/** Files named by the API reference and the published redirects, or null past the limits. */
function* sharedReaderKeys(snapshot: SiteSnapshot, stored: StoredFiles): Generator<number, Set<string> | null> {
  const found = new Set<string>();
  const redirects = (snapshot.project.config as { redirects?: unknown } | null)?.redirects;
  let spent = 0;
  try {
    for (const work of references([snapshot.openapi ?? null, redirects ?? null], (key) => found.add(Array.from(key).join('')), stored)) {
      spent += work;
      if (spent > MAX_OPENAPI_WORK) return null;
      yield work;
    }
  } catch (error) {
    if (error instanceof AssetReferenceBudgetExceeded) return null;
    throw error;
  }
  return found;
}

/** Produced once by the publish worker, separate from the public snapshot. Arrays are already sorted for lookup.
 *  `stored` holds the site's stored file names; null when they could not be read. */
export function* assetReferenceIndexBuild(
  snapshot: SiteSnapshot,
  maxWork = 256 * 1024 * 1024,
  stored: readonly string[] | null = [],
): Generator<number, PublishedAssetReferences> {
  let remaining = maxWork;
  function* charge(units: number): Generator<number> {
    remaining -= units;
    if (remaining < 0) throw new AssetReferenceBudgetExceeded();
    yield units;
  }
  const pagesById = new Map<string, SnapshotPage>();
  for (const page of snapshot.pages) {
    yield* charge(page.id.length + 1);
    if (pagesById.has(page.id)) throw new Error('Duplicate published page id');
    pagesById.set(page.id, page);
  }
  const pageIds = [...pagesById.keys()];
  yield* charge(Math.ceil(pageIds.length * Math.log2(pageIds.length + 1)) * 32);
  pageIds.sort();
  const positions = new Map(pageIds.map((id, position) => [id, position]));
  const files = new StoredFiles(stored ?? []);
  const readerKeys = stored ? yield* sharedReaderKeys(snapshot, files) : null;
  const parents: number[] = [];
  const entries = new Map<string, [string, number[], number[]]>();
  let bindings = 0;
  for (const [position, id] of pageIds.entries()) {
    const page = pagesById.get(id);
    if (!page) throw new Error('Published page is missing');
    parents.push(page.parentId ? (positions.get(page.parentId) ?? -1) : -1);
    // Readers see a group only in the navigation, never its text or its page settings.
    const navigation = navigationOnly(page);
    for (const [value, kind] of [
      [page.kind === 'GROUP' ? navigation : page, 1],
      [navigation, 2],
    ] as const) {
      const accept = (key: string) => {
        let entry = entries.get(key);
        if (!entry) {
          const owned = Array.from(key).join('');
          entry = [owned, [], []];
          entries.set(owned, entry);
        }
        if (entry[kind].at(-1) !== position) {
          if (++bindings > MAX_BINDINGS) throw new AssetReferenceBudgetExceeded();
          entry[kind].push(position);
        }
        if (!page.hidden) readerKeys?.add(entry[0]);
      };
      for (const work of references(value, accept, files)) yield* charge(work);
    }
  }
  const chrome = new Set<string>();
  let chromeWork = 0;
  for (const work of references(snapshot.project, (key) => chrome.add(Array.from(key).join('')))) {
    chromeWork += work;
    yield* charge(work);
  }
  const sorted = [...entries.values()];
  yield* charge(Math.ceil(sorted.length * Math.log2(sorted.length + 1)) * 64);
  sorted.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const chromeKeys = [...chrome].sort();
  const index: PublishedAssetReferences = {
    version: 1,
    projectId: snapshot.project.id,
    pageIds,
    parents,
    entries: sorted,
    chromeKeys,
    chromeBase: snapshot.project,
    weight: 0,
  };
  // JSON characters and array/object overhead are charged before serialization, outside request handling.
  const estimated =
    pageIds.reduce((sum, id) => sum + id.length * 2 + 24, 0) +
    sorted.reduce((sum, entry) => sum + entry[0].length * 2 + (entry[1].length + entry[2].length) * 8 + 128, 0);
  yield* charge(estimated + chromeWork * 2);
  // Two bytes per UTF-16 code unit approximate hydrated strings; the extra terms cover array/object slots.
  index.weight = JSON.stringify(index).length * 2 + sorted.length * 96 + pageIds.length * 24;
  if (index.weight > MAX_PUBLISHED_ASSET_INDEX_BYTES) throw new AssetReferenceBudgetExceeded();
  if (!readerKeys) return index;
  const list = [...readerKeys];
  const characters = list.reduce((sum, key) => sum + key.length, 0);
  const weight = index.weight + characters * 2 + list.length * 24;
  if (characters > MAX_READER_KEY_CHARACTERS || weight > MAX_PUBLISHED_ASSET_INDEX_BYTES) return index;
  yield characters;
  return { ...index, readerKeys: list.sort(), weight };
}

export const buildAssetReferencesSync = (snapshot: SiteSnapshot, spend: (units: number) => void, maxWork?: number): PublishedAssetReferences => {
  const build = assetReferenceIndexBuild(snapshot, maxWork);
  let step = build.next();
  while (!step.done) {
    spend(step.value);
    step = build.next();
  }
  return step.value;
};

const contains = (positions: number[], position: number, budget: AssetReferenceBudget): boolean => {
  let low = 0;
  let high = positions.length - 1;
  while (low <= high) {
    budget.spend();
    const middle = (low + high) >>> 1;
    const candidate = positions[middle];
    if (candidate === position) return true;
    if (candidate !== undefined && candidate < position) low = middle + 1;
    else high = middle - 1;
  }
  return false;
};

export const assetKeyInSortedList = (keys: string[], key: string, budget: AssetReferenceBudget): boolean => {
  let low = 0;
  let high = keys.length - 1;
  while (low <= high) {
    budget.spend();
    const middle = (low + high) >>> 1;
    const candidate = keys[middle];
    if (typeof candidate !== 'string') return false;
    budget.spend(candidate.length + key.length);
    if (candidate === key) return true;
    if (candidate < key) low = middle + 1;
    else high = middle - 1;
  }
  return false;
};

/** Every search comparison, grant and ancestor step consumes the request budget. */
export const pageReferencesAsset = (index: PublishedAssetReferences, key: string, granted: Set<string>, budget: AssetReferenceBudget): boolean => {
  budget.spend();
  if (index.version !== 1 || index.pageIds.length !== index.parents.length) return false;
  let low = 0;
  let high = index.entries.length - 1;
  let entry: PublishedAssetReferences['entries'][number] | undefined;
  while (low <= high) {
    budget.spend();
    const middle = (low + high) >>> 1;
    const candidate = index.entries[middle];
    if (!candidate || typeof candidate[0] !== 'string') return false;
    budget.spend(candidate[0].length + key.length);
    if (candidate[0] === key) {
      entry = candidate;
      break;
    }
    if (candidate[0] < key) low = middle + 1;
    else high = middle - 1;
  }
  if (!entry) return false;
  // Small direct posting lists avoid resolving unrelated grants.
  if (entry[1].length <= granted.size) {
    for (const position of entry[1]) {
      budget.spend();
      const id = index.pageIds[position];
      if (typeof id !== 'string') return false;
      budget.spend(id.length);
      if (granted.has(id)) return true;
    }
    if (!entry[2].length) return false;
  }
  const ancestors = new Set<number>();
  for (const id of granted) {
    budget.spend();
    let left = 0;
    let right = index.pageIds.length - 1;
    let position = -1;
    while (left <= right) {
      budget.spend();
      const middle = (left + right) >>> 1;
      const candidate = index.pageIds[middle];
      if (typeof candidate !== 'string') return false;
      budget.spend(candidate.length + id.length);
      if (candidate === id) {
        position = middle;
        break;
      }
      if (candidate < id) left = middle + 1;
      else right = middle - 1;
    }
    if (position < 0) continue;
    if (contains(entry[1], position, budget)) return true;
    let parent = index.parents[position] ?? -1;
    while (parent >= 0 && !ancestors.has(parent)) {
      budget.spend();
      if (!Number.isInteger(parent) || parent >= index.parents.length) return false;
      ancestors.add(parent);
      if (contains(entry[2], parent, budget)) return true;
      parent = index.parents[parent] ?? -1;
    }
  }
  return false;
};

/** Legacy fallback: one metadata pass per ancestry level, never one pass per grant. */
export const legacyReaderReferencesAsset = (
  snapshot: SiteSnapshot,
  key: string,
  granted: Set<string>,
  budget: AssetReferenceBudget,
  globalSpend: (units: number) => void,
): boolean => {
  const spend = (units: number) => {
    budget.spend(units);
    globalSpend(units);
  };
  let wanted = new Set<string>();
  for (const id of granted) {
    spend(id.length + 1);
    wanted.add(id);
  }
  const seen = new Set<string>();
  let direct = true;
  while (wanted.size) {
    const next = new Set<string>();
    for (const page of snapshot.pages) {
      spend(page.id.length + 1);
      if (!wanted.has(page.id) || seen.has(page.id)) continue;
      seen.add(page.id);
      let found = false;
      for (const work of references(direct ? page : navigationOnly(page), (reference) => {
        if (reference === key) found = true;
      })) {
        spend(work);
        if (found) return true;
      }
      if (page.parentId && !seen.has(page.parentId)) next.add(page.parentId);
    }
    wanted = next;
    direct = false;
  }
  return false;
};
