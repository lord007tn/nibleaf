import { RequestError } from 'octokit';
import { expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ getCommit: vi.fn(), getTree: vi.fn() }));
vi.mock('octokit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('octokit')>();
  return {
    ...actual,
    Octokit: class {
      rest = { repos: { getCommit: api.getCommit }, git: { getTree: api.getTree } };
    },
  };
});

import { getGitHubSnapshot, listGitHubFiles } from './github';

it('lets the one-way import keep the available tree only with a truncation warning', async () => {
  const warn = vi.fn();
  api.getTree.mockResolvedValue({ data: { truncated: true, tree: [{ path: 'README.md', type: 'blob' }] } });
  await expect(listGitHubFiles('public', 'docs', 'main', warn)).resolves.toEqual([{ path: 'README.md', type: 'blob' }]);
  expect(warn).toHaveBeenCalledOnce();
});

it('pins the tree walk to the resolved commit instead of the mutable branch or tree ID', async () => {
  api.getCommit.mockResolvedValue({ data: { sha: 'immutable-commit' } });
  api.getTree.mockResolvedValue({ data: { sha: 'tree-object', tree: [{ path: 'README.md', type: 'blob' }] } });
  expect(await getGitHubSnapshot('public', 'docs', 'main')).toEqual({ revision: 'immutable-commit', files: [{ path: 'README.md', type: 'blob' }] });
  expect(api.getTree).toHaveBeenCalledWith({ owner: 'public', repo: 'docs', tree_sha: 'immutable-commit', recursive: 'true' });
});

it.each([404, 422])('says the repository or branch was not found when GitHub answers the commit with %s', async (status) => {
  const request = { method: 'GET' as const, url: 'https://api.github.com/', headers: {} };
  api.getCommit.mockRejectedValue(new RequestError('No commit found for SHA: missing', status, { request }));
  await expect(getGitHubSnapshot('public', 'docs', 'missing')).rejects.toMatchObject({
    status: 400,
    message: 'Repository or branch not found. Imports support public GitHub repositories only.',
    details: { reason: 'repository_not_found' },
  });
});

it('does not call another 422 a missing branch, or repeat what GitHub said', async () => {
  const request = { method: 'GET' as const, url: 'https://api.github.com/', headers: {} };
  const response = { status: 422, url: request.url, headers: {}, data: {} };
  api.getCommit.mockRejectedValue(new RequestError('Validation Failed: synthetic', 422, { request, response }));
  const error = await getGitHubSnapshot('public', 'docs', 'main').catch((caught: unknown) => caught);
  expect(error).toMatchObject({ status: 400, message: 'GitHub API error (422). Try again shortly.' });
  expect(error).not.toHaveProperty('details.reason');
});

it('keeps the reason of a failed tree listing', async () => {
  const request = { method: 'GET' as const, url: 'https://api.github.com/', headers: {} };
  api.getCommit.mockResolvedValue({ data: { sha: 'immutable-commit' } });
  const response = { status: 429, url: request.url, headers: { 'retry-after': '90' }, data: {} };
  api.getTree.mockRejectedValue(new RequestError('slow down', 429, { request, response }));
  await expect(getGitHubSnapshot('public', 'docs', 'main')).rejects.toMatchObject({
    details: { reason: 'github_rate_limited', retryMinutes: 2 },
  });
});

it('refuses a truncated tree instead of importing an incomplete site', async () => {
  api.getCommit.mockResolvedValue({ data: { sha: 'immutable-commit' } });
  api.getTree.mockResolvedValue({ data: { truncated: true, tree: [{ path: 'README.md', type: 'blob' }] } });
  await expect(getGitHubSnapshot('public', 'docs', 'main')).rejects.toMatchObject({ code: 'import:limit' });
});
