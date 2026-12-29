import { randomUUID } from 'node:crypto';
import type { Prisma } from '@nibleaf/database';
import { Hono } from 'hono';
import { contextStorage } from 'hono/context-storage';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { HonoEnv } from '@/lib/hono/context';

/**
 * A GitBook page that only some visitors may see, from the import to a reader
 * who is not signed in, on a migrated PostgreSQL database. GitHub's answers are
 * replaced. The import, the draft snapshot a publish freezes and the public
 * routes are the real ones; the worker that stores the snapshot is not run.
 */
vi.mock('@nibleaf/bullmq', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@nibleaf/bullmq')>()),
  createJob: vi.fn(async () => undefined),
}));
const repository = vi.hoisted(
  () =>
    new Map([
      [
        'SUMMARY.md',
        '* [Home](README.md)\n* [Rollout](rollout.md)\n  * [Rollout keys](rollout/keys.md)\n* [Quiet](quiet.md)\n* [Robots](robots.md)\n* [Open](open.md)\n* [Notice](notice.md)\n* [Broken](broken.md)\n',
      ],
      ['README.md', '# Home\n\nWelcome.\n'],
      ['rollout.md', '---\nif: visitor.claims.beta == true\n---\n# Marmalade rollout\n\nMarmalade ships to beta customers first.\n'],
      ['rollout/keys.md', '# Marmalade keys\n\nMarmalade keys are listed here.\n'],
      ['quiet.md', '---\nnoIndex: true\n---\n# Marmalade quiet\n\nMarmalade can be opened, not found.\n'],
      ['robots.md', '---\nnoRobotsIndex: true\n---\n# Marmalade robots\n\nMarmalade can be opened, not found.\n'],
      [
        'notice.md',
        '# Notice\n\nBefore the include.\n\n{% include "rollout.md" %}\n\n{% include ".gitbook/includes/part.md" %}\n\n{% include "broken.md" %}\n',
      ],
      ['broken.md', '---\n? if\n: visitor.claims.staff\nbroken: [\n---\nMarmalade behind settings that cannot be read.\n'],
      ['.gitbook/includes/part.md', 'Shared text.\n\n{% include "../../rollout/keys.md" %}\n'],
      ['open.md', '# Open\n\nMarmalade is mentioned in public here.\n'],
    ]),
);
vi.mock('./github', () => ({
  getGitHubDefaultBranch: async () => 'main',
  getGitHubSnapshot: async () => ({ revision: 'a'.repeat(40), files: [...repository.keys()].map((path) => ({ path, type: 'blob' })) }),
  getGitHubTextFile: async (_owner: string, _name: string, _revision: string, path: string) => repository.get(path) ?? null,
  githubRawUrl: (_owner: string, _name: string, _revision: string, path: string) => `https://raw.githubusercontent.com/acme/docs/main/${path}`,
}));

describe.skipIf(process.env.GITBOOK_REHEARSAL !== '1')('a restricted GitBook page after import and publish', () => {
  let db: typeof import('@nibleaf/database');
  let app: Hono<HonoEnv>;
  let projectId = '';
  let organizationId = '';

  beforeAll(async () => {
    db = await import('@nibleaf/database');
    const { gitbookImporter } = await import('./gitbook');
    const { getCurrentSnapshot } = await import('../deployments');
    const { errorMiddleware } = await import('@/errors/handler');
    app = new Hono<HonoEnv>();
    app.use(contextStorage());
    app.route('/api/public/sites', (await import('@/modules/public/sites/handlers')).default);
    app.onError((error, ctx) => errorMiddleware({ isDevelopment: false })(error, ctx));

    const slug = `restricted-${randomUUID()}`;
    organizationId = (await db.prisma.organization.create({ data: { name: 'Synthetic restricted import' } })).id;
    projectId = (await db.prisma.project.create({ data: { organizationId, name: 'Synthetic restricted import', slug } })).id;
    await db.prisma.branch.create({ data: { projectId, name: 'main', isDefault: true } });
    await db.prisma.language.create({ data: { projectId, code: 'en', label: 'English', isDefault: true } });

    const summary = await gitbookImporter.run({ organizationId, projectId, input: { repo: 'acme/docs' } });
    expect(summary.imported).toBe(8);
    const snapshot = await getCurrentSnapshot(projectId);
    await db.prisma.deployment.create({
      data: {
        projectId,
        version: 1,
        status: 'READY',
        completedAt: new Date(),
        pagesCount: snapshot.pages.length,
        snapshot: snapshot as unknown as Prisma.InputJsonValue,
      },
    });
  }, 180_000);

  afterAll(async () => {
    if (!db) return;
    if (organizationId) {
      await db.prisma.project.deleteMany({ where: { organizationId } });
      await db.prisma.organization.deleteMany({ where: { id: organizationId } });
    }
    await db.prisma.$disconnect();
  });

  const get = async (path: string) => {
    const response = await app.request(`/api/public/sites/${projectId}${path}`, { headers: { 'user-agent': 'Mozilla/5.0 (reader)' } });
    return { status: response.status, body: await response.text() };
  };

  it('does not open for a reader who is not signed in, and neither does a page under it', async () => {
    expect((await get('/page?path=open')).status).toBe(200);
    for (const path of ['rollout', 'rollout/keys', 'broken']) {
      for (const surface of ['page', 'markdown']) {
        const { status, body } = await get(`/${surface}?path=${encodeURIComponent(path)}`);
        expect(status, `${surface} ${path}`).toBe(404);
        expect(body).not.toContain('Marmalade');
      }
    }
  });

  it('is not in the text of a public page that includes it', async () => {
    for (const surface of ['page', 'markdown']) {
      const { status, body } = await get(`/${surface}?path=notice`);
      expect(status, surface).toBe(200);
      expect(body, surface).toContain('Before the include.');
      expect(body, surface).toContain('Shared text.');
      expect(body, surface).not.toContain('Marmalade');
    }
  });

  it('is not in search, the navigation, the sitemap or the files for AI tools', async () => {
    const search = await get('/search?q=marmalade');
    expect(search.status).toBe(200);
    const { data } = JSON.parse(search.body) as { data: { hits: Array<{ path: string }> } };
    expect(data.hits.map(({ path }) => path)).toEqual(['open']);
    for (const surface of ['', '/sitemap.xml', '/llms.txt', '/llms-full.txt']) {
      const { status, body } = await get(surface);
      expect(status, surface).toBe(200);
      expect(body, surface).toContain('open');
      expect(body, surface).not.toContain('rollout');
    }
  });

  it('opens a page that GitBook only kept out of search, and keeps it out of what search engines and AI tools read', async () => {
    for (const path of ['quiet', 'robots']) {
      const { status, body } = await get(`/page?path=${path}`);
      expect(status).toBe(200);
      expect((JSON.parse(body) as { data: { page: { config: unknown } } }).data.page.config).toMatchObject({ seo: { noindex: true } });
      for (const surface of ['/sitemap.xml', '/llms.txt', '/llms-full.txt']) expect((await get(surface)).body).not.toContain(`/${path}`);
    }
  });
});
