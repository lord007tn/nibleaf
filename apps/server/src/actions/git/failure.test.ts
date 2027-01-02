import { validateThemeRepositoryManifest } from '@nibleaf/shared/theme-repository';
import { describe, expect, it } from 'vitest';
import { AppError } from '@/errors';
import { GitSyncError, gitFailure, publicGitFailure, type Rename, renameConflict, themeFailure } from './failure';

describe('Git failure codes', () => {
  it.each([
    [401, 'git:access'],
    [403, 'git:access'],
    [404, 'git:branch'],
    [409, 'git:conflict'],
    [429, 'git:rate-limited'],
    [503, 'git:connection'],
    [504, 'git:timeout'],
  ] as const)('classifies GitHub %i', (status, code) => {
    const failure = gitFailure(new AppError({ code: 'provider:unavailable', message: 'fixture', details: { provider: 'github', status } }));
    expect(failure).toMatchObject({ code, message: `GitHub ${status}.` });
    expect(publicGitFailure(code, 'FAILED')).toBe(code);
  });

  it.each([
    ['non-fast-forward', 'git:retry'],
    ['The remote branch changed during the push. Retry after reconciliation.', 'git:retry'],
    ['Bad credentials', 'git:access'],
    ['connect ECONNREFUSED', 'git:connection'],
    ['Service not configured', 'git:unavailable'],
    ['timed out', 'git:timeout'],
    ['unrecognized', 'git:failed'],
  ])('classifies %s', (message, code) => {
    expect(gitFailure(new Error(message)).code).toBe(code);
  });

  it.each([
    [403, 'API rate limit exceeded', 'git:rate-limited'],
    [403, 'You have exceeded a secondary rate limit', 'git:rate-limited'],
    [422, 'Protected branch update failed', 'git:access'],
    [422, 'Repository rule violations found', 'git:access'],
    [422, 'Update is not a fast forward', 'git:retry'],
    [422, 'Draft pull requests are not supported in this repository', 'git:drafts'],
    [409, 'Git Repository is empty', 'git:empty'],
    [422, 'validation failed', 'git:failed'],
  ] as const)('classifies GitHub %i %s', (status, message, code) => {
    const failure = gitFailure(new AppError({ code: 'provider:unavailable', message, details: { provider: 'github', status } }));
    expect(failure.code).toBe(code);
    expect(failure.message).toBe(`GitHub ${status}.`);
  });

  it('recognizes a primary limit from the response headers', () => {
    const cause = { response: { headers: { 'x-ratelimit-remaining': '0' } } };
    expect(gitFailure(new AppError({ code: 'provider:unavailable', details: { status: 403 }, cause })).code).toBe('git:rate-limited');
  });

  it('keeps both names for a rename decision', () => {
    const value = renameConflict([
      ['occupied', 'docs/C#.md', 'docs/C#.mdx'],
      ['moved', 'docs/@acme/core.md', 'docs/100%/ج‌و‍د.mdx'],
    ]);
    expect(publicGitFailure(value, 'CONFLICT')).toMatch(/docs\/C#.md becomes docs\/C#.mdx.*docs\/@acme\/core.md belongs in docs\/100%\/ج‌و‍د.mdx/);
    expect(publicGitFailure(value, 'FAILED')).toBe('git:failed');
  });

  it('keeps legacy guidance readable and hides a completed check with no renames', () => {
    expect(publicGitFailure('git:conflict:[["occupied","guide.md","guide.mdx"]]', 'CONFLICT')).toContain('guide.md becomes guide.mdx');
    expect(publicGitFailure(renameConflict([]), 'CONFLICT')).toBeNull();
  });

  it('keeps the first 20 rename reasons and flags only a partial list', () => {
    const reasons = Array.from({ length: 21 }, (_, i): Rename => ['occupied', `docs/${i}.md`, `docs/${i}.mdx`]);
    const complete = publicGitFailure(renameConflict(reasons.slice(0, 20)), 'CONFLICT');
    expect(complete).toContain('docs/19.md becomes docs/19.mdx');
    expect(complete).not.toContain('Reconcile conflicts');
    expect(publicGitFailure(renameConflict(reasons), 'CONFLICT')).toBe(`${complete} See “Reconcile conflicts” for the other files in conflict.`);
  });

  it('omits an unsafe rename without losing the reasons on either side', () => {
    const stored = renameConflict([
      ['occupied', 'a.md', 'a.mdx'],
      ['occupied', 'b.md', 'b.mdx?token=fixture'],
      ['occupied', 'c.md', 'c.mdx'],
    ]);
    expect(stored).not.toContain('fixture');
    expect(publicGitFailure(stored, 'CONFLICT')).toMatch(
      /a\.md becomes a\.mdx.*c\.md becomes c\.mdx.*See “Reconcile conflicts” for the other files in conflict\.$/,
    );
  });

  it.each([
    'docs/https://host/file',
    '//host/file',
    '/etc/file',
    'user:pass@host/file',
    'docs/../file',
    'docs/\u202e.md',
    'docs/\u0000file',
    'x'.repeat(201),
    'docs/file?token=fixture',
  ])('falls back for %j', (name) => {
    expect(renameConflict([['occupied', 'intro.md', name]])).toBe('git:conflict');
    expect(new GitSyncError('git:folder', [name, 'main', 'en']).stored).toBe('git:folder');
    expect(publicGitFailure(`git:conflict:${JSON.stringify([['occupied', name, 'intro.md']])}`, 'CONFLICT')).toBe('git:conflict');
    expect(publicGitFailure(`git:folder:${JSON.stringify([name, 'main', 'en'])}`, 'FAILED')).toBe('git:folder');
  });

  it('rebuilds manifest messages for the configured template', () => {
    const manifest = { kind: 'nibleaf-theme-repository', schemaVersion: 2, project: { id: 'other' }, template: { id: 'signal', version: 2 } };
    const issues = validateThemeRepositoryManifest(JSON.stringify(manifest), 'project', 'harbor');
    const error = themeFailure(issues);
    expect(error.stored).toBe('git:theme:["project","contract","signal-harbor"]');
    expect(publicGitFailure(error.stored, 'FAILED')).toBe(`Theme repository validation failed: ${issues.map((issue) => issue.message).join(' ')}`);
  });

  it('requires complete, bounded tuples', () => {
    const overflow = new Array(21).fill(['large', 'a', 'b']);
    for (const text of [
      'unfinished',
      '[["large","a","b","c"]]',
      '["more"]',
      '["more",["large","a","b"]]',
      '[["large","a","b"],"unknown"]',
      JSON.stringify(overflow),
      JSON.stringify([...overflow, 'more']),
    ]) {
      expect(publicGitFailure(`git:conflict:${text}`, 'CONFLICT')).toBe('git:conflict');
    }
    expect(publicGitFailure('git:folder:["a","main","en","extra"]', 'FAILED')).toBe('git:folder');
    expect(publicGitFailure(`git:page-limit:${JSON.stringify(new Array(21).fill('docs/a'))}`, 'FAILED')).toBe('git:page-limit');
    expect(publicGitFailure('git:theme:["unknown"]', 'FAILED')).toBe('git:theme');
  });

  it.each([
    ['git:folder:["docs/C#.md","main","en"]', /docs\/C#.md is outside the main\/en.*Move or remove/],
    ['git:page-limit:["docs/@scope/page.md"]', /2 MiB page limit: docs\/@scope\/page.md.*Split/],
    ['git:large:["docs/page.md"]', /docs\/page.md.*2 MB.*Split/],
    ['git:tree', /tree.*Narrow the content path/],
    ['git:total', /64 MiB.*Narrow the content path/],
    ['git:files', /2,500.*Narrow the content path/],
    ['git:theme:["project","contract"]', /different Nibleaf project.*runtime contract/],
    ['git:retry', /run the sync again/i],
    ['git:settings-changed', /The Git connection changed during this sync\. Start the sync again\./],
    ['git:editing', /pages kept changing.*run the sync again/i],
    ['git:empty', /repository is empty/i],
    ['git:drafts', /Draft pull requests/],
  ] as const)('shows the next step for %s', (value, detail) => {
    expect(publicGitFailure(value, 'FAILED')).toMatch(detail);
  });
});
