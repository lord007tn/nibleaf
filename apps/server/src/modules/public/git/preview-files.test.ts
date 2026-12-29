import { Readable } from 'node:stream';
import type { SiteSnapshot } from '@nibleaf/shared/site';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError, notFound } from '@/errors';
import type { HonoEnv } from '@/lib/hono/context';

const mocks = vi.hoisted(() => ({
  env: { APP_URL: 'https://app.example.test', PUBLISHED_FILES_CHECK: 'enforce' },
  preview: vi.fn(),
  asset: vi.fn(),
  stream: vi.fn(),
}));
vi.mock('@nibleaf/database', () => ({ prisma: { asset: { findUnique: mocks.asset } } }));
vi.mock('@nibleaf/storage', () => ({ headObject: vi.fn(async () => ({ ContentType: 'image/png' })), getObjectStream: mocks.stream }));
vi.mock('@/actions/git/workflow', () => ({
  getConnectionWebhookSecret: vi.fn(),
  getReadyGitPreview: mocks.preview,
  processGitOperation: vi.fn(),
  queueGitOperation: vi.fn(),
  recordWebhookDelivery: vi.fn(),
}));
vi.mock('@/actions/git-webhook', () => ({}));
vi.mock('@/actions/git-webhook-secret', () => ({}));
vi.mock('@/env', () => ({ env: mocks.env }));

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
      { id: 'shown', hidden: false, icon: address('icon.svg'), content },
      { id: 'hidden', hidden: true, content: `![](${address('hidden.png')})` },
    ],
  }) as unknown as SiteSnapshot;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.env.PUBLISHED_FILES_CHECK = 'enforce';
  // A token per test: what a preview shows is remembered for 15 seconds.
  token = `${'t'.repeat(32)}${run++}`;
  mocks.preview.mockResolvedValue({ status: 'READY', snapshot: snapshotWith(CONTENT), completedAt: null });
  mocks.asset.mockImplementation(async ({ where }: { where: { key: string } }) => ({ projectId: where.key.split('/')[1] }));
  mocks.stream.mockImplementation(async () => Readable.from([Buffer.from('bytes')]));
});

describe('files in a pull request preview', () => {
  const pagesOf = async (response: Response) => ((await response.json()) as { data: { snapshot: SiteSnapshot } }).data.snapshot.pages;

  it("gives the site's own files addresses under the preview, and leaves other addresses alone", async () => {
    const [shown] = await pagesOf(await preview(''));
    const own = (name: string) => `/api/public/git/previews/${token}/files/${key(name)}`;
    expect(shown?.icon).toBe(own('icon.svg'));
    expect(shown?.content.split('\n')).toEqual([
      `![](${own('draft.png')})`,
      own('own-line.png'),
      `<img src="https://app.example.test${own('full.png')}">`,
      `[other host](https://docs.example.test${address('elsewhere.png')})`,
      `![](${address('foreign.png', 'project-2')})`,
    ]);
  });

  it('serves the files its pages show, never from a shared cache, and reads the preview once for them', async () => {
    for (const name of ['draft.png', 'own-line.png', 'full.png', 'icon.svg']) {
      const response = await preview(`/files/${key(name)}`);
      expect(response.status, name).toBe(200);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(await response.text()).toBe('bytes');
    }
    expect(mocks.preview).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a hidden page uses it', key('hidden.png')],
    ['no page uses it', key('unused.png')],
    ['another site owns it', key('foreign.png', 'project-2')],
  ])('refuses a file when %s', async (_case, name) => {
    expect((await preview(`/files/${name}`)).status).toBe(404);
    expect(mocks.stream).not.toHaveBeenCalled();
  });

  it('refuses a file that has no record', async () => {
    mocks.asset.mockResolvedValue(null);
    expect((await preview(`/files/${key('draft.png')}`)).status).toBe(404);
  });

  it('refuses every file to someone who may not open the preview, whoever opened it before', async () => {
    expect((await preview(`/files/${key('draft.png')}`)).status).toBe(200);
    mocks.preview.mockRejectedValue(notFound('git preview'));
    const other = await app.request(`/api/public/git/previews/${token}/files/${key('draft.png')}`, { headers: { cookie: 'session=other' } });
    expect(other.status).toBe(404);
  });

  it('keeps the public addresses when the check only reports', async () => {
    mocks.env.PUBLISHED_FILES_CHECK = 'report';
    const [shown] = await pagesOf(await preview(''));
    expect(shown?.content).toBe(CONTENT);
  });
});
