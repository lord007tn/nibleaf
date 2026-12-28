import { describe, expect, it } from 'vitest';
import { ImportError } from '@/errors';
import { resolveMintlifyReferences } from './mintlify-references';

const resolve = (document: unknown, entries: Record<string, string>) =>
  resolveMintlifyReferences(document, 'docs.json', new Set(['docs.json', ...Object.keys(entries)]), async (filePath) => entries[filePath] ?? null);

describe('Mintlify JSON references', () => {
  it('resolves split navigation files and nested fragments', async () => {
    const result = await resolve(
      { name: 'Acme', navigation: { $ref: './navigation.json#/navigation', global: { anchors: [] } } },
      {
        'navigation.json': JSON.stringify({
          navigation: { products: [{ product: 'Platform', groups: { $ref: './groups.json' } }] },
        }),
        'groups.json': JSON.stringify([{ group: 'Start', pages: ['overview'] }]),
      },
    );

    expect(result).toEqual({
      name: 'Acme',
      navigation: {
        products: [{ product: 'Platform', groups: [{ group: 'Start', pages: ['overview'] }] }],
        global: { anchors: [] },
      },
    });
  });

  it.each([
    'https://files.example.invalid/nav.json?token=fixture-secret',
    'https://user:fixture-secret@files.example.invalid/nav.json',
    '../fixture-secret.json',
    './missing/fixture-secret?.json',
    './nav.json?token=fixture-secret&as=.json',
    './https:/files.example.invalid/fixture-secret.json',
    './nav.json#fixture-secret',
    './nav.json#/fixture-secret',
    `./${'a'.repeat(200)}-fixture-secret.json`,
  ])('keeps a signed or odd reference out of the answer, and names the file that holds it: %s', async (reference) => {
    const error = await resolve({ $ref: reference }, { 'nav.json': '{}' }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ImportError);
    // What the API sends, and the message the server's debug log gets.
    expect(JSON.stringify((error as ImportError).toJSON())).not.toContain('fixture-secret');
    expect((error as ImportError).message).toContain('docs.json');
  });

  it('keeps a circular reference out of the answer', async () => {
    const error = await resolve({ $ref: './fixture-secret.json' }, { 'fixture-secret.json': '{"$ref":"./fixture-secret.json"}' }).catch(
      (caught: unknown) => caught,
    );
    expect((error as ImportError).toJSON()).toMatchObject({ error: { code: 'import:unsupported', details: { reason: 'unsupported_reference' } } });
  });

  // A missing target, then a target that is not JSON: both error paths name the file.
  it.each([undefined, '{'])('keeps a URL written as a path out of the details under a folder: %s', async (content) => {
    const target = 'docs/https:/files.example.invalid/fixture-secret.json';
    const files = new Set(['docs/docs.json', ...(content === undefined ? [] : [target])]);
    const error = await resolveMintlifyReferences(
      { $ref: './https://files.example.invalid/fixture-secret.json' },
      'docs/docs.json',
      files,
      async (filePath) => (filePath === target ? (content ?? null) : null),
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ImportError);
    expect((error as ImportError).details ?? {}).not.toHaveProperty('path');
    expect(JSON.stringify((error as ImportError).toJSON())).not.toContain('fixture-secret');
  });

  it('names a referenced file that is not JSON', async () => {
    await expect(resolve({ $ref: './nav/main.json' }, { 'nav/main.json': '{' })).rejects.toMatchObject({
      code: 'import:invalid_document',
      details: { reason: 'invalid_json', path: 'nav/main.json' },
    });
  });

  it('rejects traversal, missing files, and circular references with coded errors', async () => {
    await expect(resolve({ $ref: '../private.json' }, {})).rejects.toMatchObject({
      code: 'import:unsupported',
      details: { reason: 'unsupported_reference' },
    });
    await expect(resolve({ $ref: './missing.json' }, {})).rejects.toMatchObject({
      code: 'import:not_found',
      details: { path: 'missing.json' },
    });
    await expect(
      resolve({ $ref: './a.json' }, { 'a.json': JSON.stringify({ $ref: './b.json' }), 'b.json': JSON.stringify({ $ref: './a.json' }) }),
    ).rejects.toBeInstanceOf(ImportError);
  });

  it('ignores sibling keys when a reference resolves to a non-object value', async () => {
    await expect(resolve({ navigation: { $ref: './navigation.json', label: 'ignored' } }, { 'navigation.json': '["overview"]' })).resolves.toEqual({
      navigation: ['overview'],
    });
  });
});
