import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { normalizeMintlifyMdx } from '@nibleaf/shared/mintlify-mdx';
import { MAX_PAGE_CONTENT_BYTES } from '@nibleaf/shared/page-limits';
import { type NavigationLanguage, pagePath, readNavigation } from './navigation';
import { deriveTitle, parseFrontmatter } from './page-source';

/** Something the person running the command has to correct. */
export class InputError extends Error {
  /** Printed before the error, because they often name its cause. */
  readonly warnings: readonly string[];

  constructor(message: string, warnings: readonly string[] = []) {
    super(message);
    this.warnings = warnings;
  }
}

export const DOCS_FOLDER_LIMITS = {
  entries: 100_000,
  pages: 5000,
  pageBytes: MAX_PAGE_CONTENT_BYTES,
  totalBytes: 64 * 1024 * 1024,
  configBytes: 2 * 1024 * 1024,
};

const CONFIG_FILES = ['docs.json', 'mint.json'];
const MARKDOWN_FILE = /\.mdx?$/i;
const LETTERS = /\p{L}+/gu;
export const ARABIC = /\p{Script=Arabic}/u;

interface DocsPage {
  id: string;
  kind: 'PAGE';
  /** The file path from the docs folder, without an extension. */
  path: string;
  title: string;
  description: string | null;
  content: string;
  languageCode: string;
  icon: null;
  hidden: false;
  config: null;
}

export interface DocsFolder {
  /** The default language comes first. */
  languages: Array<{ code: string; pages: DocsPage[] }>;
  warnings: string[];
}

const megabytes = (bytes: number): string => `${bytes / 1024 / 1024} MB`;
const examples = (paths: string[]): string => `${paths.slice(0, 3).join(', ')}${paths.length > 3 ? ` and ${paths.length - 3} more` : ''}`;
const utf8 = new TextDecoder();

/** Every Markdown file by page path. Links are left alone, so nothing outside the folder is read. */
async function findFiles(root: string, limits: typeof DOCS_FOLDER_LIMITS) {
  const pages = new Map<string, string>();
  const links: string[] = [];
  const configs = new Set<string>();
  const folders = [''];
  let entries = 0;
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    for (const entry of await readdir(join(root, folder), { withFileTypes: true })) {
      entries += 1;
      if (entries > limits.entries) {
        throw new InputError(`The folder holds more than ${limits.entries} files and folders. Choose the docs folder itself.`);
      }
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const path = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) links.push(path);
      else if (entry.isDirectory()) folders.push(path);
      else if (entry.isFile() && CONFIG_FILES.includes(path)) configs.add(path);
      else if (entry.isFile() && MARKDOWN_FILE.test(entry.name)) {
        const key = pagePath(path);
        // An import prefers the .mdx file when both exist.
        if (!pages.has(key) || /\.mdx$/i.test(entry.name)) pages.set(key, path);
      }
      if (pages.size > limits.pages) throw new InputError(`The folder has more than ${limits.pages} Markdown files, which is the limit.`);
    }
  }
  const linkedConfig = CONFIG_FILES.find((name) => links.includes(name));
  if (linkedConfig) throw new InputError(`${linkedConfig} is a symbolic link, and links are not followed. Replace it with the file.`);
  return { pages, links: links.sort(), config: CONFIG_FILES.find((name) => configs.has(name)) };
}

async function readConfig(root: string, name: string, limits: typeof DOCS_FOLDER_LIMITS): Promise<Record<string, unknown>> {
  const file = join(root, name);
  if ((await lstat(file)).size > limits.configBytes)
    throw new InputError(`${name} is larger than ${megabytes(limits.configBytes)}, which is the limit.`);
  let config: unknown;
  try {
    config = JSON.parse(utf8.decode(await readFile(file)));
  } catch {
    // Reported below with every other shape that is not an object.
  }
  if (typeof config !== 'object' || config === null || Array.isArray(config)) throw new InputError(`${name} is not valid JSON.`);
  return config as Record<string, unknown>;
}

/** The name an untitled page gets its title from. A plain Git import reads `billing/index.md` as the page of its folder. */
const gitPageName = (path: string): string => {
  const name = basename(path);
  return /^(?:index|readme)$/i.test(name) && path.includes('/') ? basename(dirname(path)) : name;
};

/** Arabic when most letters are Arabic, otherwise English. */
function detectLanguage(pages: ReadonlyArray<{ title: string; content: string }>): string {
  let letters = 0;
  let arabic = 0;
  for (const page of pages) {
    for (const [word] of `${page.title}\n${page.content}`.matchAll(LETTERS)) {
      letters += word.length;
      if (ARABIC.test(word)) arabic += word.length;
    }
  }
  return arabic > letters / 2 ? 'ar' : 'en';
}

/** Read a local docs folder into the pages an import would create from it. */
export async function loadDocsFolder(folder: string, language?: string, limits = DOCS_FOLDER_LIMITS): Promise<DocsFolder> {
  const root = await realpath(folder).catch(() => undefined);
  if (!root || !(await lstat(root)).isDirectory()) throw new InputError(`There is no folder at ${folder}.`);

  const found = await findFiles(root, limits);
  const warnings: string[] = [];
  if (found.links.length > 0) warnings.push(`Symbolic links skipped: ${examples(found.links)}`);

  let listed: NavigationLanguage[];
  if (found.config) {
    const navigation = readNavigation(await readConfig(root, found.config, limits));
    listed = navigation.languages;
    if (navigation.hasReferences) warnings.push(`${found.config} uses $ref. Pages listed in the referenced files are not included.`);
    if (listed.length === 0) throw new InputError(`The navigation in ${found.config} lists no pages.`, warnings);
    if (language && listed.some(({ code }) => code)) throw new InputError(`${found.config} already sets the languages. Remove --lang.`, warnings);
    const missing = listed.flatMap(({ pages }) => pages.filter((page) => !found.pages.has(page.path)).map((page) => page.path));
    if (missing.length > 0) {
      warnings.push(`Pages in ${found.config} without a file, which would stop a Mintlify import: ${examples(missing)}`);
    }
  } else {
    // A Git import creates pages in the order of their file paths.
    const files = [...found.pages].filter(([, file]) => basename(file) !== 'SUMMARY.md').sort(([, left], [, right]) => (left < right ? -1 : 1));
    listed = [{ pages: files.map(([path]) => ({ path })) }];
  }

  // Sizes are checked before anything is read.
  const sizes = new Map<string, number>();
  const oversized: string[] = [];
  let totalBytes = 0;
  for (const path of new Set(listed.flatMap(({ pages }) => pages.map((page) => page.path)))) {
    const file = found.pages.get(path);
    if (!file) continue;
    const { size } = await lstat(join(root, file));
    if (size > limits.pageBytes) {
      oversized.push(file);
      continue;
    }
    sizes.set(path, size);
    totalBytes += size;
    if (totalBytes > limits.totalBytes) {
      throw new InputError(`The pages add up to more than ${megabytes(limits.totalBytes)}, which is the limit.`, warnings);
    }
  }
  if (oversized.length > 0) {
    warnings.push(`Pages skipped because they are larger than ${megabytes(limits.pageBytes)}: ${examples(oversized)}`);
  }

  const languages: Array<{ code?: string; pages: Array<Pick<DocsPage, 'path' | 'title' | 'description' | 'content'>> }> = [];
  for (const { code, pages } of listed) {
    const read: (typeof languages)[number]['pages'] = [];
    for (const { path, title } of pages) {
      const file = found.pages.get(path);
      if (!(file && sizes.has(path))) continue;
      // Git may check files out with Windows line endings. An import reads them without.
      const { meta, body } = parseFrontmatter(utf8.decode(await readFile(join(root, file))).replaceAll('\r\n', '\n'));
      read.push({
        path,
        title: (title ?? deriveTitle(meta, body, found.config ? basename(path) : gitPageName(path))).slice(0, 200),
        description: meta.description?.slice(0, 500) || null,
        // A Mintlify import turns the titles of accordions, steps and tabs into headings. A plain Git import keeps the text as it is.
        content: found.config ? normalizeMintlifyMdx(body) : body,
      });
    }
    languages.push({ code, pages: read });
  }
  if (languages.every(({ pages }) => pages.length === 0)) throw new InputError('The folder has no Markdown pages to search.', warnings);

  let position = 0;
  return {
    warnings,
    languages: languages.map(({ code, pages }) => {
      const languageCode = code ?? language ?? detectLanguage(pages);
      return {
        code: languageCode,
        pages: pages.map((page) => ({
          ...page,
          // Search orders equal scores by page ID, and an import creates pages, and so IDs, in this order.
          id: String(position++).padStart(6, '0'),
          kind: 'PAGE',
          languageCode,
          icon: null,
          hidden: false,
          config: null,
        })),
      };
    }),
  };
}
