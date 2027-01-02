import { MAX_PAGE_CONTENT_BYTES } from '@nibleaf/shared/page-limits';
import { Octokit, RequestError } from 'octokit';
import { AppError, badRequest, ImportError } from '@/errors';

const github = new Octokit({
  userAgent: 'nibleaf-importer',
  throttle: { enabled: false },
  retry: { enabled: false },
  request: {
    fetch: (url: Parameters<typeof fetch>[0], options?: Parameters<typeof fetch>[1]) =>
      fetch(url, { ...options, signal: AbortSignal.timeout(30_000) }),
  },
});

const MAX_RETRY_WAIT_MS = 86_400_000;

const githubRetryMinutes = ({ status, response }: RequestError) => {
  if (status !== 403 && status !== 429) return;
  const headers = response?.headers;
  const retryAfter = Number(headers?.['retry-after']) * 1000;
  const reset = Number(headers?.['x-ratelimit-reset']) * 1000 - Date.now();
  const wait = retryAfter > 0 ? retryAfter : headers?.['x-ratelimit-remaining'] === '0' ? reset : 0;
  return wait > 0 && wait <= MAX_RETRY_WAIT_MS ? Math.ceil(wait / 60_000) : undefined;
};

const NOT_FOUND = 'Repository or branch not found. Imports support public GitHub repositories only.';

const UNREACHABLE = 'Could not reach GitHub. Try again shortly.';

const githubFailureMessage = (error: RequestError) => {
  if (error.status === 404) return NOT_FOUND;
  if (!error.response) return UNREACHABLE;
  const minutes = githubRetryMinutes(error);
  if (minutes === undefined) return `GitHub API error (${error.status}). Try again shortly.`;
  return `GitHub rate limit reached. Try again in about ${minutes} minute${minutes === 1 ? '' : 's'}.`;
};

/** The case the dashboard names in the reader's language; a refusal it can't explain has none. */
const githubFailureReason = (error: RequestError) => {
  if (error.status === 404) return { reason: 'repository_not_found' };
  const retryMinutes = githubRetryMinutes(error);
  if (retryMinutes !== undefined) return { reason: 'github_rate_limited', retryMinutes };
  // Octokit reports a request that got no answer as a 500 without a response.
  return error.response ? {} : { reason: 'github_unavailable' };
};

const githubFailure = (error: unknown) => {
  // Already explained, by a call this one made.
  if (error instanceof AppError) return error;
  if (error instanceof RequestError) {
    return badRequest(githubFailureMessage(error), { provider: 'github', providerStatus: error.status, ...githubFailureReason(error) });
  }
  return badRequest(UNREACHABLE, { provider: 'github', reason: 'github_unavailable' });
};

/** Recursive tree listing of a public GitHub repository at a branch. */
export const listGitHubFiles = async (owner: string, repo: string, branch: string, onTruncated?: () => void) => {
  try {
    const response = await github.rest.git.getTree({ owner, repo, tree_sha: branch, recursive: 'true' });
    if (response.data.truncated) {
      // Only the one-way importer can handle a partial tree. Snapshots still require every path.
      if (onTruncated) onTruncated();
      else
        throw new ImportError({
          code: 'import:limit',
          message: 'The repository file listing is incomplete. Move the documentation to a smaller repository and try again.',
        });
    }
    return response.data.tree.flatMap((entry) =>
      entry.path && (entry.type === 'blob' || entry.type === 'tree') ? [{ path: entry.path, type: entry.type }] : [],
    );
  } catch (error) {
    throw githubFailure(error);
  }
};

/** Resolve a mutable ref once; raw content must use a commit, not a tree object ID. */
export const getGitHubSnapshot = async (owner: string, repo: string, ref: string) => {
  try {
    const commit = await github.rest.repos.getCommit({ owner, repo, ref });
    const revision = commit.data.sha;
    return { revision, files: await listGitHubFiles(owner, repo, revision) };
  } catch (error) {
    // The commits endpoint answers 422, not 404, for a branch that does not exist. It uses 422 for other refusals too.
    if (error instanceof RequestError && error.status === 422 && error.message.startsWith('No commit found for SHA')) {
      throw badRequest(NOT_FOUND, { provider: 'github', providerStatus: error.status, reason: 'repository_not_found' });
    }
    throw githubFailure(error);
  }
};

/** Default branch of a public GitHub repository (used when the caller omits one). */
export const getGitHubDefaultBranch = async (owner: string, repo: string) => {
  try {
    const response = await github.rest.repos.get({ owner, repo });
    return response.data.default_branch || 'main';
  } catch (error) {
    throw githubFailure(error);
  }
};

/** Read one text file from a public repository through GitHub's raw-content
 * origin. The Contents API allows only 60 unauthenticated requests per hour;
 * a bilingual documentation import can legitimately exceed that by itself.
 * The repository tree is still obtained through GitHub's API first, so callers
 * only request paths that GitHub reported for the selected public revision. */
export const getGitHubTextFile = async (
  owner: string,
  repo: string,
  branch: string,
  filePath: string,
  maxBytes = MAX_PAGE_CONTENT_BYTES,
  signal?: AbortSignal,
) => {
  let response: Response;
  try {
    response = await fetch(githubRawUrl(owner, repo, branch, filePath), {
      headers: { Accept: 'text/plain', 'User-Agent': 'nibleaf-importer' },
      redirect: 'error',
      signal: signal ?? AbortSignal.timeout(20_000),
    });
  } catch (error) {
    throw githubFailure(error);
  }
  if (response.status === 404) return null;
  if (!response.ok) {
    throw badRequest(`GitHub raw content error (${response.status}). Try again shortly.`, {
      provider: 'github',
      providerStatus: response.status,
    });
  }
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes)
        throw new ImportError({ code: 'import:limit', message: `Repository text file exceeds ${maxBytes / (1024 * 1024)} MiB; import stopped.` });
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
  } catch (error) {
    if (error instanceof ImportError) throw error;
    throw githubFailure(error);
  } finally {
    await reader.cancel().catch(() => undefined);
  }
};

/** raw.githubusercontent.com URL for a browser-reachable repository asset. */
export const githubRawUrl = (owner: string, repo: string, branch: string, filePath: string) =>
  `https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(branch)}/${filePath.split('/').map(encodeURIComponent).join('/')}`;
