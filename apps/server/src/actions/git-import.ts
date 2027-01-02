import { execFile } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { mkdtemp, readdir, readFile, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { type Page, prisma } from '@nibleaf/database';
import { isSupportedPageIcon } from '@nibleaf/shared/page-icons';
import { exceedsUtf8Bytes, MAX_PAGE_CONTENT_BYTES, oversizedPageContent } from '@nibleaf/shared/page-limits';
import { slugify, slugifyUnicode } from '@nibleaf/shared/utils';
import type { GitConfig } from '@nibleaf/validators';
import got, { type Response } from 'got';
import { z } from 'zod';
import { AppError, badRequest } from '@/errors';
import { isPrivateIp } from '@/lib/client-ip';
import { assertBranchInProject, getDefaultBranch } from './branches';
import { readGitFile, visibilityFields } from './git/visibility';
import { sameGitImportSource } from './git-import-source';
import { createImportHistory, saveOverwrittenPage } from './import-overwrite';
import { CLEANUP_TRANSACTION, isCleanupLockTimeout, limitCleanupLockWait } from './importers/cleanup-locks';
import { deriveTitle, humanize, MAX_IMPORT_FILES } from './importers/content';
import { getGitHubTextFile, listGitHubFiles } from './importers/github';
import { ensureGroupPage, type ImportTarget } from './importers/persistence';
import { importName } from './importers/repository-file';
import { assertLanguageInProject, getDefaultLanguage } from './languages';
import { createPage } from './pages';
import { readProjectGitSettings, writeProjectSettings } from './project-settings-storage';
import { assertProjectInOrg } from './projects';

const execFileAsync = promisify(execFile);

interface MarkdownFile {
  path: string;
  read: () => Promise<string | null>;
}

// Listing needs a separate budget from downloading bodies. An unread path
// can still be the rightful owner of an existing page.
const MAX_MARKDOWN_PATHS = 10_000;
const MAX_VISITED_ENTRIES = 200_000;
const GITLAB_PAGE_SIZE = 100;
const MAX_GITLAB_PAGES = 100;
const isMarkdown = (name: string) => name.endsWith('.md') || name.endsWith('.mdx');

interface MarkdownListing {
  paths: string[];
  files: MarkdownFile[];
  incomplete: boolean;
  unreadable?: number;
}

export interface GitImportSummary {
  files: number;
  /** Files beyond the read limit, included in skipped. */
  overLimit: number;
  listingIncomplete: boolean;
  imported: number;
  updated: number;
  skipped: number;
  /** Repository paths skipped (and counted in `skipped`) because the file, or
   *  the page it would write, is over the page size cap. */
  tooLarge: string[];
  hidden?: string[];
}

/** Repository files are read up to this size. It is above the page cap so a
 *  page already over the cap can still be shrunk by a re-import; the page body
 *  itself is held to the shared page rule after decoding. */
const MAX_GIT_SOURCE_READ_BYTES = 4 * MAX_PAGE_CONTENT_BYTES;

/** A repository file larger than MAX_GIT_SOURCE_READ_BYTES: skipped, not read. */
class GitSourceTooLarge extends Error {}

const normalizeRemoteUrl = (value: string, label: string): URL => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw badRequest(`Enter a valid ${label}.`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw badRequest(`${label} must use http(s).`);
  }
  if (url.username || url.password) {
    throw badRequest(`${label} must not include embedded credentials.`);
  }
  return url;
};

const assertPublicRemoteUrl = async (value: string, label: string): Promise<URL> => {
  const url = normalizeRemoteUrl(value, label);
  try {
    const records = await lookup(url.hostname, { all: true, verbatim: true });
    if (records.length === 0 || records.some((record) => isPrivateIp(record.address))) {
      throw badRequest(`${label} must resolve to a public host.`);
    }
  } catch (error) {
    if (error instanceof Error && error.message === `${label} must resolve to a public host.`) {
      throw error;
    }
    throw badRequest(`${label} could not be resolved. Check the hostname and try again.`);
  }
  return url;
};

const fetchGitLab = async (url: URL, retry = true): Promise<Response<string>> => {
  try {
    const response = await got(url, {
      headers: { 'User-Agent': 'nibleaf' },
      followRedirect: false,
      retry: { limit: 0 },
      timeout: { request: 30_000 },
      throwHttpErrors: false,
    });
    if (retry && (response.statusCode === 429 || (response.statusCode >= 500 && response.statusCode < 600))) {
      const after = response.headers?.['retry-after'];
      const wait = after && !Number.isFinite(Number(after)) ? Date.parse(after) - Date.now() : Number(after) * 1000;
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, Math.min(wait, 5000)));
      return fetchGitLab(url, false);
    }
    if (response.statusCode >= 300 && response.statusCode < 400) throw new Error('redirect rejected');
    return response;
  } catch (error) {
    if (retry && (error as NodeJS.ErrnoException).code === 'ETIMEDOUT') return fetchGitLab(url, false);
    throw badRequest('Could not reach the public GitLab instance without following a redirect. Check its URL and availability.');
  }
};

/** A GitLab raw file, or null when it is missing. The download is cancelled as
 *  soon as it passes MAX_GIT_SOURCE_READ_BYTES. */
const readGitLabFile = async (url: URL | string): Promise<string | null> => {
  const abort = new AbortController();
  let tooLarge = false;
  const request = got(url, {
    headers: { 'User-Agent': 'nibleaf' },
    followRedirect: false,
    retry: { limit: 0 },
    throwHttpErrors: false,
    responseType: 'buffer',
    signal: abort.signal,
  });
  request.on('downloadProgress', (progress) => {
    if (progress.transferred > MAX_GIT_SOURCE_READ_BYTES && !tooLarge) {
      tooLarge = true;
      abort.abort();
    }
  });
  let response: Awaited<typeof request>;
  try {
    response = await request;
  } catch {
    if (tooLarge) throw new GitSourceTooLarge();
    throw badRequest('Could not reach the public GitLab instance without following a redirect. Check its URL and availability.');
  }
  if (response.statusCode >= 300 && response.statusCode < 400) {
    throw badRequest('Could not reach the public GitLab instance without following a redirect. Check its URL and availability.');
  }
  if (!response.ok) return null;
  if (response.body.byteLength > MAX_GIT_SOURCE_READ_BYTES) throw new GitSourceTooLarge();
  return new TextDecoder().decode(response.body);
};

const normalizeInstanceUrl = (value?: string): string => {
  const raw = value?.trim() || 'https://gitlab.com';
  const url = normalizeRemoteUrl(raw, 'GitLab instance URL');
  url.pathname = url.pathname.replace(/\/+$/, '');
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/+$/, '');
};

/** Normalize a repository-relative content directory and reject anything that
 * could escape the temporary clone. This runs even for settings written before
 * the validator gained the same restriction. */
export const normalizeGitContentPath = (value?: string): string => {
  const raw = value?.trim() ?? '';
  if (!raw) {
    return '';
  }
  const slashPath = raw.replace(/\\/g, '/');
  const parts = slashPath.split('/').filter(Boolean);
  if (slashPath.startsWith('/') || /^[A-Za-z]:/.test(slashPath) || parts.some((part) => part === '.' || part === '..')) {
    throw badRequest('Git content path must stay inside the repository.');
  }
  return parts.join('/');
};

const listGitLabFiles = async (projectPath: string, branch: string, basePath: string, instanceUrl?: string) => {
  const base = normalizeInstanceUrl(instanceUrl);
  const project = encodeURIComponent(projectPath);
  const files: Array<{ path: string; type: string }> = [];

  for (let page = 1; page <= MAX_GITLAB_PAGES; page++) {
    const url = new URL(`${base}/api/v4/projects/${project}/repository/tree`);
    url.searchParams.set('ref', branch);
    url.searchParams.set('recursive', 'true');
    url.searchParams.set('per_page', String(GITLAB_PAGE_SIZE));
    url.searchParams.set('page', String(page));
    if (basePath) {
      url.searchParams.set('path', basePath);
    }

    const res = await fetchGitLab(url);
    if (!res.ok) {
      throw badRequest(
        res.statusCode === 404
          ? 'Project, branch, or path not found. Imports support public GitLab repositories only.'
          : `GitLab API error (${res.statusCode}). Try again shortly.`,
        res.statusCode === 404 ? { reason: 'repository_or_folder_not_found' } : undefined,
      );
    }
    const chunk = z.array(z.object({ path: z.string(), type: z.string() })).parse(JSON.parse(res.body));
    files.push(...chunk.slice(0, GITLAB_PAGE_SIZE));
    if (chunk.length > GITLAB_PAGE_SIZE) return { files, incomplete: true };
    const next = res.headers?.['x-next-page'];
    if (next === '' || (next === undefined && chunk.length < GITLAB_PAGE_SIZE)) return { files, incomplete: false };
  }
  return { files, incomplete: true };
};

const gitLabRawFileUrl = (repo: string, branch: string, filePath: string, instanceUrl?: string) => {
  const base = normalizeInstanceUrl(instanceUrl);
  const url = new URL(`${base}/api/v4/projects/${encodeURIComponent(repo)}/repository/files/${encodeURIComponent(filePath)}/raw`);
  url.searchParams.set('ref', branch);
  return url.toString();
};

const assertSafeCloneUrl = async (value: string): Promise<string> => {
  const url = await assertPublicRemoteUrl(value, 'Public Git URL');
  url.hash = '';
  return url.toString();
};

const insideClone = async (root: string, candidate: string) => {
  const resolved = await realpath(candidate);
  const relative = path.relative(root, resolved);
  return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) ? null : resolved;
};

const walkMarkdownFiles = async (root: string, basePath: string) => {
  const paths: string[] = [];
  let visited = 0;
  let unreadable = 0;
  const walk = async (rel: string): Promise<boolean> => {
    const directory = await insideClone(root, path.join(root, rel));
    if (!directory) {
      unreadable++;
      return true;
    }
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.name === '.git') continue;
      if (++visited > MAX_VISITED_ENTRIES) return false;
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!(await walk(child))) return false;
      } else if (entry.isSymbolicLink()) {
        unreadable++;
      } else if (entry.isFile() && isMarkdown(entry.name)) {
        if (!(await insideClone(root, path.join(root, child)))) {
          unreadable++;
          continue;
        }
        if (paths.length === MAX_MARKDOWN_PATHS) return false;
        paths.push(child);
      }
    }
    return true;
  };
  const complete = await walk(basePath);
  return { paths: paths.sort(), incomplete: !complete, unreadable };
};

/** Prefer existing sources, keeping path order within both sets. */
const prioritizeSources = (paths: string[], linked: Set<string>) => {
  if (paths.length <= MAX_IMPORT_FILES) return paths;
  return [...paths.filter((file) => linked.has(file)), ...paths.filter((file) => !linked.has(file))];
};

const listGenericGitFiles = async (cloneUrl: string, branch: string, basePath: string, linked: Set<string>): Promise<MarkdownListing> => {
  const safeUrl = await assertSafeCloneUrl(cloneUrl);
  const dir = await mkdtemp(path.join(tmpdir(), 'nibleaf-git-'));
  try {
    await execFileAsync('git', ['clone', '--depth=1', '--single-branch', '--branch', branch, '--no-tags', safeUrl, dir], {
      timeout: 60_000,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        GIT_CONFIG_COUNT: '3',
        GIT_CONFIG_KEY_0: 'protocol.file.allow',
        GIT_CONFIG_VALUE_0: 'never',
        GIT_CONFIG_KEY_1: 'protocol.ssh.allow',
        GIT_CONFIG_VALUE_1: 'never',
        GIT_CONFIG_KEY_2: 'http.followRedirects',
        GIT_CONFIG_VALUE_2: 'false',
      },
    });
    const cloneRoot = await realpath(dir);
    const listing = await walkMarkdownFiles(cloneRoot, basePath);
    const selected = prioritizeSources(listing.paths, linked).slice(0, MAX_IMPORT_FILES);
    const loaded = await Promise.all(
      selected.map(async (file) => {
        const filePath = await insideClone(cloneRoot, path.join(cloneRoot, file));
        if (!filePath) return { path: file, tooLarge: false, content: null };
        const tooLarge = (await stat(filePath)).size > MAX_GIT_SOURCE_READ_BYTES;
        return { path: file, tooLarge, content: tooLarge ? '' : await readFile(filePath, 'utf8') };
      }),
    );
    const files = loaded.map((file) => ({
      path: file.path,
      read: async () => {
        if (file.tooLarge) throw new GitSourceTooLarge();
        return file.content;
      },
    }));
    return { ...listing, files };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw badRequest('Git is not installed in this Nibleaf runtime.');
    }
    throw badRequest('Could not clone the public Git repository. Check the URL, branch, and path.');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

/** Where one repository file lands: the folder (`dir`, repo-relative) whose
 * page group it joins and the name its slug derives from. `dir/index.md` and
 * `dir/README.md` stand for the folder itself, one level up. */
const importFileLocation = (relativePath: string): { dir: string; name: string } => {
  const segments = relativePath.split('/');
  const fileBase = (segments.pop() ?? '').replace(/\.(md|mdx)$/i, '');
  const relDir = segments.join('/');
  if (!/^(index|readme)$/i.test(fileBase)) return { dir: relDir, name: fileBase };
  return { dir: relDir.split('/').slice(0, -1).join('/'), name: relDir.split('/').filter(Boolean).pop() ?? fileBase };
};

/**
 * Each Git-imported page is linked to the repository file it came from by a
 * `PageGitImportSource` row (one path ↔ one page per branch/language). Re-imports
 * match files to pages through that row, never by position in a list of
 * look-alike names, so adding, renaming or removing a sibling (`Intro.md` next
 * to `intro.md`) cannot move one file's text onto another file's page. The row
 * is server-only: page settings, tree edits and published snapshots never see
 * it, and it is deleted with its page.
 */
type ScopePage = { id: string; parentId: string | null; kind: 'PAGE' | 'GROUP'; slug: string; title: string };

/**
 * Pages imported before identities existed have no source row. Adopt such a
 * page only when it sits where this file's earlier import put it: its Unicode
 * slug, the older ASCII-only slug (`café.md` → `caf`), or that slug's `-2` when
 * a folder group took the plain slug first. A page that already belongs to
 * another path is never taken.
 *
 * The older importer gave every name without ASCII letters (all Arabic names)
 * the slug `page`, so those files also try `page` / `page-2`. Several files
 * collapsed onto that one page, so it is adopted only by the file whose text
 * it holds exactly (`exactOnly`).
 */
const legacyImportedPage = (
  siblings: readonly ScopePage[],
  name: string,
  isAvailable: (page: ScopePage) => boolean,
): { page: ScopePage; exactOnly: boolean } | null => {
  const ascii = slugify(name);
  const candidates = [...new Set([slugifyUnicode(name), ascii].filter(Boolean))].map((slug) => ({ slug, exactOnly: false }));
  if (!ascii) candidates.push({ slug: 'page', exactOnly: true });
  for (const { slug, exactOnly } of candidates) {
    const options = siblings.some((page) => page.kind === 'GROUP' && page.slug === slug) ? [slug, `${slug}-2`] : [slug];
    for (const option of options) {
      const page = siblings.find((candidate) => candidate.kind === 'PAGE' && candidate.slug === option && isAvailable(candidate));
      if (page) return { page, exactOnly };
    }
  }
  return null;
};

const hasPrismaCode = (error: unknown, code: string) => typeof error === 'object' && error !== null && (error as { code?: unknown }).code === code;
const isUniqueViolation = (error: unknown) => hasPrismaCode(error, 'P2002');

/**
 * One-way import: pull Markdown/MDX files from a PUBLIC Git source (the configured
 * repo/branch/path on the project's org) into a configured or default branch/language,
 * recreating the folder structure as page groups. Idempotent — re-importing updates a
 * page in place (matched by its source file, see PageGitImportSource) instead of duplicating it. Public GitHub,
 * GitLab, and generic http(s) Git repositories are supported; private/OAuth/webhook/
 * two-way sync is intentionally outside this import path.
 */
export const importFromGitProvider = async (organizationId: string, projectId: string, userId?: string): Promise<GitImportSummary> => {
  await assertProjectInOrg(organizationId, projectId);

  const git = (await readProjectGitSettings(projectId)) as GitConfig;
  const provider = git.provider ?? 'github';
  if (provider !== 'github' && provider !== 'gitlab' && provider !== 'git') {
    throw badRequest('Connect a public Git repository first.');
  }
  const branch = git.branch?.trim() || 'main';
  const basePath = normalizeGitContentPath(git.path);
  const prefix = basePath ? `${basePath}/` : '';
  const safeGitLabInstance =
    provider === 'gitlab'
      ? normalizeInstanceUrl((await assertPublicRemoteUrl(git.instanceUrl?.trim() || 'https://gitlab.com', 'GitLab instance URL')).toString())
      : undefined;

  const branchRow = git.importBranchId ? await assertBranchInProject(projectId, git.importBranchId) : await getDefaultBranch(projectId);
  const language = git.importLanguageId ? await assertLanguageInProject(projectId, git.importLanguageId) : await getDefaultLanguage(projectId);
  const target: ImportTarget = { projectId, branchId: branchRow.id, languageId: language.id };
  const sourceScope = { projectId, page: { branchId: target.branchId, languageId: target.languageId } };
  // Refresh the identities after the downloads before planning writes.
  const known = await prisma.pageGitImportSource.findMany({ where: sourceScope, select: { path: true } });
  const knownPaths = new Set(known.map((source) => source.path));
  let listing: MarkdownListing;
  if (provider === 'git') {
    if (!git.cloneUrl) {
      throw badRequest('Connect a public Git clone URL first.');
    }
    listing = await listGenericGitFiles(git.cloneUrl, branch, basePath, knownPaths);
  } else {
    const repo = git.repo;
    if (!repo?.includes('/')) {
      throw badRequest('Connect a public GitHub or GitLab repository first.');
    }
    if (provider === 'github' && repo.split('/').length !== 2) {
      throw badRequest('GitHub repositories must use owner/repo.');
    }
    let incomplete = false;
    let tree: Array<{ path: string; type: string }>;
    if (provider === 'github') {
      tree = await listGitHubFiles(repo.split('/')[0] as string, repo.split('/')[1] as string, branch, () => {
        incomplete = true;
      });
    } else {
      ({ files: tree, incomplete } = await listGitLabFiles(repo, branch, basePath, safeGitLabInstance));
    }
    const markdown = new Set<string>();
    for (const entry of tree) {
      if (entry.type === 'blob' && entry.path.startsWith(prefix) && isMarkdown(entry.path)) markdown.add(entry.path);
    }
    const paths = prioritizeSources([...markdown].sort(), knownPaths).slice(0, MAX_MARKDOWN_PATHS);
    const files = paths.slice(0, MAX_IMPORT_FILES).map((file) => ({
      path: file,
      read: async () => {
        if (provider === 'github') {
          const [owner, name] = repo.split('/');
          try {
            return await getGitHubTextFile(owner as string, name as string, branch, file, MAX_GIT_SOURCE_READ_BYTES);
          } catch (error) {
            if (error instanceof AppError && error.code === 'import:limit') throw new GitSourceTooLarge();
            throw error;
          }
        }
        return readGitLabFile(gitLabRawFileUrl(repo, branch, file, safeGitLabInstance));
      },
    }));
    listing = { paths, files, incomplete: incomplete || markdown.size > MAX_MARKDOWN_PATHS };
  }
  const { files: mdFiles, paths, incomplete, unreadable = 0 } = listing;
  if (mdFiles.length === 0 && !incomplete && !unreadable) {
    throw badRequest('No Markdown (.md/.mdx) files found at that repo path.', { reason: 'no_pages' });
  }

  // Cache the GROUP page id per directory so each folder is created once.
  const groupCache = new Map<string, string | null>();
  const ensureGroups = async (relDir: string): Promise<string | null> => {
    if (!relDir) {
      return null;
    }
    const parts = relDir.split('/').filter(Boolean);
    let parentId: string | null = null;
    let cumulative = '';
    for (const part of parts) {
      cumulative = cumulative ? `${cumulative}/${part}` : part;
      const cached = groupCache.get(cumulative);
      if (cached !== undefined) {
        parentId = cached;
        continue;
      }
      const groupId = await ensureGroupPage(target, { parentId, title: humanize(part), slug: slugifyUnicode(part) || 'group' });
      groupCache.set(cumulative, groupId);
      parentId = groupId;
    }
    return parentId;
  };

  const overLimit = paths.length - mdFiles.length;
  const summary: GitImportSummary = {
    files: paths.length + unreadable,
    overLimit,
    listingIncomplete: incomplete,
    imported: 0,
    updated: 0,
    skipped: overLimit + unreadable,
    tooLarge: [],
  };

  // Download every file before writing anything, so a fetch failure part-way
  // through cannot leave a half-imported draft behind.
  const loaded: Array<{ source: string; rel: string; text: string }> = [];
  for (const file of mdFiles) {
    let text: string | null;
    try {
      text = await file.read();
    } catch (error) {
      if (!(error instanceof GitSourceTooLarge)) throw error;
      summary.skipped++;
      summary.tooLarge.push(importName(file.path));
      continue;
    }
    if (text === null) {
      summary.skipped++;
      continue;
    }
    loaded.push({ source: file.path, rel: file.path.slice(prefix.length), text });
  }

  const scope = { projectId, branchId: target.branchId, languageId: target.languageId };
  // Identity follows the page: rows are found through the page's CURRENT
  // branch and language, so a page moved by a branch merge or an import
  // promotion keeps its source. Rows whose stored scope went stale are moved
  // onto the page's scope before anything is written, which keeps the unique
  // (branch, language, path) key true to where the page lives.
  const [scopePages, linked] = await Promise.all([
    prisma.page.findMany({
      where: scope,
      select: { id: true, parentId: true, kind: true, slug: true, title: true },
      orderBy: [{ createdAt: 'asc' }, { position: 'asc' }, { slug: 'asc' }],
    }) as Promise<ScopePage[]>,
    prisma.pageGitImportSource.findMany({
      where: sourceScope,
      orderBy: { createdAt: 'asc' },
      select: { pageId: true, path: true, branchId: true, languageId: true },
    }),
  ]);
  const sources: typeof linked = [];
  for (const source of linked) {
    if (source.branchId === target.branchId && source.languageId === target.languageId) {
      sources.push(source);
      continue;
    }
    try {
      await prisma.pageGitImportSource.update({
        where: { pageId: source.pageId },
        data: { branchId: target.branchId, languageId: target.languageId },
      });
      sources.push(source);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // Another page here already holds this path: that one keeps it.
      await prisma.pageGitImportSource.delete({ where: { pageId: source.pageId } });
    }
  }
  const pageIdBySource = new Map(sources.map((source) => [source.path, source.pageId]));
  const owned = new Set(linked.map((source) => source.pageId));

  type Plan = {
    file: (typeof loaded)[number];
    name: string;
    body: string;
    noindex?: boolean;
    fields: { hidden?: true; title: string; content: string; description?: string; icon?: string };
    parentId: string | null;
    pageId: string | null;
    adopted: boolean;
  };
  const plans: Plan[] = loaded.map((file) => {
    const { meta, body, flags } = readGitFile(file.text);
    const { name } = importFileLocation(file.rel);
    return {
      file,
      name,
      body,
      noindex: flags.noindex,
      fields: {
        ...(flags.hidden && { hidden: true }),
        title: deriveTitle(meta, body, name),
        content: body,
        ...(meta.description ? { description: meta.description.slice(0, 500) } : {}),
        // Only an icon the reader draws. Without one the field is left out, so a
        // re-import keeps the page's stored icon instead of failing or clearing it.
        ...(meta.icon && isSupportedPageIcon(meta.icon) ? { icon: meta.icon.slice(0, 64) } : {}),
      },
      parentId: null,
      pageId: pageIdBySource.get(file.source) ?? null,
      adopted: false,
    };
  });

  // An unread file can compete for the same legacy page (including README
  // and index aliases). Resolve its folder like ensureGroupPage, without
  // creating any folders for omitted files.
  const siblings = new Map<string | null, ScopePage[]>();
  for (const page of scopePages) {
    const children = siblings.get(page.parentId) ?? [];
    children.push(page);
    siblings.set(page.parentId, children);
  }
  const existingParent = (dir: string): string | null | undefined => {
    if (!dir) return null;
    let parent: string | null = null;
    for (const part of dir.split('/')) {
      const children: ScopePage[] = siblings.get(parent) ?? [];
      const slug = slugifyUnicode(part) || 'group';
      const title = humanize(part);
      const group =
        children.find((row) => row.kind === 'GROUP' && row.slug === slug) ?? children.find((row) => row.kind === 'GROUP' && row.title === title);
      if (!group) return undefined;
      parent = group.id;
    }
    return parent;
  };
  const planByPath = new Map(plans.map((plan) => [plan.file.source, plan]));
  const contenders = new Map<string, Array<{ plan: Plan; exactOnly: boolean }>>();
  const unreadContenders = new Set<string>();
  for (const source of paths) {
    if (pageIdBySource.has(source)) continue;
    const plan = planByPath.get(source);
    const { dir, name } = importFileLocation(source.slice(prefix.length));
    const parent = plan ? await ensureGroups(dir) : existingParent(dir);
    if (parent === undefined) continue;
    if (plan) plan.parentId = parent;
    const legacy = legacyImportedPage(siblings.get(parent) ?? [], name, (page) => !owned.has(page.id));
    if (!legacy) continue;
    if (!plan) unreadContenders.add(legacy.page.id);
    else contenders.set(legacy.page.id, [...(contenders.get(legacy.page.id) ?? []), { plan, exactOnly: legacy.exactOnly }]);
  }
  const claimOnly = new Set<Plan>();
  if (contenders.size > 0) {
    const stored = await prisma.page.findMany({ where: { id: { in: [...contenders.keys()] } }, select: { id: true, content: true } });
    for (const page of stored) {
      const rivals = contenders.get(page.id) ?? [];
      // The old last-writer fallback is safe only when every contender
      // was read. Otherwise claim an exact match without rewriting the page.
      const protectedPage = incomplete || unreadContenders.has(page.id);
      const keeper =
        rivals.find(({ plan }) => plan.body === page.content) ?? (protectedPage ? undefined : rivals.filter(({ exactOnly }) => !exactOnly).at(-1));
      if (keeper && protectedPage) claimOnly.add(keeper.plan);
      if (keeper) Object.assign(keeper.plan, { pageId: page.id, adopted: true });
    }
  }

  const history = createImportHistory(userId);
  const recordImport = (plan: Plan, result: 'updated' | 'imported' | 'skipped') => {
    summary[result]++;
    if (plan.fields.hidden) {
      summary.hidden ??= [];
      summary.hidden.push(importName(plan.file.source));
    }
  };
  for (const plan of plans) {
    if (plan.pageId) {
      if (plan.adopted) {
        // Claim the page before writing to it: if a concurrent import claimed
        // this path or page first (P2002), or removed the page as its own
        // duplicate (P2003, the page is gone), leave the file to that import.
        try {
          await prisma.pageGitImportSource.create({ data: { ...scope, pageId: plan.pageId, path: plan.file.source } });
          if (claimOnly.has(plan)) {
            summary.updated++;
            continue;
          }
        } catch (error) {
          if (!(isUniqueViolation(error) || hasPrismaCode(error, 'P2003'))) throw error;
          summary.skipped++;
          continue;
        }
      }
      const pageId = plan.pageId;
      try {
        const outcome = await prisma.$transaction(async (tx) => {
          // Snapshot the draft we actually replace, including edits made during the download.
          const [stored] = await tx.$queryRaw<Page[]>`
            SELECT * FROM "page" WHERE id = ${pageId} AND "projectId" = ${projectId}
              AND "branchId" = ${target.branchId} AND "languageId" = ${target.languageId} FOR NO KEY UPDATE`;
          if (!stored) return 'missing' as const;
          const { config } = visibilityFields({ noindex: plan.noindex }, stored.config);
          // A rejected body can still restrict the page. Only snapshot what changes.
          const tooLarge = oversizedPageContent(plan.fields.content, stored.content) !== null;
          if (tooLarge && !plan.fields.hidden && !config) return 'too-large' as const;
          const data = { ...(tooLarge ? { hidden: plan.fields.hidden } : plan.fields), ...(config && { config }) };
          await saveOverwrittenPage(tx, history, stored, data);
          await tx.page.update({ where: { id: pageId }, data });
          return tooLarge ? ('too-large' as const) : ('updated' as const);
        });
        if (outcome === 'missing') summary.skipped++;
        else if (outcome === 'too-large') {
          summary.tooLarge.push(importName(plan.file.source));
          recordImport(plan, 'skipped');
        } else recordImport(plan, 'updated');
      } catch (error) {
        // The page was deleted after it was read: nothing left to update.
        if (!hasPrismaCode(error, 'P2025')) throw error;
        summary.skipped++;
      }
      continue;
    }
    // A new page has no stored body: over the cap it is skipped and reported.
    if (exceedsUtf8Bytes(plan.fields.content, MAX_PAGE_CONTENT_BYTES)) {
      summary.skipped++;
      summary.tooLarge.push(importName(plan.file.source));
      continue;
    }
    // A new file always gets a new page; createPage picks a slug no sibling
    // (page or folder group) uses yet, and the source row keeps it stable.
    const created = await createPage(
      projectId,
      {
        ...plan.fields,
        ...(plan.noindex && { config: { seo: { noindex: true } } }),
        slug: slugifyUnicode(plan.name) || 'page',
        parentId: plan.parentId,
        branchId: target.branchId,
        languageId: target.languageId,
      },
      undefined,
      { hidden: plan.fields.hidden },
    );
    try {
      await prisma.pageGitImportSource.create({ data: { ...scope, pageId: created.id, path: plan.file.source } });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // A concurrent import created this file's page first: drop the duplicate
      // instead of leaving a page no import will ever update — but only while
      // it is still exactly what this import wrote. A writer may already have
      // saved it or added a page, comment or grant under it (all of which a
      // delete would take with it); then it stays, simply unlinked. A deletion
      // is a structural write: project lock first, then the page row, as the
      // page-write protocol requires. If a lock stays busy for 10 s (a long Git
      // sync holds the project lock), the page is simply left unlinked rather
      // than failing the import.
      try {
        await prisma.$transaction(async (tx) => {
          await limitCleanupLockWait(tx);
          await tx.$queryRaw`SELECT 1 FROM "project" WHERE "id" = ${projectId} FOR NO KEY UPDATE`;
          await tx.$queryRaw`SELECT "id" FROM "page" WHERE "id" = ${created.id} FOR UPDATE`;
          const untouched = await tx.page.findFirst({
            where: {
              id: created.id,
              projectId,
              updatedAt: created.updatedAt,
              title: created.title,
              content: created.content,
              description: created.description,
              icon: created.icon,
              children: { none: {} },
              comments: { none: {} },
              audienceGrants: { none: {} },
              // Another import may have adopted this page meanwhile; its
              // identity row would go with the page.
              gitImportSource: { is: null },
            },
            select: { id: true },
          });
          if (untouched) await tx.page.deleteMany({ where: { id: created.id, projectId } });
        }, CLEANUP_TRANSACTION);
      } catch (error) {
        if (!isCleanupLockTimeout(error)) throw error;
      }
      summary.skipped++;
      continue;
    }
    recordImport(plan, 'imported');
  }

  // Manual and webhook imports both write this result. A repository change
  // during the download must not restore the old source's warning.
  await writeProjectSettings(projectId, ({ git: current, legacy }) => {
    if (!sameGitImportSource(current, git)) return { git: current, legacy };
    return {
      git: {
        ...current,
        connected: true,
        lastImportedAt: new Date().toISOString(),
        lastImportWarning: overLimit || incomplete ? { overLimit, listingIncomplete: incomplete } : undefined,
      },
      legacy,
    };
  });

  return summary;
};
