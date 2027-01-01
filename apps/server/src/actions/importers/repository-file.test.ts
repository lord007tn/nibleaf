import { expect, it } from 'vitest';
import { importLocation, repositoryFileDetails } from './repository-file';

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

it.each([
  ['https://user:fixture@example.invalid/guide?token=fixture#private', 'https://example.invalid/guide'],
  ['//example.invalid/asset?token=fixture', 'https://example.invalid/asset'],
  ['guide.md#private', 'guide.md'],
  ['/guide?token=fixture', '/guide'],
  ['https://example.invalid/guide#private?token=fixture', 'https://example.invalid/guide'],
])('shows only the useful location of %s', (link, location) => {
  expect(importLocation(link)).toBe(location);
  expect(repositoryFileDetails(link)).toEqual({});
});
