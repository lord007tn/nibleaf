import { expect, it } from 'vitest';
import { folderLinkFlags } from './git-folder-links';

const page = { id: 'p', kind: 'PAGE', path: 'guide', branchId: 'main', languageId: 'en', gitImportSource: { path: 'old/guide/index.md' } };
const file = { pageId: 'p', branchId: 'main', languageId: 'en', path: 'src/guide/INDEX.MDX' };
const flags = (files: (typeof file)[]) =>
  folderLinkFlags(
    {
      branches: [{ id: 'main', name: 'Main', isDefault: true }],
      languages: [
        { id: 'en', code: 'en', isDefault: true },
        { id: 'fr', code: 'fr', isDefault: false },
      ],
      gitConnection: { contentPath: 'src', importBranchId: null, importLanguageId: null, files },
      gitSettings: { settings: { path: 'old' } },
    },
    [page],
  );

it.each([
  ['reference-2', 'reference/index.md'],
  ['reference/index', 'reference/index.md'],
  ['index', 'docs/index.md'],
])('ignores an index whose folder does not match %s', (path, source) => {
  const candidate = { ...page, path, gitImportSource: { path: source } };
  expect(folderLinkFlags({ branches: [], languages: [] }, [candidate])(candidate)).toEqual({});
});

it('prefers the sync row and only flags peers in the same language and version', () => {
  expect(flags([{ ...file, path: 'src/reference/index.md' }])(page)).toEqual({});
  const read = flags([file]);
  expect(read(page)).toEqual({ folderLinks: true });
  expect(read({ ...page, id: 'sibling' })).toEqual({ folderLinks: false });
  expect(read({ ...page, languageId: 'fr' })).toEqual({});
  expect(read({ ...page, branchId: 'other' })).toEqual({});
  expect(read({ ...page, kind: 'GROUP' })).toEqual({});
  expect(flags([])(page)).toEqual({ folderLinks: true });
});
it.each([
  [{ ...file, path: 'src/index.md' }],
  [{ ...file, path: 'other/docs/index.md' }],
  [{ ...file, path: 'src/fr/guide/index.md' }],
  [{ ...file, path: 'src/guide.mdx' }],
  [{ ...file, branchId: 'stale' }],
  [{ ...file, languageId: 'fr' }],
  [file, { ...file, path: 'src/old/index.md' }],
])('ignores root, out-of-scope, flat and ambiguous sync bindings (%j)', (...files) => {
  expect(flags(files)(page)).toEqual({});
});
