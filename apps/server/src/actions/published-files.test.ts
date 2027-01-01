import { Readable } from 'node:stream';
import { buildAssetReferencesSync } from '@nibleaf/shared/asset-references';
import type { SiteSnapshot, SnapshotPage } from '@nibleaf/shared/site';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { errorMiddleware } from '@/errors/handler';
import { protectPrivateDeliveryFailureResponse } from '@/lib/delivery-cache';
import type { HonoEnv } from '@/lib/hono/context';

const mocks = vi.hoisted(() => ({
  env: { APP_URL: 'https://app.example.test', PUBLISHED_FILES_CHECK: 'enforce' },
  projectFindUnique: vi.fn(),
  deploymentFindFirst: vi.fn(),
  deploymentFindUnique: vi.fn(),
  assetFindUnique: vi.fn(),
  queryRaw: vi.fn(),
  resolveViewerAccess: vi.fn(),
  getSession: vi.fn(),
  siteAccess: vi.fn(),
  log: vi.fn(),
}));
vi.mock('@nibleaf/logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@nibleaf/logger')>()),
  logger: { warn: mocks.log, info: mocks.log, debug: vi.fn(), error: vi.fn() },
}));
vi.mock('@nibleaf/database', () => ({
  deliveryPlanSelect: {},
  loadDefaultDeliveryPlan: async () => ({ key: 'free', active: true, entitlements: [] }),
  Prisma: { DbNull: null },
  prisma: {
    $queryRaw: mocks.queryRaw,
    project: { findUnique: mocks.projectFindUnique },
    asset: { findUnique: mocks.assetFindUnique },
    deployment: { findFirst: mocks.deploymentFindFirst, findUnique: mocks.deploymentFindUnique },
  },
}));
vi.mock('@nibleaf/storage', () => ({
  headObject: vi.fn(async () => ({ ContentType: 'image/png' })),
  getObjectStream: vi.fn(async () => Readable.from([Buffer.from('bytes')])),
}));
vi.mock('hono/context-storage', () => ({ getContext: () => ({ req: { raw: { headers: new Headers() } } }) }));
vi.mock('@/env', () => ({ env: mocks.env }));
vi.mock('@/lib/ai-search/quota', () => ({ consumeAnswerQuota: vi.fn(), recordAnswerServed: vi.fn() }));
vi.mock('@/lib/ai-search/conversation-archive', () => ({ readerQuestionStorage: vi.fn() }));
vi.mock('@/lib/ai-search/runtime', () => ({ answerPublishedSearch: vi.fn(), answerSearchAvailable: vi.fn(), runPublishedSearch: vi.fn() }));
vi.mock('@/lib/search-cache', () => ({ getCachedIndex: vi.fn() }));
vi.mock('./analytics', () => ({ trackProjectEvent: vi.fn(), trackProjectEvents: vi.fn() }));
vi.mock('./notifications', () => ({ createNotificationsForOrgMembers: vi.fn() }));
// The membership check is the real one, down to the session lookup.
vi.mock('./reader-access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./reader-access')>()),
  resolveViewerAccess: mocks.resolveViewerAccess,
}));
vi.mock('@nibleaf/auth/server', () => ({ auth: { api: { getSession: mocks.getSession } } }));
vi.mock('@/lib/access', () => ({ optionalSiteAccess: mocks.siteAccess }));
vi.mock('@nibleaf/bullmq', () => ({ createJob: vi.fn(), QueueNames: {} }));
vi.mock('@nibleaf/email', () => ({ renderReaderInvitationEmail: vi.fn() }));
vi.mock('./import-draft', () => ({ versionImporting: vi.fn() }));

import assets from '@/modules/public/assets/handlers';
import { invalidatePublishedSiteConfig } from './sites';

const app = new Hono<HonoEnv>();
app.route('/api/public/assets', assets);
app.onError((error, ctx) => protectPrivateDeliveryFailureResponse(ctx.req.path, errorMiddleware({ isDevelopment: false })(error, ctx)));

const key = (name: string) => `projects/project-1/assets/${name}`;
const address = (name: string) => `/api/public/assets/${key(name)}`;
const open = (name: string) => app.request(address(name), { headers: { cookie: 'session=secret', 'x-forwarded-for': '203.0.113.9' } });

const page = (id: string, content: string, hidden = false): SnapshotPage => ({
  id,
  parentId: null,
  versionId: 'v',
  updatedAt: '',
  languageCode: 'en',
  kind: 'PAGE',
  title: id,
  slug: id,
  path: id,
  icon: null,
  description: null,
  content,
  config: null,
  translationKey: null,
  position: 0,
  hidden,
});
const site = (pages: SnapshotPage[]): SiteSnapshot => ({
  project: { id: 'project-1', name: 'Docs', slug: 'docs', config: {}, icon: null, description: null, languages: [], versions: [] },
  pages,
  generatedAt: '',
});
const published = site([
  page('visible', `![](${address('visible.png')}) ![](${address('shared.png')})`),
  page('hidden', `![](${address('hidden.png')}) ![](${address('shared.png')})`, true),
]);

let live: Record<string, unknown>;
/** Makes `snapshot` the live publish, with the file list a publish stores. */
const publish = (snapshot: SiteSnapshot, list: unknown = buildAssetReferencesSync(snapshot, () => undefined).readerKeys) => {
  const id = `deployment-${Math.random()}`;
  mocks.deploymentFindFirst.mockResolvedValue({ id, version: 1 });
  mocks.queryRaw.mockResolvedValue([{ readerKeys: list ?? null, chromeBase: snapshot.project }]);
  mocks.deploymentFindUnique.mockResolvedValue({ snapshot });
  return id;
};

beforeEach(() => {
  vi.clearAllMocks();
  invalidatePublishedSiteConfig('project-1');
  mocks.env.PUBLISHED_FILES_CHECK = 'enforce';
  live = {
    name: 'Docs',
    description: null,
    icon: null,
    config: {},
    accessMode: 'PUBLIC',
    takedownAt: null,
    domains: [],
    languages: [],
    addons: [],
    organization: { usagePlan: null },
  };
  mocks.projectFindUnique.mockImplementation(async () => live);
  // A new file id per test: refusals are logged once an hour for each file.
  const run = Math.random();
  mocks.assetFindUnique.mockImplementation(async ({ where }: { where: { key: string } }) => ({ id: `${run}:${where.key}`, projectId: 'project-1' }));
  mocks.resolveViewerAccess.mockResolvedValue({ kind: 'public', allowedPageIds: null });
  mocks.getSession.mockResolvedValue(null);
  mocks.siteAccess.mockResolvedValue(null);
  publish(published);
});

describe('stored files of a published site', () => {
  it('returns an uncacheable server error if the warm file access check fails', async () => {
    expect((await open('visible.png')).status).toBe(200);
    mocks.projectFindUnique.mockRejectedValueOnce(new Error('visibility unavailable'));
    const response = await open('visible.png');
    expect(response.status).toBe(500);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('vary')).toBe('Cookie, Authorization');
  });

  it('refuses a file that only a hidden page uses, without letting a cache keep the answer', async () => {
    const response = await open('hidden.png');
    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });

  it('refuses it to a signed-in reader of a private site too', async () => {
    live.accessMode = 'READERS';
    mocks.resolveViewerAccess.mockResolvedValue({ kind: 'reader', readerId: 'r', allowedPageIds: null });
    expect((await open('hidden.png')).status).toBe(404);
    expect((await open('visible.png')).status).toBe(200);
  });

  it('refuses a file that no page uses', async () => {
    expect((await open('unused.pdf')).status).toBe(404);
  });

  it('serves a file that a visible page uses, also when a hidden page uses it too', async () => {
    for (const name of ['visible.png', 'shared.png']) {
      const response = await open(name);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('public, max-age=86400');
    }
  });

  it('serves the logo, icon, social image and language settings as they are now, without a publish', async () => {
    live.config = {
      branding: { logoLight: `https://docs.example.test${address('logo.svg')}`, favicon: address('favicon.ico') },
      seo: { socialImage: encodeURIComponent(address('social.png')) },
    };
    const arabic = { code: 'ar', label: 'العربية', direction: 'RTL' as const, isDefault: false, config: null };
    publish({ ...published, project: { ...published.project, languages: [arabic] } });
    live.languages = [{ code: 'ar', enabled: true, config: { banner: { message: `![](${address('banner.png')})` } }, projectTranslations: [] }];
    for (const name of ['logo.svg', 'favicon.ico', 'social.png', 'banner.png']) expect((await open(name)).status, name).toBe(200);
  });

  it('follows a versioned theme: a saved draft changes no file until it is published', async () => {
    const themed = (name: string) => ({ theme: { version: 1 }, branding: { logoLight: address(name) } });
    const withConfig = (config: Record<string, unknown>) => ({ ...published, project: { ...published.project, config } });
    publish(withConfig({ ...themed('logo-a.svg'), redirects: [{ from: '/old', to: address('old-manual.pdf') }] }));
    live.config = { ...themed('logo-b.svg'), redirects: [{ from: '/new', to: address('new-manual.pdf') }] };
    const statuses = async () =>
      Promise.all(['logo-a.svg', 'logo-b.svg', 'old-manual.pdf', 'new-manual.pdf'].map(async (name) => (await open(name)).status));
    expect(await statuses()).toEqual([200, 404, 200, 404]);

    publish(withConfig(live.config as Record<string, unknown>));
    invalidatePublishedSiteConfig('project-1');
    expect(await statuses()).toEqual([404, 200, 404, 200]);
  });

  it('shows the published logo on a private site’s sign-in page, not a saved draft one', async () => {
    const themed = (name: string) => ({ theme: { version: 1 }, branding: { logoLight: address(name) } });
    publish({ ...published, project: { ...published.project, config: themed('logo-a.svg') } });
    live.config = themed('logo-b.svg');
    live.accessMode = 'READERS';
    mocks.resolveViewerAccess.mockResolvedValue(null);
    expect((await open('logo-a.svg')).status).toBe(200);
    expect((await open('logo-b.svg')).status).toBe(404);
    expect((await open('visible.png')).status).toBe(404);
  });

  it('serves a file the moment a newer publish uses it', async () => {
    expect((await open('hidden.png')).status).toBe(404);
    publish(site([page('hidden', `![](${address('hidden.png')})`)]));
    // The answer about a newer publish is kept for one second.
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1100);
    try {
      expect((await open('hidden.png')).status).toBe(200);
    } finally {
      vi.restoreAllMocks();
    }
  });

  describe('serves every file when it cannot tell', () => {
    it.each([
      ['the publish has no list', null],
      ['the list is not a list', { hidden: true }],
      ['the list holds something else', [key('visible.png'), 7]],
    ])('%s', async (_case, list) => {
      publish(published, list);
      expect((await open('hidden.png')).status).toBe(200);
    });

    it('the site was never published', async () => {
      mocks.deploymentFindFirst.mockResolvedValue(null);
      expect((await open('hidden.png')).status).toBe(200);
    });

    it('the list cannot be read', async () => {
      mocks.queryRaw.mockRejectedValue(new Error('database is away'));
      expect((await open('hidden.png')).status).toBe(200);
    });

    it('the publish cannot be read', async () => {
      mocks.deploymentFindFirst.mockRejectedValue(new Error('database is away'));
      expect((await open('hidden.png')).status).toBe(200);
    });

    const failed = (statusCode: number) => Object.assign(new Error('Failed to get session'), { statusCode });
    it.each([
      ['the session lookup fails', () => mocks.getSession.mockRejectedValue(failed(500))],
      ['the session lookup breaks', () => mocks.getSession.mockRejectedValue(new Error('database is away'))],
      [
        'the access lookup fails',
        () => {
          mocks.getSession.mockResolvedValue({ user: { id: 'member' } });
          mocks.siteAccess.mockRejectedValue(new Error('database is away'));
        },
      ],
    ])('%s, but only to this visitor', async (_case, fail) => {
      fail();
      const response = await open('hidden.png');
      expect(response.status).toBe(200);
      // It may be a member's own unpublished file, so no shared cache may keep it.
      expect(response.headers.get('cache-control')).toBe('private, no-store');
    });
  });

  it.each([
    ['nobody is signed in', () => mocks.getSession.mockResolvedValue(null)],
    ['the session is refused', () => mocks.getSession.mockRejectedValue(Object.assign(new Error('Unauthorized'), { statusCode: 401 }))],
    ['the person signed in is not a member', () => mocks.getSession.mockResolvedValue({ user: { id: 'stranger' } })],
  ])('refuses the file when %s', async (_case, arrange) => {
    arrange();
    expect((await open('hidden.png')).status).toBe(404);
  });

  it('serves every file to a member of the site, and keeps it out of shared caches', async () => {
    mocks.getSession.mockResolvedValue({ user: { id: 'member' } });
    mocks.siteAccess.mockResolvedValue({ role: 'viewer' });
    for (const name of ['hidden.png', 'unused.pdf']) {
      const response = await open(name);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
    }
    expect(mocks.log).not.toHaveBeenCalled();
  });

  it.each([
    ['enforce', 404],
    ['report', 200],
  ])('with the check set to %s, answers %i and logs the site and the file once', async (setting, status) => {
    mocks.env.PUBLISHED_FILES_CHECK = setting;
    for (let i = 0; i < 3; i++) expect((await open('hidden.png')).status).toBe(status);
    expect(mocks.log).toHaveBeenCalledTimes(1);
    const { id } = await mocks.assetFindUnique({ where: { key: key('hidden.png') } });
    expect(mocks.log.mock.calls[0]?.[0]).toEqual({ projectId: 'project-1', assetId: id, served: status === 200 });
    expect(JSON.stringify(mocks.log.mock.calls)).not.toMatch(/secret|203\.0\.113/);
  });
});
