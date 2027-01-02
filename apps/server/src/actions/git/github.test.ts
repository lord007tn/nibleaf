import { describe, expect, it, vi } from 'vitest';
import { gitFailure, publicGitFailure } from './failure';
import { GitHubProvider } from './github';

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

describe('GitHub provider adapter', () => {
  it.each(['100755', '120000', '160000'])('preserves tree entry mode %s on a content update', async (mode) => {
    const request = vi.fn(async () =>
      json({ truncated: false, tree: [{ type: mode === '160000' ? 'commit' : 'blob', path: 'docs/page.md', mode, size: 3, sha: 'abc' }] }),
    );
    const provider = new GitHubProvider('token', request);
    await provider.listMarkdownFiles('acme/docs', 'base', 'unrelated');
    const input = {
      repository: 'acme/docs',
      baseSha: 'base',
      branch: 'docs',
      message: 'Update',
      author: { name: 'Author', email: 'author@example.com' },
    };
    for (const content of [null, 'Changed']) {
      await expect(provider.createCommit({ ...input, files: [{ path: 'docs/page.md', content }] })).rejects.toThrow(/remote branch changed/);
    }
    expect(request).toHaveBeenCalledOnce();
  });

  it('verifies the provider identity without a repository request', async () => {
    const request = vi.fn(async () => json({ login: 'octocat', name: 'The Octocat' }));
    const provider = new GitHubProvider('never-log-this-token', request);
    await expect(provider.verifyIdentity()).resolves.toEqual({ login: 'octocat', name: 'The Octocat' });
    expect(request).toHaveBeenCalledWith(
      'https://api.github.com/user',
      expect.objectContaining({ headers: expect.objectContaining({ authorization: 'token never-log-this-token' }) }),
    );
  });

  it('compares two pinned commits once and only trusts removal or unchanged rename blobs', async () => {
    const sha = 'a'.repeat(40);
    const rename = { status: 'renamed', filename: 'after', previous_filename: 'before', changes: 0, additions: 0, deletions: 0, sha };
    const request = vi.fn(async () =>
      json({
        files: [
          { status: 'removed', filename: 'removed', sha },
          { status: 'added', filename: 'added', sha },
          rename,
          { ...rename, filename: 'new', previous_filename: 'old', additions: 1 },
          { ...rename, filename: 'newer', previous_filename: 'older', deletions: undefined },
          { status: 'removed', filename: 'bad', sha: 'invalid' },
        ],
      }),
    );
    const provider = new GitHubProvider('token', request);
    expect(await provider.listRemovedFiles('acme/docs', 'base', 'head')).toEqual(
      new Map([
        ['removed', { oldSha: sha }],
        ['before', { oldSha: sha, renamedTo: { path: 'after', sha } }],
        ['old', { oldSha: null, renamedTo: { path: 'new', sha } }],
        ['older', { oldSha: null, renamedTo: { path: 'newer', sha } }],
        ['bad', { oldSha: null }],
      ]),
    );
    expect(request).toHaveBeenCalledExactlyOnceWith(
      'https://api.github.com/repos/acme/docs/compare/base...head?page=1&per_page=1',
      expect.anything(),
    );
  });

  it.each([
    {},
    { files: {} },
    { files: [null] },
    { files: [{ status: 'unknown', filename: 'x' }] },
    { files: [{ status: 'renamed', filename: 'new' }] },
    { files: Array.from({ length: 300 }, (_, i) => ({ status: 'added', filename: String(i) })) },
  ])('rejects incomplete GitHub comparison lists (case %#)', async (body) => {
    const provider = new GitHubProvider('token', async () => json(body));
    expect(await provider.listRemovedFiles('acme/docs', 'base', 'head')).toBeNull();
  });

  it('enforces repository write permission before connecting', async () => {
    const request = vi.fn(async () => json({ permissions: { push: false } }));
    const provider = new GitHubProvider('never-log-this-token', request);
    await expect(provider.verifyWriteAccess('acme/docs')).rejects.toThrow(/contents write access/);
  });

  it('uses compare-and-swap semantics and refuses a divergent ref', async () => {
    const request = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => json({ object: { sha: 'new-upstream-sha' } }));
    const provider = new GitHubProvider('token', request);
    await expect(provider.updateBranch('acme/docs', 'nibleaf/docs', 'new-commit', 'expected-old')).rejects.toThrow(/changed during the push/);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[1]?.headers).toMatchObject({ authorization: 'token token' });
  });

  it('updates an existing draft pull request instead of creating a duplicate', async () => {
    const pull = {
      number: 12,
      html_url: 'https://github.com/acme/docs/pull/12',
      title: 'Old',
      state: 'open',
      draft: true,
      base: { ref: 'main', repo: { private: false } },
      head: { ref: 'nibleaf/docs', sha: 'abc', repo: { full_name: 'acme/docs' } },
    };
    const request = vi.fn(async (_url: string | URL | Request, init?: RequestInit) =>
      json(init?.method === 'PATCH' ? { ...pull, title: 'New' } : [pull]),
    );
    const provider = new GitHubProvider('token', request);
    const result = await provider.upsertDraftPullRequest({
      repository: 'acme/docs',
      baseBranch: 'main',
      headBranch: 'nibleaf/docs',
      title: 'New',
      body: 'Summary',
    });
    expect(result).toMatchObject({ number: 12, title: 'New', draft: true, publicRepository: true, headRepository: 'acme/docs' });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1]?.[1]?.method).toBe('PATCH');
  });

  it('bounds concurrent blob downloads for large documentation trees', async () => {
    const entries = Array.from({ length: 24 }, (_, index) => ({
      path: `docs/page-${index}.mdx`,
      type: 'blob',
      sha: `blob-${index}`,
      size: 100,
    }));
    let activeBlobs = 0;
    let maxActiveBlobs = 0;
    let releaseBlobRequests: () => void = () => undefined;
    const concurrentBlobRequests = new Promise<void>((resolve) => {
      releaseBlobRequests = resolve;
    });
    const request = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/git/trees/')) return json({ truncated: false, tree: entries });
      activeBlobs += 1;
      maxActiveBlobs = Math.max(maxActiveBlobs, activeBlobs);
      if (activeBlobs === 2) releaseBlobRequests();
      await concurrentBlobRequests;
      activeBlobs -= 1;
      const sha = url.split('/').pop() ?? '';
      return json({ encoding: 'base64', content: Buffer.from(sha).toString('base64') });
    });
    const provider = new GitHubProvider('token', request);

    const files = await provider.listMarkdownFiles('acme/docs', 'head-sha', 'docs');

    expect(files).toHaveLength(entries.length);
    expect(files.map((file) => file.path)).toEqual(entries.map((entry) => entry.path));
    expect(maxActiveBlobs).toBeGreaterThan(1);
    expect(maxActiveBlobs).toBeLessThanOrEqual(8);
  });

  it('lists the bounded text theme surface without decoding customer binary assets', async () => {
    const entries = [
      { path: 'nibleaf.theme.json', type: 'blob', sha: 'manifest', size: 100 },
      { path: '.nibleaf/snapshot.json', type: 'blob', sha: 'snapshot', size: 100 },
      { path: 'src/theme/HarborTheme.tsx', type: 'blob', sha: 'theme', size: 100 },
      { path: 'content/welcome.mdx', type: 'blob', sha: 'content', size: 100 },
      { path: 'public/logo.png', type: 'blob', sha: 'binary-logo', size: 100 },
      { path: 'unmanaged.txt', type: 'blob', sha: 'unmanaged', size: 100 },
    ];
    const request = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/git/trees/')) return json({ truncated: false, tree: entries });
      const sha = url.split('/').pop() ?? '';
      return json({ encoding: 'base64', content: Buffer.from(sha).toString('base64') });
    });
    const provider = new GitHubProvider('token', request as typeof fetch);

    const files = await provider.listThemeRepositoryFiles('acme/docs', 'head-sha', 'content');

    expect(files.map((file) => file.path)).toEqual([
      'nibleaf.theme.json',
      '.nibleaf/snapshot.json',
      'src/theme/HarborTheme.tsx',
      'content/welcome.mdx',
    ]);
  });

  it('rejects an oversized managed theme file instead of treating it as deleted', async () => {
    const request = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/git/trees/')) {
        return json({
          truncated: false,
          tree: [{ path: '.nibleaf/snapshot.json', type: 'blob', sha: 'oversized-snapshot', size: 2_000_001 }],
        });
      }
      throw new Error('The oversized blob must not be fetched.');
    });
    const provider = new GitHubProvider('token', request as typeof fetch);

    await expect(provider.listThemeRepositoryFiles('acme/docs', 'head-sha', 'content')).rejects.toThrow(/\.nibleaf\/snapshot\.json.*2 MB or smaller/);
    expect(request).toHaveBeenCalledOnce();
  });

  it.each([
    [true, 0, 'git:tree'],
    [false, 2501, 'git:files'],
    [false, 34, 'git:total'],
  ] as const)('explains listing limit %s %i', async (truncated, count, code) => {
    const tree = Array.from({ length: count }, (_, index) => ({
      type: 'blob',
      path: `docs/${index}.md`,
      sha: 'fixture',
      size: count === 34 ? 2_000_000 : 1,
    }));
    const provider = new GitHubProvider('token', async () => json({ truncated, tree }));
    const result = await provider.listThemeRepositoryFiles('acme/docs', 'main', 'docs').catch(gitFailure);
    expect(result).toMatchObject({ stored: code });
    expect(publicGitFailure(code, 'FAILED')).toContain('Narrow the content path.');
  });

  it('lists a Markdown file over the size limit as too large, and reads the others', async () => {
    const request = vi.fn(async (input: string | URL | Request) =>
      String(input).includes('/git/trees/')
        ? json({
            truncated: false,
            tree: [
              { path: 'docs/large.md', type: 'blob', sha: 'large', size: 2_000_001 },
              { path: 'docs/intro.md', type: 'blob', sha: 'intro', size: 5 },
              { path: 'docs/logo.png', type: 'blob', sha: 'logo', size: 9 },
            ],
          })
        : json({ encoding: 'base64', content: Buffer.from('Hello').toString('base64') }),
    );
    const provider = new GitHubProvider('token', request as typeof fetch);

    expect(await provider.listThemeRepositoryFiles('acme/docs', 'head-sha', 'docs')).toEqual([
      { path: 'docs/intro.md', sha: 'intro', content: 'Hello' },
      { path: 'docs/large.md', sha: 'large', content: '', tooLarge: true },
    ]);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('lists the versions of all files with one request, or none when GitHub cuts the list short', async () => {
    const tree = [
      { path: 'docs', type: 'tree', sha: 'folder' },
      { path: 'docs/intro.md', type: 'blob', sha: 'intro', size: 5 },
    ];
    const request = vi.fn(async () => json({ truncated: false, tree }));
    const provider = new GitHubProvider('token', request as typeof fetch);
    expect(await provider.listFileVersions('acme/docs', 'main-sha')).toEqual(new Map([['docs/intro.md', 'intro']]));
    expect(request).toHaveBeenCalledOnce();

    request.mockImplementation(async () => json({ truncated: true, tree }));
    expect(await provider.listFileVersions('acme/docs', 'main-sha')).toBeNull();
  });

  it('rejects an unsafe cumulative managed payload before fetching blobs', async () => {
    const request = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/git/trees/')) {
        return json({
          truncated: false,
          tree: Array.from({ length: 34 }, (_, index) => ({
            path: `content/page-${index}.mdx`,
            type: 'blob',
            sha: `blob-${index}`,
            size: 2_000_000,
          })),
        });
      }
      throw new Error('Cumulative bounds must be checked before fetching blobs.');
    });
    const provider = new GitHubProvider('token', request as typeof fetch);

    await expect(provider.listThemeRepositoryFiles('acme/docs', 'head-sha', 'content')).rejects.toThrow(/64 MiB/);
    expect(request).toHaveBeenCalledOnce();
  });

  it('rejects managed blobs with unknown sizes before fetching content', async () => {
    const request = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/git/trees/')) {
        return json({ truncated: false, tree: [{ path: 'content/welcome.mdx', type: 'blob', sha: 'unknown-size' }] });
      }
      throw new Error('Unknown-size blobs must not be fetched.');
    });
    const provider = new GitHubProvider('token', request as typeof fetch);

    await expect(provider.listThemeRepositoryFiles('acme/docs', 'head-sha', 'content')).rejects.toThrow(/cannot safely size/);
    expect(request).toHaveBeenCalledOnce();
  });

  it('keeps the unknown-size guidance when a filename looks like a database error', async () => {
    const tree = [{ path: 'docs/deadlock detected.md', type: 'blob', sha: 'unknown-size' }];
    const provider = new GitHubProvider('token', async () => json({ truncated: false, tree }));
    const result = await provider.listThemeRepositoryFiles('acme/docs', 'main', 'docs').catch(gitFailure);
    expect(result).toMatchObject({
      code: 'git:size-unknown',
      message: 'Git sync cannot safely size docs/deadlock detected.md. Refresh the repository tree and try again.',
    });
  });

  it('does not leak credentials through provider errors', async () => {
    const request = vi.fn(async () => json({ message: 'Forbidden' }, 403));
    const provider = new GitHubProvider('super-secret-token', request);
    await expect(provider.verifyWriteAccess('acme/docs')).rejects.not.toThrow(/super-secret-token/);
  });

  it('does not leak credentials through authorization errors', async () => {
    const request = vi.fn(async () => json({ message: 'Bad credentials' }, 401));
    const provider = new GitHubProvider('super-secret-token', request);
    await expect(provider.verifyIdentity()).rejects.not.toThrow(/super-secret-token/);
  });
});
