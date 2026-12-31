import { describe, expect, it } from 'vitest';
import { loggablePath } from './observability';

describe('loggablePath', () => {
  it('redacts asset upload capabilities', () => {
    expect(loggablePath(`/api/app/projects/p1/assets/upload/${'a'.repeat(43)}`)).toBe('/api/app/projects/p1/assets/upload/[token]');
  });
  it('never logs a join-link token', () => {
    const token = `nlj_${'Ab3_-'.repeat(8)}xyz`;
    expect(loggablePath(`/api/public/join/${token}`)).toBe('/api/public/join/[token]');
    expect(loggablePath(`/api/app/join/${token}`)).toBe('/api/app/join/[token]');
  });

  it('never logs a pull request preview token', () => {
    const token = 'Ab3_-xyz'.repeat(4);
    expect(loggablePath(`/api/public/git/previews/${token}`)).toBe('/api/public/git/previews/[token]');
    expect(loggablePath(`/api/public/git/previews/${token}/`)).toBe('/api/public/git/previews/[token]/');
    expect(loggablePath(`/api/public/git/previews/${token}/files/projects/p1/assets/a.png`)).toBe(
      '/api/public/git/previews/[token]/files/projects/p1/assets/a.png',
    );
    expect(loggablePath(`/git-preview/${token}`)).toBe('/git-preview/[token]');
  });

  it('leaves every other path alone', () => {
    expect(loggablePath('/api/app/projects/p1/join-links/l1/regenerate')).toBe('/api/app/projects/p1/join-links/l1/regenerate');
    expect(loggablePath('/api/public/sites/p1')).toBe('/api/public/sites/p1');
  });
});
