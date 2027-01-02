import { describe, expect, it } from 'vitest';
import { AppError } from '@/errors';
import { gitFailure, publicGitFailure, renameConflict } from './failure';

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
    ['non-fast-forward', 'git:conflict'],
    ['Bad credentials', 'git:access'],
    ['connect ECONNREFUSED', 'git:connection'],
    ['Service not configured', 'git:unavailable'],
    ['timed out', 'git:timeout'],
    ['unrecognized', 'git:failed'],
  ])('classifies %s', (message, code) => {
    expect(gitFailure(new Error(message)).code).toBe(code);
  });

  it('recognizes a provider size limit', () => {
    const error = new AppError({ code: 'provider:unavailable', message: 'Git sync cannot read docs/start.md: files must be 2 MB or smaller.' });
    expect(gitFailure(error).code).toBe('git:large');
  });

  it('keeps both names for a rename decision', () => {
    const value = renameConflict([
      ['occupied', 'docs/start.md', 'docs/start.mdx'],
      ['moved', 'docs/end.md', 'hidden?query'],
    ]);
    expect(value).not.toContain('query');
    expect(publicGitFailure(value, 'CONFLICT')).toMatch(/docs\/start.md becomes docs\/start.mdx.*docs\/end.md belongs in the file/);
    expect(publicGitFailure(value, 'FAILED')).toBe('git:failed');
    expect(publicGitFailure('git:conflict:unfinished', 'CONFLICT')).toBe('git:conflict');
    expect(publicGitFailure('git:conflict:[["large","first","second?query"]]', 'CONFLICT')).not.toContain('query');
  });
});
