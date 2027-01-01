import { expect, it } from 'vitest';
import { importLocation, importRelativePath, importTitle, repositoryFileDetails } from './repository-file';

it.each([
  'private?token=SECRET.md',
  'private;token=SECRET.md',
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

it.each([
  ['../guides/setup.md#steps', '../guides/setup.md'],
  ['../.gitbook/assets/image%20(1).png', '../.gitbook/assets/image%20(1).png'],
  ['/ar/%D8%AF', '/ar/%D8%AF'],
  ['./notes.md?token=secret', './notes.md'],
  ['../file%3Ftoken=secret', '…'],
  ['../file%ZZ', '…'],
  ['https://host/a?t=x y', 'https://host/a'],
  ['https://host/fetch/https://u:secret@inner/a', 'https://host/…'],
  ['https://host/fetch/https%3A%2F%2Finner%2Fa%3Fsig%3Dsecret', 'https://host/…'],
  ['https://host/a%253Fsig%253Dsecret', 'https://host/…'],
  ['https://host/a;token=secret', 'https://host/…'],
])('checks the path of %s', (value, expected) => expect(importLocation(value)).toBe(expected));

it('checks an entire include argument and trims only complete characters and escapes', () => {
  expect(importRelativePath('../one%20two.md')).toBe('../one%20two.md');
  expect(importRelativePath('../one.md?token=secret')).toBeUndefined();
  const prefix = `/${'x'.repeat(198)}`;
  expect(importLocation(`${prefix}😀`)).toBe(prefix);
  const url = `https://host/${'x'.repeat(185)}`;
  expect(importLocation(`${url}%20a`)).toBe(url);
});

it.each(['FAQ: billing', 'What is X?', 'C# guide', '50% off', 'me@x.io', '#xyz', 'POST /items/{id}:cancel'])('keeps %s readable', (title) => {
  expect(importTitle(title)).toBe(title);
});

it('checks titles before shortening them', () => {
  for (const title of ['See https://host', '//host', 'user:pass@host', `${'x'.repeat(205)}?token=secret`]) expect(importTitle(title)).toBe('…');
  expect(importTitle(`\t${'x'.repeat(199)}😀`)).toBe('x'.repeat(199));
});
