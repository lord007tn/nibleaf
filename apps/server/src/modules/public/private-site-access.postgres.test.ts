import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { Prisma } from '@nibleaf/database';
import type { SiteSnapshot } from '@nibleaf/shared/site';
import { Hono } from 'hono';
import { contextStorage } from 'hono/context-storage';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { HonoEnv } from '@/lib/hono/context';

/**
 * Access matrix for published sites, against a migrated PostgreSQL database.
 *
 * Every published surface is requested by every kind of visitor under every
 * access mode, through the real public handlers, the real viewer resolution and
 * real reader sessions. A visitor who may not read the site gets the same
 * private, uncacheable 404 on every surface, with no page title in it.
 */

// A dashboard session is a better-auth cookie. Tests name the signed-in user in
// a header instead; everything after the session lookup is real.
vi.mock('@nibleaf/auth/server', () => ({
  auth: {
    api: {
      getSession: vi.fn(async ({ headers }: { headers: Headers }) => {
        const id = headers.get('x-test-user');
        return id ? { user: { id }, session: { id: `session-${id}` } } : null;
      }),
    },
  },
}));
vi.mock('@nibleaf/bullmq', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@nibleaf/bullmq')>()),
  createJob: vi.fn(async () => undefined),
}));
vi.mock('@nibleaf/storage', () => ({
  headObject: vi.fn(async () => ({ ContentType: 'image/png' })),
  getObjectStream: vi.fn(async () => Readable.from([Buffer.from('image-bytes')])),
}));

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const SECRET_TITLES = ['Secret onboarding guide', 'Internal pricing runbook'];

type Mode = 'PUBLIC' | 'WORKSPACE' | 'READERS';
type Viewer =
  | 'anonymous'
  | 'member'
  | 'member signed in on the site'
  | 'removed member signed in on the site'
  | 'outsider'
  | 'reader'
  | 'revoked reader'
  | 'other-site reader'
  | 'other-site reader cookie replay';

/** Who may read the published site in each mode. */
const allowed: Record<Mode, Viewer[]> = {
  PUBLIC: [
    'anonymous',
    'member',
    'member signed in on the site',
    'removed member signed in on the site',
    'outsider',
    'reader',
    'revoked reader',
    'other-site reader',
    'other-site reader cookie replay',
  ],
  // A member signed in with an email code reads like a dashboard member: the
  // only way in on a custom domain, where the dashboard cookie never arrives.
  WORKSPACE: ['member', 'member signed in on the site'],
  READERS: ['member', 'member signed in on the site', 'reader'],
};
const viewers = allowed.PUBLIC;
const modes: Mode[] = ['PUBLIC', 'WORKSPACE', 'READERS'];

describe.skipIf(process.env.PRIVATE_SITE_INTEGRATION !== '1')('published site access matrix in PostgreSQL', () => {
  let db: typeof import('@nibleaf/database');
  let sites: typeof import('@/actions/sites');
  let readerAccess: typeof import('@/actions/reader-access');
  let app: Hono<HonoEnv>;
  const organizationIds: string[] = [];
  const userIds: string[] = [];
  const site = {} as {
    projectId: string;
    memberId: string;
    otherProjectId: string;
    assetKey: string;
    previewToken: string;
    headers: Record<Viewer, Record<string, string>>;
  };

  const cookieName = (projectId: string) => `nibleaf_reader_${projectId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const snapshot = (projectId: string, name: string, assetKey: string): SiteSnapshot => ({
    project: {
      id: projectId,
      name,
      slug: name,
      description: null,
      icon: null,
      config: null,
      languages: [{ code: 'en', label: 'English', direction: 'LTR', isDefault: true, config: null }],
      versions: [{ id: `branch-${projectId}`, name: 'main', slug: 'main', isDefault: true }],
    },
    pages: SECRET_TITLES.map((title, position) => ({
      id: `${projectId}-page-${position}`,
      parentId: null,
      versionId: `branch-${projectId}`,
      updatedAt: '2026-11-01T00:00:00.000Z',
      languageCode: 'en',
      kind: 'PAGE' as const,
      title,
      slug: position === 0 ? 'guide' : 'runbook',
      path: position === 0 ? 'guide' : 'runbook',
      icon: null,
      description: `${title} description`,
      content: `# ${title}\n\nConfidential body for ${title}.\n\n![diagram](/api/public/assets/${assetKey})`,
      config: null,
      translationKey: null,
      position,
      hidden: false,
    })),
    openapi: {
      title: 'API Reference',
      path: 'api-reference',
      contentHash: 'hash-1',
      updatedAt: '2026-11-01T00:00:00.000Z',
      document: { openapi: '3.1.0', info: { title: 'Private API', version: '1' }, paths: {} },
    },
    generatedAt: '2026-11-01T00:00:00.000Z',
  });

  const createSite = async (label: string) => {
    const id = `private-matrix-${label}-${randomUUID()}`;
    const organization = await db.prisma.organization.create({ data: { name: id, slug: id } });
    organizationIds.push(organization.id);
    const project = await db.prisma.project.create({ data: { organizationId: organization.id, name: id, slug: id } });
    const assetKey = `projects/${project.id}/assets/${randomUUID()}.png`;
    await db.prisma.asset.create({
      data: { projectId: project.id, key: assetKey, url: `/api/public/assets/${assetKey}`, contentType: 'image/png', size: 11 },
    });
    await db.prisma.deployment.create({
      data: {
        projectId: project.id,
        version: 1,
        status: 'READY',
        completedAt: new Date(),
        pagesCount: SECRET_TITLES.length,
        snapshot: snapshot(project.id, id, assetKey) as unknown as Prisma.InputJsonValue,
      },
    });
    const user = await db.prisma.user.create({ data: { email: `${id}@nibleaf.test`, name: label, emailVerified: true } });
    userIds.push(user.id);
    await db.prisma.member.create({ data: { organizationId: organization.id, userId: user.id, role: 'owner', orgRole: 'owner' } });
    const audience = await db.prisma.audience.create({
      data: { projectId: project.id, name: 'Everyone', grants: { create: [{ projectId: project.id, pageId: null, scopeKey: 'SITE' }] } },
    });
    return { project, organization, assetKey, memberId: user.id, audienceId: audience.id };
  };

  /** An active reader of the site with a live session; returns the session token. */
  const activeReader = async (projectId: string, audienceId: string) => {
    const token = randomBytes(32).toString('base64url');
    const reader = await db.prisma.reader.create({
      data: {
        projectId,
        email: `reader-${randomUUID()}@example.invalid`,
        status: 'ACTIVE',
        activatedAt: new Date(),
        audiences: { create: [{ audienceId }] },
      },
    });
    await db.prisma.readerSession.create({
      data: { projectId, readerId: reader.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) },
    });
    return { readerId: reader.id, token };
  };

  /** A live session of a team member signed in on the site; returns its token. */
  const memberSiteSession = async (projectId: string, userId: string) => {
    const token = randomBytes(32).toString('base64url');
    await db.prisma.siteMemberSession.create({ data: { projectId, userId, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
    return token;
  };

  beforeAll(async () => {
    db = await import('@nibleaf/database');
    sites = await import('@/actions/sites');
    readerAccess = await import('@/actions/reader-access');
    const { errorMiddleware } = await import('@/errors/handler');
    const { protectPrivateDeliveryFailureResponse } = await import('@/lib/delivery-cache');
    const siteHandlers = (await import('./sites/handlers')).default;
    const assetHandlers = (await import('./assets/handlers')).default;
    const gitHandlers = (await import('./git/handlers')).default;
    app = new Hono<HonoEnv>();
    app.use(contextStorage());
    app.route('/api/public/sites', siteHandlers);
    app.route('/api/public/assets', assetHandlers);
    app.route('/api/public/git', gitHandlers);
    app.onError((error, ctx) => protectPrivateDeliveryFailureResponse(ctx.req.path, errorMiddleware({ isDevelopment: false })(error, ctx)));

    const subject = await createSite('subject');
    const other = await createSite('other');
    const reader = await activeReader(subject.project.id, subject.audienceId);
    const revoked = await activeReader(subject.project.id, subject.audienceId);
    await readerAccess.revokeReader(subject.project.id, revoked.readerId, subject.memberId);
    const otherReader = await activeReader(other.project.id, other.audienceId);
    // Team members signed in on the site itself with an email code; the second
    // one is then removed from the team.
    const siteMember = await memberSiteSession(subject.project.id, subject.memberId);
    const removed = await db.prisma.user.create({ data: { email: `removed-${randomUUID()}@nibleaf.test`, name: 'removed', emailVerified: true } });
    userIds.push(removed.id);
    await db.prisma.member.create({ data: { organizationId: subject.organization.id, userId: removed.id, role: 'member' } });
    const removedSession = await memberSiteSession(subject.project.id, removed.id);
    await db.prisma.member.deleteMany({ where: { organizationId: subject.organization.id, userId: removed.id } });

    const connection = await db.prisma.gitConnection.create({
      data: { projectId: subject.project.id, repository: 'acme/docs', headBranch: 'nibleaf', createdById: subject.memberId },
    });
    const previewToken = randomBytes(24).toString('base64url');
    await db.prisma.gitPreview.create({
      data: {
        projectId: subject.project.id,
        connectionId: connection.id,
        token: previewToken,
        sourceSha: randomUUID().replaceAll('-', ''),
        status: 'READY',
        snapshot: snapshot(subject.project.id, 'draft', subject.assetKey) as unknown as Prisma.InputJsonValue,
      },
    });

    const subjectCookie = cookieName(subject.project.id);
    Object.assign(site, {
      projectId: subject.project.id,
      memberId: subject.memberId,
      otherProjectId: other.project.id,
      assetKey: subject.assetKey,
      previewToken,
      headers: {
        anonymous: {},
        member: { 'x-test-user': subject.memberId },
        // Signed in to Nibleaf, but a member of another site only.
        'member signed in on the site': { cookie: `${subjectCookie}=${siteMember}` },
        'removed member signed in on the site': { cookie: `${subjectCookie}=${removedSession}` },
        outsider: { 'x-test-user': other.memberId },
        reader: { cookie: `${subjectCookie}=${reader.token}` },
        'revoked reader': { cookie: `${subjectCookie}=${revoked.token}` },
        // A reader of another site, with that site's own cookie.
        'other-site reader': { cookie: `${cookieName(other.project.id)}=${otherReader.token}` },
        // The same valid session token presented under this site's cookie name.
        'other-site reader cookie replay': { cookie: `${subjectCookie}=${otherReader.token}` },
      },
    });
  }, 120_000);

  afterAll(async () => {
    if (!db) return;
    try {
      await db.prisma.project.deleteMany({ where: { organizationId: { in: organizationIds } } });
      await db.prisma.organization.deleteMany({ where: { id: { in: organizationIds } } });
      await db.prisma.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await db.prisma.$disconnect();
    }
  });

  it.each(['edit', 'add', 'publish', 'domain'])('releases starter documents without flushing the snapshot (%s)', async (action) => {
    const { project } = await createSite(action);
    const projectId = project.id;
    const language = await db.prisma.language.create({ data: { projectId, code: 'en', label: 'English', isDefault: true } });
    const branch = await db.prisma.branch.create({ data: { projectId, name: 'main', isDefault: true } });
    const draft = { projectId, languageId: language.id, branchId: branch.id };
    const initial = new Date('2025-01-01');
    await db.prisma.page.createMany({
      data: SECRET_TITLES.map((title, index) => ({
        ...draft,
        title,
        path: String(index),
        slug: String(index),
        updatedAt: initial,
        createdAt: initial,
      })),
    });
    const deployment = await db.prisma.deployment.update({
      where: { projectId_version: { projectId, version: 1 } },
      data: { commitMessage: 'Publish starter site', createdAt: new Date('2025-01-02') },
    });
    const receipt = await db.prisma.platformEvent.create({
      data: { id: `publish-ready:${deployment.id}`, projectId, type: 'publish_ready', metadata: { auto: true, version: 1 } },
    });
    const get = (path: string) => app.request(`/api/public/sites/${projectId}/${path}`);
    try {
      const paths = ['page?path=guide', 'robots.txt', 'sitemap.xml', 'llms.txt', 'llms-full.txt', 'markdown?path=guide'];
      for (const path of paths) {
        const response = await get(path);
        expect(response.status, path).toBe(path.startsWith('markdown') ? 404 : 200);
        expect(response.headers.get('x-robots-tag'), path).toContain('noindex');
        expect(response.headers.get('cache-control'), path).toContain('no-store');
      }
      if (action === 'domain')
        await db.prisma.domain.create({
          data: { projectId, domain: `${projectId}.example.test`, verified: true, verificationToken: randomUUID() },
        });
      if (action === 'edit') await db.prisma.page.updateMany({ where: { projectId, path: '0' }, data: { title: 'Edited title' } });
      if (action === 'add') await db.prisma.page.create({ data: { ...draft, title: 'New', slug: 'new', path: 'new' } });
      if (action === 'publish') await db.prisma.deployment.create({ data: { projectId, version: 2, status: 'PENDING' } });
      for (const path of paths) {
        const response = await get(path);
        expect(response.status, path).toBe(200);
        expect(response.headers.get('x-robots-tag'), path).toBeNull();
      }
    } finally {
      await db.prisma.platformEvent.delete({ where: { id: receipt.id } });
    }
  });

  const setMode = async (mode: Mode) => {
    await db.prisma.project.update({ where: { id: site.projectId }, data: { accessMode: mode } });
    sites.invalidatePublishedSiteConfig(site.projectId);
  };

  const surfaces = (): Array<{ name: string; path: string; init?: RequestInit; readsContent: boolean }> => [
    { name: 'site shell', path: `/api/public/sites/${site.projectId}`, readsContent: true },
    { name: 'page', path: `/api/public/sites/${site.projectId}/page?path=guide`, readsContent: true },
    { name: 'search', path: `/api/public/sites/${site.projectId}/search?q=onboarding`, readsContent: true },
    { name: 'changelog', path: `/api/public/sites/${site.projectId}/changelog`, readsContent: false },
    { name: 'changelog feed', path: `/api/public/sites/${site.projectId}/changelog/rss.xml`, readsContent: false },
    { name: 'sitemap', path: `/api/public/sites/${site.projectId}/sitemap.xml`, readsContent: false },
    { name: 'robots', path: `/api/public/sites/${site.projectId}/robots.txt`, readsContent: false },
    // Machine-readable documents carry the pages to everyone who may read them (#398).
    { name: 'Markdown', path: `/api/public/sites/${site.projectId}/markdown?path=guide`, readsContent: true },
    { name: 'llms.txt', path: `/api/public/sites/${site.projectId}/llms.txt`, readsContent: true },
    { name: 'llms-full.txt', path: `/api/public/sites/${site.projectId}/llms-full.txt`, readsContent: true },
    { name: 'asset', path: `/api/public/assets/${site.assetKey}`, readsContent: false },
  ];

  const request = (path: string, viewer: Viewer, init: RequestInit = {}) =>
    app.request(path, { ...init, headers: { 'user-agent': 'Mozilla/5.0 (matrix)', ...site.headers[viewer], ...(init.headers ?? {}) } });

  describe.each(['WORKSPACE', 'READERS'] as const)('another server changes a public site to %s', (mode) => {
    it.each(['openapi.json', 'og/guide.png', 'events'])('rechecks %s before answering', async (path) => {
      await setMode('PUBLIC');
      const url = `/api/public/sites/${site.projectId}/${path}`;
      const init =
        path === 'events'
          ? {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ payload: { name: 'page_view', path: '/guide' } }),
            }
          : {};
      const before = await request(url, 'anonymous', init);
      expect(before.status).toBe(200);
      await readerAccess.setProjectAccessMode(site.projectId, site.memberId, { mode });
      const etag = before.headers.get('etag');
      const after = await request(url, 'anonymous', etag ? { headers: { 'if-none-match': etag } } : init);
      expect(after.status).toBe(404);
      expect(after.headers.get('cache-control')).toBe('private, no-store');
    });

    it('serves the site immediately when it becomes public again', async () => {
      await setMode(mode);
      const url = `/api/public/sites/${site.projectId}/page?path=guide`;
      expect((await request(url, 'anonymous')).status).toBe(404);
      await readerAccess.setProjectAccessMode(site.projectId, site.memberId, { mode: 'PUBLIC' });
      const response = await request(url, 'anonymous');
      expect(response.status).toBe(200);
      expect(await response.text()).toContain(SECRET_TITLES[0]);
    });

    it.each([
      'site shell',
      'page',
      'search',
      'changelog',
      'changelog feed',
      'sitemap',
      'robots',
      'Markdown',
      'llms.txt',
      'llms-full.txt',
      'asset',
      'Ask AI',
    ])('checks the saved mode before serving %s again', async (name) => {
      await setMode('PUBLIC');
      const ask = {
        path: `/api/public/sites/${site.projectId}/answer`,
        init: { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ q: 'What is onboarding?' }) },
      };
      const surface = name === 'Ask AI' ? ask : surfaces().find((item) => item.name === name);
      if (!surface) throw new Error(name);
      // Warm this replica without making an AI call. The writer only flushes its own process.
      const before = await request(name === 'Ask AI' ? `/api/public/sites/${site.projectId}` : surface.path, 'anonymous');
      expect(before.status).toBe(200);
      if (name === 'page' || name === 'Markdown') {
        expect(before.headers.get('cache-control')).toBe('public, s-maxage=60, stale-while-revalidate=300');
        expect(await before.text()).toContain(SECRET_TITLES[0]);
      }
      if (name === 'asset') {
        expect(before.headers.get('cache-control')).toBe('public, max-age=86400');
        expect(await before.text()).toBe('image-bytes');
      }

      await readerAccess.setProjectAccessMode(site.projectId, site.memberId, { mode });
      const after = await request(surface.path, 'anonymous', surface.init);
      expect(after.status).toBe(404);
      expect(after.headers.get('cache-control')).toBe('private, no-store');
    });
  });

  describe.each(modes)('%s site', (mode) => {
    beforeAll(() => setMode(mode));

    it.each(viewers)('serves or hides every published surface consistently for: %s', async (viewer) => {
      const mayRead = allowed[mode].includes(viewer);
      for (const surface of surfaces()) {
        const response = await request(surface.path, viewer, surface.init);
        const body = await response.text();
        const label = `${mode} / ${viewer} / ${surface.name}`;
        if (mayRead) {
          expect(response.status, label).toBe(200);
          if (surface.readsContent) expect(body, label).toContain(SECRET_TITLES[0]);
        } else {
          expect(response.status, label).toBe(404);
          for (const title of SECRET_TITLES) expect(body, label).not.toContain(title);
        }
        if (mode !== 'PUBLIC' || !mayRead) {
          // Responses that depend on who is asking must never enter a shared cache.
          expect(response.headers.get('cache-control'), label).toBe('private, no-store');
        }
      }
    });

    it.each(viewers)('gives Ask AI and chat the same scope as the site for: %s', async (viewer) => {
      const mayRead = allowed[mode].includes(viewer);
      const probe = new Hono<HonoEnv>();
      probe.use(contextStorage());
      probe.get('/', async (ctx) => {
        const context = await sites.resolvePublishedAnswerContext(site.projectId);
        return ctx.json({ pages: context.versionPages.map((page) => page.title) });
      });
      probe.onError((_error, ctx) => ctx.json({ denied: true }, 404));
      const response = await probe.request('/', { headers: site.headers[viewer] });
      expect(response.status).toBe(mayRead ? 200 : 404);
      if (mayRead) expect(await response.json()).toEqual({ pages: SECRET_TITLES });
    });

    it.each(viewers)('opens pull request previews (unpublished drafts) only to members unless the site is public, for: %s', async (viewer) => {
      const response = await request(`/api/public/git/previews/${site.previewToken}`, viewer);
      const mayPreview = mode === 'PUBLIC' || viewer === 'member';
      expect(response.status).toBe(mayPreview ? 200 : 404);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      const body = await response.text();
      if (!mayPreview) for (const title of SECRET_TITLES) expect(body).not.toContain(title);
    });
  });

  describe('pull request preview of a public site with hidden pages', () => {
    const LEFT_OUT = [
      'hidden-alpha',
      'hidden-beta',
      'hidden-group',
      'hidden-later',
      'trashed-later',
      'deleted-later',
      'disabled-language',
      'language-off-later',
    ];

    /** Stores the site's whole draft as a ready preview, as every preview made
     *  before hidden pages were left out holds it. Returns the draft and its token. */
    const storePreview = async (projectId: string, createdById: string) => {
      const { getCurrentSnapshot } = await import('@/actions/deployments');
      const draft = await getCurrentSnapshot(projectId);
      const connection = await db.prisma.gitConnection.create({ data: { projectId, repository: 'acme/docs', headBranch: 'nibleaf', createdById } });
      const token = randomBytes(24).toString('base64url');
      await db.prisma.gitPreview.create({
        data: {
          projectId,
          connectionId: connection.id,
          token,
          sourceSha: randomUUID().replaceAll('-', ''),
          status: 'READY',
          snapshot: draft as unknown as Prisma.InputJsonValue,
        },
      });
      return { draft: JSON.stringify(draft), token };
    };
    const openPreview = (token: string, headers: Record<string, string> = {}) => app.request(`/api/public/git/previews/${token}`, { headers });

    /** A public site whose draft has visible pages, hidden ones and a language
     *  readers can't open when the preview is made, and more withdrawn after. */
    const previewOfDraft = async () => {
      const { project, memberId } = await createSite('preview-hidden');
      const projectId = project.id;
      const language = await db.prisma.language.create({ data: { projectId, code: 'en', label: 'English', isDefault: true } });
      const disabled = await db.prisma.language.create({ data: { projectId, code: 'fr', label: 'French', enabled: false } });
      const disabledLater = await db.prisma.language.create({ data: { projectId, code: 'de', label: 'German' } });
      const branch = await db.prisma.branch.create({ data: { projectId, name: 'main', isDefault: true } });
      const page = (name: string, extra: Partial<Prisma.PageUncheckedCreateInput> = {}) =>
        db.prisma.page.create({
          data: {
            projectId,
            branchId: branch.id,
            languageId: language.id,
            title: `${name} title`,
            slug: name,
            path: name,
            description: `${name} description`,
            content: `## ${name} heading\n\n${name} body\n\n![](/api/public/assets/${name}.png)`,
            config: { seo: { metaTitle: `${name} meta` } },
            ...extra,
          },
        });
      const visible = await page('visible-guide');
      const hidden = await page('hidden-alpha', { hidden: true });
      const nested = await page('hidden-beta', { hidden: true, parentId: hidden.id });
      const group = await page('hidden-group', { hidden: true, kind: 'GROUP' });
      const child = await page('visible-child', { parentId: group.id });
      const later = await page('hidden-later');
      const trashed = await page('trashed-later');
      const deleted = await page('deleted-later');
      const off = await page('disabled-language', { languageId: disabled.id });
      const offLater = await page('language-off-later', { languageId: disabledLater.id });
      await db.prisma.project.update({
        where: { id: projectId },
        data: { config: { redirects: [{ from: '/old', to: '/hidden-alpha' }], navbar: { links: [{ label: 'Beta', href: '/hidden-beta' }] } } },
      });
      const { draft, token } = await storePreview(projectId, memberId);
      for (const name of LEFT_OUT) expect(draft).toContain(`${name} body`);
      // Withdrawn only after the preview was made.
      await db.prisma.page.update({ where: { id: later.id }, data: { hidden: true } });
      await (await import('@/actions/page-trash')).deletePage(projectId, trashed.id);
      await db.prisma.page.delete({ where: { id: deleted.id } });
      await db.prisma.language.update({ where: { id: disabledLater.id }, data: { enabled: false } });
      const ids = Object.fromEntries([hidden, nested, group, later, trashed, deleted, off, offLater].map((item) => [item.slug, item.id]));
      return { projectId, token, memberId, visible, child, ids };
    };

    describe.each(['a visitor', 'a member'])('opened by %s', (who) => {
      let preview: Awaited<ReturnType<typeof previewOfDraft>>;
      let body: string;
      beforeAll(async () => {
        preview = await previewOfDraft();
        const response = await openPreview(preview.token, who === 'a member' ? { 'x-test-user': preview.memberId } : {});
        expect(response.status).toBe(200);
        body = await response.text();
      });

      it.each(LEFT_OUT)('leaves every trace of %s out', (name) => {
        expect(body).not.toContain(name);
        expect(body).not.toContain(preview.ids[name]);
      });

      it('keeps the visible pages', () => {
        const { data } = JSON.parse(body) as { data: { snapshot: SiteSnapshot } };
        expect(data.snapshot.pages.map((item) => item.id).sort()).toEqual([preview.visible.id, preview.child.id].sort());
        expect(body).toContain('visible-guide body');
        expect(data.snapshot.project.languages.map((item) => item.code)).toEqual(['en']);
      });
    });

    it('leaves out the language that was the default when the preview was made, once it is turned off', async () => {
      const { project, memberId } = await createSite('preview-default');
      const projectId = project.id;
      const english = await db.prisma.language.create({ data: { projectId, code: 'en', label: 'English', isDefault: true } });
      const arabic = await db.prisma.language.create({ data: { projectId, code: 'ar', label: 'Arabic', direction: 'RTL' } });
      const branch = await db.prisma.branch.create({ data: { projectId, name: 'main', isDefault: true } });
      for (const language of [english, arabic]) {
        const title = `Guide ${language.code}`;
        await db.prisma.page.create({ data: { projectId, branchId: branch.id, languageId: language.id, title, slug: 'guide', path: 'guide' } });
      }
      const { token } = await storePreview(projectId, memberId);
      const { updateLanguage } = await import('@/actions/languages');
      await updateLanguage(projectId, arabic.id, { isDefault: true });
      await updateLanguage(projectId, english.id, { enabled: false });

      const { data } = (await (await openPreview(token)).json()) as { data: { snapshot: SiteSnapshot } };
      expect(data.snapshot.project.languages.map(({ code, isDefault }) => ({ code, isDefault }))).toEqual([{ code: 'ar', isDefault: true }]);
      expect(data.snapshot.pages.map((page) => page.title)).toEqual(['Guide ar']);
    });

    it('refuses every preview that can not be opened in the same way', async () => {
      const { project, memberId } = await createSite('preview-refusals');
      const projectId = project.id;
      await db.prisma.language.create({ data: { projectId, code: 'en', label: 'English', isDefault: true } });
      await db.prisma.branch.create({ data: { projectId, name: 'main', isDefault: true } });
      const { token } = await storePreview(projectId, memberId);
      const answer = async (address = token, headers: Record<string, string> = {}) => {
        const response = await openPreview(address, headers);
        return { status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() };
      };
      const change = (data: Prisma.GitPreviewUpdateInput) => db.prisma.gitPreview.update({ where: { token }, data });
      expect((await answer()).status).toBe(200);

      const unknown = await answer(randomBytes(24).toString('base64url'));
      expect(unknown).toMatchObject({ status: 404, headers: { 'cache-control': 'private, no-store' } });
      expect(await answer('not-a-token')).toEqual(unknown);
      for (const status of ['SUPERSEDED', 'FAILED', 'BUILDING']) {
        await change({ status });
        expect(await answer(), status).toEqual(unknown);
      }
      await change({ status: 'READY', completedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000) });
      expect(await answer(), 'expired').toEqual(unknown);
      await db.prisma.project.update({ where: { id: projectId }, data: { accessMode: 'WORKSPACE' } });
      expect(await answer(), 'expired, private').toEqual(unknown);

      // A live preview of a private site differs only in the reason, which the page needs to offer signing in.
      await change({ completedAt: new Date() });
      const signedOut = await answer();
      expect({ ...signedOut, body: unknown.body }).toEqual(unknown);
      expect(JSON.parse(signedOut.body)).toEqual({ error: { ...JSON.parse(unknown.body).error, details: { reason: 'private' } } });

      await db.prisma.project.update({ where: { id: projectId }, data: { takedownAt: new Date() } });
      expect(await answer(), 'taken down').toEqual(unknown);
      expect(await answer(token, { 'x-test-user': memberId }), 'taken down, member').toEqual(unknown);
    });

    it('rechecks visibility and moderation for cached preview files, including for members', async () => {
      const { projectId, token, memberId } = await previewOfDraft();
      const files = Object.fromEntries(['visible-guide', 'hidden-alpha'].map((name) => [name, `projects/${projectId}/assets/${randomUUID()}.png`]));
      const stored = await db.prisma.gitPreview.findUniqueOrThrow({ where: { token } });
      let text = JSON.stringify(stored.snapshot);
      for (const [name, key] of Object.entries(files)) {
        await db.prisma.asset.create({ data: { projectId, key, url: `/api/public/assets/${key}`, contentType: 'image/png', size: 11 } });
        text = text.replaceAll(`/api/public/assets/${name}.png`, `/api/public/assets/${key}`);
      }
      await db.prisma.gitPreview.update({ where: { token }, data: { snapshot: JSON.parse(text) as Prisma.InputJsonValue } });
      const open = (key: string | undefined, by = token) => app.request(`/api/public/git/previews/${by}/files/${key}`);
      const answer = async (response: Response) => [response.status, Object.fromEntries(response.headers), await response.text()];

      const shown = await open(files['visible-guide']);
      expect(shown.status).toBe(200);
      expect(shown.headers.get('cache-control')).toBe('private, no-store');
      const refused = await answer(await open(files['hidden-alpha']));
      expect(refused[0]).toBe(404);
      expect(await answer(await open(`projects/${projectId}/assets/missing.png`))).toEqual(refused);
      expect(await answer(await open(files['visible-guide'], 'x'.repeat(32)))).toEqual(refused);
      const asMember = () =>
        app.request(`/api/public/git/previews/${token}/files/${files['visible-guide']}`, { headers: { 'x-test-user': memberId } });
      for (const mode of ['READERS', 'WORKSPACE'] as const) {
        await readerAccess.setProjectAccessMode(projectId, memberId, { mode });
        expect(await answer(await open(files['visible-guide']))).toEqual(refused);
        expect((await asMember()).status).toBe(200);
        await readerAccess.setProjectAccessMode(projectId, memberId, { mode: 'PUBLIC' });
        expect((await open(files['visible-guide'])).status).toBe(200);
      }
      await db.prisma.project.update({ where: { id: projectId }, data: { takedownAt: new Date() } });
      expect(await answer(await open(files['visible-guide']))).toEqual(refused);
      expect(await answer(await asMember())).toEqual(refused);
    });
  });

  it('honors takedown and restoration from another server without waiting for the settings cache', async () => {
    await setMode('PUBLIC');
    const paths = [`/api/public/sites/${site.projectId}/page?path=guide`, `/api/public/assets/${site.assetKey}`];
    for (const path of paths) expect((await request(path, 'anonymous')).status).toBe(200);
    for (const takedownAt of [new Date(), null]) {
      await db.prisma.project.update({ where: { id: site.projectId }, data: { takedownAt } });
      for (const path of paths) expect((await request(path, 'anonymous')).status).toBe(takedownAt ? 404 : 200);
    }
  });

  it('stops serving a site the moment it is switched to private', async () => {
    await setMode('PUBLIC');
    expect((await request(`/api/public/sites/${site.projectId}/page?path=guide`, 'anonymous')).status).toBe(200);
    await setMode('WORKSPACE');
    expect((await request(`/api/public/sites/${site.projectId}/page?path=guide`, 'anonymous')).status).toBe(404);
  });

  it('lets the sign-in screen show the private site’s configured logo, and no other asset', async () => {
    const logoKey = `projects/${site.projectId}/assets/${randomUUID()}.png`;
    await db.prisma.asset.create({
      data: { projectId: site.projectId, key: logoKey, url: `/api/public/assets/${logoKey}`, contentType: 'image/png', size: 11 },
    });
    await db.prisma.project.update({
      where: { id: site.projectId },
      data: { config: { branding: { logoLight: `https://docs.example.invalid/api/public/assets/${logoKey}` } }, accessMode: 'READERS' },
    });
    sites.invalidatePublishedSiteConfig(site.projectId);
    const logo = await request(`/api/public/assets/${logoKey}`, 'anonymous');
    expect(logo.status).toBe(200);
    expect(logo.headers.get('cache-control')).toBe('private, no-store');
    expect((await request(`/api/public/assets/${site.assetKey}`, 'anonymous')).status).toBe(404);
    // Once it is no longer the configured logo, it is private again.
    await db.prisma.project.update({ where: { id: site.projectId }, data: { config: {} } });
    sites.invalidatePublishedSiteConfig(site.projectId);
    expect((await request(`/api/public/assets/${logoKey}`, 'anonymous')).status).toBe(404);
  });

  it('serves readers only the files a publish uses where they can reach them, and members every file', async () => {
    const { buildAssetReferencesSync } = await import('@nibleaf/shared/asset-references');
    const { project, assetKey, memberId } = await createSite('files');
    const hiddenKey = `projects/${project.id}/assets/${randomUUID()}.png`;
    await db.prisma.asset.create({
      data: { projectId: project.id, key: hiddenKey, url: `/api/public/assets/${hiddenKey}`, contentType: 'image/png', size: 11 },
    });
    await db.prisma.project.update({ where: { id: project.id }, data: { accessMode: 'PUBLIC' } });
    const open = (key: string, headers: Record<string, string> = {}) => app.request(`/api/public/assets/${key}`, { headers });
    // The first publish has no list of its files, as every publish from before it.
    expect((await open(hiddenKey)).status).toBe(200);

    const source = snapshot(project.id, 'files', assetKey);
    const hidden = source.pages[1];
    if (!hidden) throw new Error('The fixture has two pages.');
    Object.assign(hidden, { hidden: true, content: `![](/api/public/assets/${hiddenKey})` });
    const references = buildAssetReferencesSync(source, () => undefined);
    await db.prisma.deployment.create({
      data: {
        projectId: project.id,
        version: 2,
        status: 'READY',
        completedAt: new Date(),
        pagesCount: 2,
        snapshot: source as unknown as Prisma.InputJsonValue,
        assetReferenceIndex: references as unknown as Prisma.InputJsonValue,
        assetReferenceBytes: references.weight,
      },
    });
    sites.invalidatePublishedSiteConfig(project.id);
    const refused = await open(hiddenKey);
    expect(refused.status).toBe(404);
    expect(refused.headers.get('cache-control')).toBe('private, no-store');
    expect((await open(assetKey)).headers.get('cache-control')).toBe('public, max-age=86400');
    const member = await open(hiddenKey, { 'x-test-user': memberId });
    expect(member.status).toBe(200);
    expect(member.headers.get('cache-control')).toBe('private, no-store');
  });

  it('gives a page-scoped reader the Markdown and llms documents of exactly their pages', async () => {
    await setMode('READERS');
    // Real page rows under the snapshot's page ids, so a grant can name one.
    const language = await db.prisma.language.create({ data: { projectId: site.projectId, code: 'en', label: 'English' } });
    const branch = await db.prisma.branch.create({ data: { projectId: site.projectId, name: 'main', isDefault: true } });
    for (const [position, title] of SECRET_TITLES.entries()) {
      await db.prisma.page.create({
        data: {
          id: `${site.projectId}-page-${position}`,
          projectId: site.projectId,
          languageId: language.id,
          branchId: branch.id,
          title,
          slug: position === 0 ? 'guide' : 'runbook',
          path: position === 0 ? 'guide' : 'runbook',
          position,
        },
      });
    }
    const guideId = `${site.projectId}-page-0`;
    const group = await db.prisma.audience.create({
      data: {
        projectId: site.projectId,
        name: `Guide only ${randomUUID()}`,
        grants: { create: [{ projectId: site.projectId, pageId: guideId, scopeKey: `PAGE:${guideId}` }] },
      },
    });
    const scoped = await activeReader(site.projectId, group.id);
    const headers = { cookie: `${cookieName(site.projectId)}=${scoped.token}` };
    const get = async (path: string) => {
      const response = await app.request(`/api/public/sites/${site.projectId}${path}`, { headers });
      return { status: response.status, body: await response.text(), cache: response.headers.get('cache-control') };
    };

    const guide = await get('/markdown?path=guide');
    expect(guide.status).toBe(200);
    expect(guide.body).toContain(SECRET_TITLES[0]);
    expect(guide.cache).toBe('private, no-store');
    const runbook = await get('/markdown?path=runbook');
    expect(runbook.status).toBe(404);
    expect(runbook.body).not.toContain(SECRET_TITLES[1]);
    for (const file of ['/llms.txt', '/llms-full.txt']) {
      const document = await get(file);
      expect(document.status, file).toBe(200);
      expect(document.body, file).toContain(SECRET_TITLES[0]);
      expect(document.body, file).not.toContain(SECRET_TITLES[1]);
      expect(document.cache, file).toBe('private, no-store');
    }
    // A site-wide reader of the same site still gets both pages.
    const everyone = await db.prisma.audience.findFirstOrThrow({ where: { projectId: site.projectId, name: 'Everyone' } });
    const wide = await activeReader(site.projectId, everyone.id);
    const full = await app.request(`/api/public/sites/${site.projectId}/llms-full.txt`, {
      headers: { cookie: `${cookieName(site.projectId)}=${wide.token}` },
    });
    const fullBody = await full.text();
    for (const title of SECRET_TITLES) expect(fullBody).toContain(title);
  });

  it('does not tell an anonymous visitor which pages exist on a private site', async () => {
    await setMode('READERS');
    const existing = await request(`/api/public/sites/${site.projectId}/page?path=guide`, 'anonymous');
    const missing = await request(`/api/public/sites/${site.projectId}/page?path=no-such-page`, 'anonymous');
    expect(existing.status).toBe(missing.status);
    expect(await existing.json()).toEqual(await missing.json());
  });
});
