import { randomUUID } from 'node:crypto';
import type { StoredApiChanges } from '@nibleaf/shared/openapi-changes';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@nibleaf/bullmq', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@nibleaf/bullmq')>()),
  createJob: vi.fn(async () => undefined),
}));

/** Outdated API mentions against PostgreSQL. Fixtures are synthetic, and cleanup
 * is restricted to the organization this suite creates. */
describe.skipIf(process.env.OPENAPI_MENTIONS_POSTGRES !== '1')('outdated API mentions in PostgreSQL', () => {
  let db: typeof import('@nibleaf/database');
  let openapi: typeof import('./openapi');
  let mentions: typeof import('./openapi-mentions');
  let deployments: typeof import('./deployments');
  const organizationId = `mentions-${randomUUID()}`;

  beforeAll(async () => {
    db = await import('@nibleaf/database');
    openapi = await import('./openapi');
    mentions = await import('./openapi-mentions');
    deployments = await import('./deployments');
    await db.prisma.organization.create({ data: { id: organizationId, name: 'Mentions', slug: organizationId } });
  }, 120_000);

  afterAll(async () => {
    if (!db) return;
    try {
      await db.prisma.project.deleteMany({ where: { organizationId } });
      await db.prisma.organization.deleteMany({ where: { id: organizationId } });
    } finally {
      await db.prisma.$disconnect();
    }
  });

  /** A site with one English and one Arabic page that mention `charge_id`. */
  const site = async () => {
    const id = `mentions-${randomUUID()}`;
    const project = await db.prisma.project.create({ data: { organizationId, name: id, slug: id } });
    const branch = await db.prisma.branch.create({ data: { projectId: project.id, name: 'main', isDefault: true } });
    const pages: string[] = [];
    for (const [code, direction, content] of [
      ['en', 'LTR', 'Send `charge_id`.'],
      ['ar', 'RTL', 'أرسل الـcharge_id مع الطلب'],
    ] as const) {
      const language = await db.prisma.language.create({ data: { projectId: project.id, code, label: code, direction, isDefault: code === 'en' } });
      const page = await db.prisma.page.create({
        data: { projectId: project.id, branchId: branch.id, languageId: language.id, title: code, slug: 'charges', path: 'charges', content },
      });
      pages.push(page.id);
    }
    return { id: project.id, pages };
  };
  const save = (projectId: string, properties: string[]) =>
    openapi.upsertOpenApiDocument(organizationId, projectId, {
      title: 'API',
      path: 'api-reference',
      source: {
        type: 'upload',
        content: JSON.stringify({
          openapi: '3.1.0',
          info: { title: 'API', version: '1' },
          paths: {},
          components: {
            schemas: { Charge: { type: 'object', properties: Object.fromEntries(properties.map((name) => [name, { type: 'string' }])) } },
          },
        }),
      },
    });
  const changes = async (projectId: string) =>
    ((await db.prisma.openApiDocument.findUniqueOrThrow({ where: { projectId } })).changes as unknown as StoredApiChanges | null)?.changes ?? [];
  const found = async (projectId: string) => {
    const pending = await deployments.getPendingChanges(projectId);
    return { ...pending, mentions: pending.checks.filter(({ code }) => code === 'api-mention') };
  };

  it('lists both languages, hides a marked mention for the site, and shows it again', async () => {
    const { id, pages } = await site();
    await save(id, ['charge_id']);
    expect((await found(id)).mentions).toEqual([]);
    await save(id, []);
    const before = await found(id);
    expect(before.mentions.map(({ pageId }) => pageId).sort()).toEqual([...pages].sort());

    const [change] = await changes(id);
    const item = { pageId: pages[0] as string, changeKey: change?.key as string };
    expect(await mentions.dismissMentions(organizationId, id, [item])).toEqual({ count: 1 });
    expect(await mentions.dismissMentions(organizationId, id, [item])).toEqual({ count: 0 });
    const marked = await found(id);
    expect(marked.mentions.map(({ pageId }) => pageId)).toEqual([pages[1]]);
    expect(marked.intentionalApiMentions.map(({ pageId }) => pageId)).toEqual([pages[0]]);
    // Neither the list nor a mark is part of what gets published.
    expect(marked.reviewedStateHash).toBe(before.reviewedStateHash);
    expect(JSON.stringify(await deployments.getCurrentSnapshot(id))).not.toContain(item.changeKey);

    expect(await mentions.restoreMentions(organizationId, id, [item])).toEqual({ count: 1 });
    expect((await found(id)).mentions).toHaveLength(2);
  });

  it("removes one mark and keeps the rest of the team's", async () => {
    const { id, pages } = await site();
    await save(id, ['charge_id']);
    await save(id, []);
    const changeKey = (await changes(id))[0]?.key as string;
    const items = pages.map((pageId) => ({ pageId, changeKey }));
    await mentions.dismissMentions(organizationId, id, items);
    expect(await mentions.restoreMentions(organizationId, id, items.slice(0, 1))).toEqual({ count: 1 });
    const after = await found(id);
    expect(after.mentions.map(({ pageId }) => pageId)).toEqual([pages[0]]);
    expect(after.intentionalApiMentions.map(({ pageId }) => pageId)).toEqual([pages[1]]);
  });

  it("refuses another site's page or change, and restores only its own", async () => {
    const [mine, theirs] = [await site(), await site()];
    for (const { id } of [mine, theirs]) {
      await save(id, ['charge_id', ...(id === mine.id ? [] : ['order_id'])]);
      await save(id, []);
    }
    const shared = (await changes(mine.id))[0]?.key as string;
    const foreign = (await changes(theirs.id)).find(({ name }) => name === 'order_id')?.key as string;
    await expect(mentions.dismissMentions(organizationId, mine.id, [{ pageId: theirs.pages[0] as string, changeKey: shared }])).rejects.toThrow(
      'out of date',
    );
    await expect(mentions.dismissMentions(organizationId, mine.id, [{ pageId: mine.pages[0] as string, changeKey: foreign }])).rejects.toThrow(
      'out of date',
    );
    await expect(
      mentions.dismissMentions('another-organization', mine.id, [{ pageId: mine.pages[0] as string, changeKey: shared }]),
    ).rejects.toThrow();

    await mentions.dismissMentions(organizationId, theirs.id, [{ pageId: theirs.pages[0] as string, changeKey: shared }]);
    const item = { pageId: theirs.pages[0] as string, changeKey: shared };
    expect(await mentions.restoreMentions(organizationId, mine.id, [item])).toEqual({ count: 0 });
    expect((await found(theirs.id)).intentionalApiMentions).toHaveLength(1);
  });

  it('forgets a mark once the name is back', async () => {
    const { id, pages } = await site();
    await save(id, ['charge_id']);
    await save(id, []);
    await mentions.dismissMentions(organizationId, id, [{ pageId: pages[0] as string, changeKey: (await changes(id))[0]?.key as string }]);
    await save(id, ['charge_id']);
    await save(id, []);
    expect((await found(id)).mentions).toHaveLength(2);
  });

  it('loses no removal when two saves run at once', async () => {
    const { id } = await site();
    await save(id, ['charge_id', 'order_id', 'keep_id']);
    await Promise.all([save(id, ['order_id', 'keep_id']), save(id, ['charge_id', 'keep_id'])]);
    await save(id, ['keep_id']);
    expect((await changes(id)).map(({ name }) => name).sort()).toEqual(['charge_id', 'order_id']);
  });
});
