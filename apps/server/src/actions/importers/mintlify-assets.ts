import { posix } from 'node:path';
import { replaceMarkdownImageTargets, replaceTagAttributes } from '@nibleaf/shared/markup-scan';
import { protectImportCode } from './import-markdown-code';

// Read with linear scans (@nibleaf/shared/markup-scan), which give exactly what
// these regexes give, in time linear in the file's length.
const HTML_IMAGE_OPEN = /<(?:img|Image)\b/gi;
const HTML_IMAGE = /(<(?:img|Image)\b[^>]*\bsrc\s*=\s*["'])([^"']+)(["'])/giy;

const cleanReference = (value: string): string => {
  const withoutSuffix = value.split(/[?#]/, 1)[0] ?? value;
  try {
    return decodeURIComponent(withoutSuffix);
  } catch {
    return withoutSuffix;
  }
};

const repoPathForReference = (reference: string, sourceFile: string, projectRoot = ''): string | null => {
  if (/^(?:https?:|data:|blob:|#)/i.test(reference)) return null;
  const clean = cleanReference(reference).replace(/\\/g, '/');
  // In Mintlify, a leading slash is relative to the docs project root (the
  // directory containing docs.json/mint.json), not necessarily the Git repo.
  const path = posix.normalize(clean.startsWith('/') ? posix.join(projectRoot, clean.slice(1)) : posix.join(posix.dirname(sourceFile), clean));
  return !path || path === '.' || path.startsWith('../') ? null : path;
};

export interface MintlifyAssetRewriteResult {
  content: string;
  /** Repo files that were converted to absolute source URLs. */
  resolved: string[];
  /** Relative references that did not exist in the repository tree. */
  missing: string[];
}

/** Resolve Markdown and MDX/HTML image paths relative to their source file.
 * The returned absolute URLs are subsequently copied by RemoteAssetMigrator. */
export const rewriteMintlifyAssetReferences = (
  content: string,
  sourceFile: string,
  blobs: ReadonlySet<string>,
  rawUrl: (path: string) => string,
  projectRoot = '',
): MintlifyAssetRewriteResult => {
  const resolved = new Set<string>();
  const missing = new Set<string>();
  const resolve = (reference: string): string => {
    if (/^https?:\/\//i.test(reference)) return reference;
    const path = repoPathForReference(reference, sourceFile, projectRoot);
    if (!path) return reference;
    if (!blobs.has(path)) {
      missing.add(reference);
      return reference;
    }
    resolved.add(path);
    return rawUrl(path);
  };
  const protectedCode = protectImportCode(content);
  // `(!\[[^\]]*\]\()([^\s)]+)((?:\s+["'][^)]*["'])?\))`: Markdown image targets.
  const markdown = replaceMarkdownImageTargets(protectedCode.content, (before, reference, after) => `${before}${resolve(reference)}${after}`);
  const rewritten = replaceTagAttributes(
    markdown,
    HTML_IMAGE_OPEN,
    HTML_IMAGE,
    (_match, before = '', reference = '', after = '') => `${before}${resolve(reference)}${after}`,
  );
  return { content: protectedCode.restore(rewritten), resolved: [...resolved], missing: [...missing] };
};

/** Resolve a config-level asset path relative to the Mintlify config directory. */
export const resolveMintlifyConfigAsset = (
  reference: string,
  configPath: string,
  blobs: ReadonlySet<string>,
  rawUrl: (path: string) => string,
): string | undefined => {
  if (/^https?:\/\//i.test(reference)) return reference;
  const projectRoot = posix.dirname(configPath) === '.' ? '' : posix.dirname(configPath);
  const path = repoPathForReference(reference, configPath, projectRoot);
  return path && blobs.has(path) ? rawUrl(path) : undefined;
};

// Absolute GitHub URLs bypass relative path resolution. Check the requested
// ref and the revision pinned at download before even looking up a stored copy.
export const isIgnoredMintlifyImage = (
  source: string,
  repo: {
    owner: string;
    name: string;
    ref: string;
    branch: string;
    ignored: ReadonlySet<string>;
  },
) => {
  if (!repo.ignored.size || !URL.canParse(source)) return false;
  const url = new URL(source);
  const parts = cleanReference(url.pathname).slice(1).split('/');
  if (url.hostname === 'api.github.com' && parts.shift() !== 'repos') return false;
  if (parts.shift()?.toLowerCase() !== repo.owner.toLowerCase() || parts.shift()?.toLowerCase() !== repo.name.toLowerCase()) return false;
  if (url.hostname === 'api.github.com') {
    return parts.shift() === 'contents' && [repo.ref, repo.branch].includes(url.searchParams.get('ref') ?? '') && repo.ignored.has(parts.join('/'));
  }
  if (url.hostname === 'github.com') {
    const kind = parts.shift();
    if (kind !== 'raw' && kind !== 'blob') return false;
  } else if (url.hostname !== 'raw.githubusercontent.com' && url.hostname !== 'raw.github.com') return false;
  const path = parts.join('/');
  return [repo.ref, repo.branch, `refs/heads/${repo.ref}`, `refs/tags/${repo.ref}`].some(
    (ref) => path.startsWith(`${ref}/`) && repo.ignored.has(path.slice(ref.length + 1)),
  );
};
