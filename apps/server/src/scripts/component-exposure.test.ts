import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { exposure } from './component-exposure';

it('counts pages and sites once per pattern, excluding groups and code examples', async () => {
  const page = (content: string) => ({ kind: 'PAGE' as const, content });
  const note = '<Note>\n    Private text\n</Note>';
  async function* sites() {
    yield [page(`${note}\n\n${note}`), page(`${note}\n\n<Tabs>\n  <Tab>\n    Body\n  </Tab>\n</Tabs>`)];
    yield [page(`~~~\n${note}\n~~~`), { kind: 'GROUP' as const, content: note }];
    yield [page('<Note>\n    ~~~\n    code\n    ~~~\n</Note>')];
    yield [page('> <Note>\n>   Quoted\n> </Note>'), page('- entry\n\n  <Note>\n  Inside\n  </Note>')];
  }
  expect(await exposure(sites())).toEqual({
    published: { pages: 6, sites: 4 },
    affected: { pages: 5, sites: 3 },
    single: { pages: 2, sites: 1 },
    nested: { pages: 1, sites: 1 },
    multiple: { pages: 0, sites: 0 },
    fence: { pages: 1, sites: 1 },
    quote: { pages: 1, sites: 1 },
    list: { pages: 1, sites: 1 },
  });
});

it('counts one-line components whose list prefix changes only during reader normalization', async () => {
  async function* pages() {
    yield [
      { kind: 'PAGE' as const, content: '1. alpha\n\n   <Note>tango</Note>\n\n2. bravo' },
      { kind: 'PAGE' as const, content: '<Note>tango</Note>' },
    ];
  }
  const counts = await exposure(pages());
  expect(counts.affected).toEqual({ pages: 1, sites: 1 });
  expect(counts.list).toEqual(counts.affected);
});

it('stops before connecting when the database address is missing', () => {
  const result = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./component-exposure.ts', import.meta.url))], {
    env: { ...process.env, POSTGRES_URL: '', NODE_NO_WARNINGS: '1' },
    encoding: 'utf8',
  });
  expect(result.status).toBe(1);
  expect(result.stdout).toBe('');
  expect(result.stderr.trim()).toBe('POSTGRES_URL is required.');
});
