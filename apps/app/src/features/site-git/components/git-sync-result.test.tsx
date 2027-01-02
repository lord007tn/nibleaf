// @vitest-environment jsdom
// What "Import existing docs" says when it is done (#1105), with the real EN/AR catalogs.
import { setLanguage } from '@nibleaf/i18n';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import type { GitOperation } from '@/hooks/api';
import { GitRecentOperations } from './git-workflow-readouts';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

let root: Root | undefined;
const show = async (changedFiles: GitOperation['changedFiles'], fields: Partial<GitOperation> = {}) => {
  const host = document.createElement('div');
  root = createRoot(host);
  const operation: GitOperation = {
    id: 'op-1',
    kind: 'PULL',
    status: 'SUCCEEDED',
    commitMessage: null,
    pullRequestNo: null,
    pullRequestUrl: null,
    error: null,
    createdAt: '2026-12-28T09:00:00.000Z',
    conflicts: [],
    changedFiles,
    ...fields,
  };
  await act(async () => root?.render(<GitRecentOperations operations={[operation]} />));
  return { host, lines: () => [...host.querySelectorAll('p')].map((line) => line.textContent) };
};
const imported = (count: number) => Array.from({ length: count }, (_, index) => ({ path: `docs/page-${index}.md`, status: 'added', page: true }));

afterEach(async () => {
  await act(async () => setLanguage('en'));
  await act(async () => root?.unmount());
});

it('says how many pages were imported, and how many files were skipped and why', async () => {
  const files = [...imported(2), { path: 'docs/large.md', status: 'skipped', page: true }, { path: 'package.json', status: 'added', page: false }];
  expect((await show(files)).lines()).toEqual(['2 pages imported', '1 file skipped: too large for a page (over 2 MB)']);

  await act(async () => root?.unmount());
  setLanguage('ar');
  expect((await show(files)).lines()).toEqual(['استُوردت صفحتان', 'تم تخطي ملف واحد: أكبر من الحد المسموح للصفحة (2 م.ب.)']);
});

it('lists a skipped filename without calling it oversized', async () => {
  const files = [{ path: 'docs/Guide.md', status: 'skipped', page: true, reason: 'path' }];
  const { host, lines } = await show(files);
  expect(lines()).toEqual([]);
  expect(host.querySelector('li')?.textContent).toBe('skipped: docs/Guide.md');
});

it('says when no page changed, and nothing for a commit, an unfinished sync or an older server', async () => {
  expect((await show([])).lines()).toEqual(['No page changes']);
  expect((await show([{ path: 'docs/a.md', status: 'modified', page: true }])).lines()).toEqual([]);
  expect((await show(imported(1), { kind: 'PUSH' })).lines()).toEqual([]);
  expect((await show([], { status: 'RUNNING' })).lines()).toEqual([]);
  expect((await show([{ path: 'docs/a.md', status: 'added' }])).lines()).toEqual([]);
});

it('names a page saved at another address, and the pages whose earlier text History does not have', async () => {
  const files = [
    { path: 'docs/usage.md', status: 'added', page: true, address: '/usage-2' },
    { path: 'docs/long.mdx', status: 'modified', page: true, address: '/long', withoutHistory: true },
  ];
  const { host, lines } = await show(files);
  expect(host.querySelector('li')?.textContent).toBe('added: docs/usage.md (Saved at \u2068/usage-2\u2069, because another page has its address)');
  expect(lines()).toEqual([
    '1 page imported',
    'The earlier text of these pages was over 512 KB, so their History does not have it: \u2068/long\u2069',
  ]);

  // A commit can bring in such a page too.
  await act(async () => root?.unmount());
  setLanguage('ar');
  const commit = await show([{ path: 'docs/long.mdx', status: 'pulled', page: true, address: '/long', withoutHistory: true }], { kind: 'PUSH' });
  expect(commit.lines()).toEqual(['تجاوز النص السابق لهذه الصفحات 512 ك.ب.، لذلك لا يتضمنه سجلها: \u2068/long\u2069']);
});

it('names hidden and search-excluded files, and counts only hidden files sent to a public repository', async () => {
  const { host, lines } = await show(
    [
      { path: 'docs/team.mdx', status: 'added', page: true, hidden: true, publicRepository: true },
      { path: 'docs/idea.mdx', status: 'pulled', page: true, hidden: true },
      { path: 'docs/old.mdx', status: 'modified', page: true, noindex: true },
    ],
    { kind: 'PUSH' },
  );
  expect(lines()).toEqual(['Anyone can read the hidden files in this public repository (1).']);
  expect(host.textContent).toContain('docs/team.mdx (Hidden)');
  expect(host.textContent).toContain('docs/old.mdx (Hide from search engines)');
  await act(async () => root?.unmount());
  setLanguage('ar');
  const result = await show([{ path: 'docs/team.mdx', status: 'modified', page: true, hidden: true }]);
  expect(result.lines()).toEqual([]);
  expect(result.host.textContent).toContain('docs/team.mdx (مخفية)');
});

it('explains unreadable settings and removals beside their paths', async () => {
  const { host } = await show([
    { path: 'docs/unreadable.mdx', status: 'added', page: true, hidden: true, unreadable: true },
    { path: 'docs/intro.mdx', status: 'pulled', page: true, hidden: true, restrictionRemoved: true },
  ]);
  expect(host.textContent).toContain('docs/unreadable.mdx (Unreadable front matter. Page hidden.)');
  expect(host.textContent).toContain('docs/intro.mdx (Hidden) Git removed a restriction. Change it in the dashboard to lift it.');
});

it('lists ten files until asked for the rest', async () => {
  const { host } = await show(imported(12));
  expect(host.querySelectorAll('li')).toHaveLength(10);
  await act(async () => host.querySelector('button')?.click());
  expect(host.querySelectorAll('li')).toHaveLength(12);
  expect(host.querySelector('button')).toBeNull();
});

it('shows an omission beside the file and line in both languages', async () => {
  const files = [{ path: 'docs/help.mdx', status: 'added', page: true, warnings: [{ code: 'mdx-partial' as const, line: 8 }] }];
  const { host } = await show(files);
  expect(host.querySelector('li')?.textContent).toContain('docs/help.mdx');
  expect(host.textContent).toContain('docs/help.mdx, Line 8: Shared content omitted');
  await act(async () => root?.unmount());
  setLanguage('ar');
  expect((await show(files)).host.textContent).toContain('docs/help.mdx, السطر 8: لا يظهر المحتوى المشترك');
});
