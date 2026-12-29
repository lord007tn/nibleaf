import { expect, it } from 'vitest';
import { repositoryFileDetails } from './repository-file';

it.each([
  'private?token=SECRET.md',
  'folder\\..\\secret.md',
  'folder\\secret.md',
  '\\\\host\\share\\secret.md',
  '../secret.md',
  '/srv/secret.md',
  'https://host/secret.md',
  'user@host/secret.md',
])('does not name %s', (path) => {
  expect(repositoryFileDetails(path)).toEqual({});
});

it('checks the whole path, and then shows at most 200 characters of it', () => {
  expect(repositoryFileDetails(`${'a'.repeat(200)}@host/nav.md`)).toEqual({});
  expect(repositoryFileDetails('x'.repeat(1000))).toEqual({ path: 'x'.repeat(200) });
  expect(repositoryFileDetails('docs/guides/intro.mdx')).toEqual({ path: 'docs/guides/intro.mdx' });
});
