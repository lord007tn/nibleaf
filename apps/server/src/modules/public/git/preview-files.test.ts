import { Readable } from 'node:stream';
import type { SiteSnapshot } from '@nibleaf/shared/site';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError, notFound } from '@/errors';
import type { HonoEnv } from '@/lib/hono/context';

const mocks = vi.hoisted(() => ({
  env: { APP_URL: 'https://app.example.test', PUBLISHED_FILES_CHECK: 'enforce' },
  preview: vi.fn(),
  assets: vi.fn(),
  canRead: vi.fn(),
  stream: vi.fn(),
}));
vi.mock('@nibleaf/database', () => ({ prisma: { asset: { findMany: mocks.assets, findUnique: vi.fn(async () => ({ projectId: 'project-1' })) } } }));
vi.mock('@nibleaf/storage', () => ({ headObject: vi.fn(async () => ({ ContentType: 'image/png' })), getObjectStream: mocks.stream }));
vi.mock('@/actions/git/workflow', () => ({
  getConnectionWebhookSecret: vi.fn(),
  getReadyGitPreview: mocks.preview,
  processGitOperation: vi.fn(),
  queueGitOperation: vi.fn(),
  recordWebhookDelivery: vi.fn(),
}));
vi.mock('@/actions/sites', () => ({ canReadPreviewFiles: mocks.canRead }));
vi.mock('@/actions/git-webhook', () => ({}));
vi.mock('@/actions/git-webhook-secret', () => ({}));
vi.mock('@/env', () => ({ env: mocks.env }));

import { invalidatePreviewFiles } from '@/lib/preview-files';
import handlers from './handlers';

const app = new Hono<HonoEnv>();
app.onError((error, ctx) => (error instanceof AppError ? ctx.json(error.toJSON(), error.status) : ctx.json({ error: error.message }, 500)));
app.route('/api/public/git', handlers);

const key = (name: string, project = 'project-1') => `projects/${project}/assets/${name}`;
const address = (name: string, project?: string) => `/api/public/assets/${key(name, project)}`;
const CONTENT = [
  `![](${address('draft.png')})`,
  address('own-line.png'),
  `<img src="https://app.example.test${address('full.png')}">`,
  `[other host](https://docs.example.test${address('elsewhere.png')})`,
  `![](${address('foreign.png', 'project-2')})`,
].join('\n');

let run = 0;
let token: string;
const preview = (path: string) => app.request(`/api/public/git/previews/${token}${path}`);
const snapshotWith = (content: string) =>
  ({
    project: { id: 'project-1' },
    pages: [
      { id: 'shown', kind: 'PAGE', hidden: false, icon: address('icon.svg'), content },
      { id: 'group', kind: 'GROUP', hidden: false, icon: address('group.svg'), content: '' },
      { id: 'hidden', kind: 'PAGE', hidden: true, content: `![](${address('hidden.png')})` },
    ],
  }) as unknown as SiteSnapshot;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.env.PUBLISHED_FILES_CHECK = 'enforce';
  // A token per test: what a preview shows is remembered for 15 seconds.
  token = `${'t'.repeat(32)}${run++}`;
  mocks.preview.mockResolvedValue({ status: 'READY', snapshot: snapshotWith(CONTENT), completedAt: null });
  mocks.canRead.mockResolvedValue(true);
  const stored = ['draft.png', 'draft.pn', 'own-line.png', 'full.png', 'icon.svg', 'group.svg', 'hidden.png', 'unused.png'];
  mocks.assets.mockResolvedValue(stored.map((name) => ({ key: key(name) })));
  mocks.stream.mockImplementation(async () => Readable.from([Buffer.from('bytes')]));
});

const NAMES = ['draft.png', 'own-line.png', 'full.png', 'icon.svg'];
const answer = async (response: Response) => ({
  status: response.status,
  headers: Object.fromEntries(response.headers),
  body: await response.text(),
});

describe('files in a pull request preview', () => {
  const dataOf = async (response: Response) => ((await response.json()) as { data: { snapshot: SiteSnapshot; filesUrl: string | null } }).data;

  it('tells the preview page where its files are, and never writes the token into the pages', async () => {
    const data = await dataOf(await preview(''));
    expect(data.filesUrl).toBe(`https://app.example.test/api/public/git/previews/${token}/files/`);
    expect(data.snapshot).toEqual(snapshotWith(CONTENT));
  });

  it('serves the files its pages show, never from a shared cache, and reads the preview once for them', async () => {
    for (const name of NAMES) {
      const response = await preview(`/files/${key(name)}`);
      expect(response.status, name).toBe(200);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(await response.text()).toBe('bytes');
    }
    expect(mocks.preview).toHaveBeenCalledTimes(1);
    expect(mocks.canRead).toHaveBeenCalledTimes(NAMES.length);
    invalidatePreviewFiles('project-1');
    expect((await preview(`/files/${key('draft.png')}`)).status).toBe(200);
    expect(mocks.preview).toHaveBeenCalledTimes(2);
  });

  it('gives one answer for every refusal, so it never tells whether a file or a preview exists', async () => {
    const refusals: Record<string, Awaited<ReturnType<typeof answer>>> = {};
    for (const [reason, name] of [
      ['a hidden page uses it', key('hidden.png')],
      ['only a group uses it', key('group.svg')],
      ['no page uses it', key('unused.png')],
      ['a used name begins with it', key('draft.pn')],
      ['it was never stored', key('missing.png')],
      ['another site owns it', key('foreign.png', 'project-2')],
      ['its address is malformed', '%E0%A4%A'],
    ] as const) {
      refusals[reason] = await answer(await preview(`/files/${name}`));
    }
    mocks.canRead.mockResolvedValue(false);
    refusals['the site is taken down'] = await answer(await preview(`/files/${key('draft.png')}`));
    mocks.canRead.mockResolvedValue(true);
    mocks.preview.mockRejectedValue(notFound('git preview', { reason: 'private' }));
    for (const name of ['draft.png', 'missing.png']) {
      token = `${'u'.repeat(32)}${run++}`;
      refusals[`the preview can't be opened (${name})`] = await answer(await preview(`/files/${key(name)}`));
    }

    const [first] = Object.values(refusals);
    expect(first?.status).toBe(404);
    for (const [reason, refusal] of Object.entries(refusals)) expect(refusal, reason).toEqual(first);
    expect(mocks.stream).not.toHaveBeenCalled();
  });

  it('serves its files when a page also holds an address too long to be a file', async () => {
    const long = `\`${address('a'.repeat(2100))}\``;
    mocks.preview.mockResolvedValue({ status: 'READY', snapshot: snapshotWith(`${long}\n\n${CONTENT}`), completedAt: null });
    expect((await preview(`/files/${key('draft.png')}`)).status).toBe(200);
    expect((await preview(`/files/${key('unused.png')}`)).status).toBe(404);
  });

  it('refuses every file to someone who may not open the preview, whoever opened it before', async () => {
    expect((await preview(`/files/${key('draft.png')}`)).status).toBe(200);
    mocks.preview.mockRejectedValue(notFound('git preview'));
    const other = await app.request(`/api/public/git/previews/${token}/files/${key('draft.png')}`, { headers: { cookie: 'session=other' } });
    expect(other.status).toBe(404);
  });

  it('leaves the pages on the public addresses when the check only reports', async () => {
    mocks.env.PUBLISHED_FILES_CHECK = 'report';
    expect((await dataOf(await preview(''))).filesUrl).toBeNull();
  });
});
