import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * The two rules only a database can prove: the limit under concurrent saves, and
 * one row per question. Run with READER_CHECKS_POSTGRES=1 and POSTGRES_URL
 * pointing at a migrated database. Every fixture is synthetic, and cleanup is
 * restricted to the organizations this suite created.
 */
describe.skipIf(process.env.READER_CHECKS_POSTGRES !== '1')('saved search questions on PostgreSQL', () => {
  let db: typeof import('@nibleaf/database');
  let checks: typeof import('./reader-checks');
  const organizations: string[] = [];

  beforeAll(async () => {
    db = await import('@nibleaf/database');
    checks = await import('./reader-checks');
  }, 120_000);
  afterAll(async () => {
    if (!db) return;
    try {
      await db.prisma.project.deleteMany({ where: { organizationId: { in: organizations } } });
      await db.prisma.organization.deleteMany({ where: { id: { in: organizations } } });
    } finally {
      await db.prisma.$disconnect();
    }
  }, 60_000);

  /** A site in English and Arabic with one page and `saved` questions. */
  const fixture = async (saved = 0) => {
    const id = `reader-checks-${randomUUID()}`;
    const organization = await db.prisma.organization.create({ data: { name: 'Synthetic reader checks' } });
    organizations.push(organization.id);
    await db.prisma.project.create({ data: { id, organizationId: organization.id, name: 'Synthetic reader checks', slug: id } });
    const branch = await db.prisma.branch.create({ data: { projectId: id, name: 'main', isDefault: true } });
    const language = await db.prisma.language.create({ data: { projectId: id, code: 'en', label: 'English', isDefault: true } });
    await db.prisma.language.create({ data: { projectId: id, code: 'ar', label: 'العربية', direction: 'RTL', position: 1 } });
    const page = await db.prisma.page.create({
      data: { projectId: id, branchId: branch.id, languageId: language.id, title: 'Export', slug: 'export', path: 'export' },
    });
    const targets = [{ pageId: page.id }];
    await db.prisma.readerCheck.createMany({
      data: Array.from({ length: saved }, (_, index) => ({ projectId: id, question: `Question ${index}`, languageCode: 'en', targets })),
    });
    const body = (question: string, languageCode = 'en') => ({ question, languageCode, targets });
    return { id, body, count: () => db.prisma.readerCheck.count({ where: { projectId: id } }) };
  };
  const refused = (reason: string) => ({ status: 'rejected', reason: { code: 'database:conflict', details: { reason } } });

  it('saves exactly one of several questions sent at once when one place is left', async () => {
    const site = await fixture(49);
    const settled = await Promise.allSettled(['a', 'b', 'c', 'd'].map((question) => checks.createReaderCheck(site.id, site.body(question))));
    const failures = settled.filter((outcome) => outcome.status === 'rejected');
    expect(failures).toHaveLength(3);
    for (const failure of failures) expect(failure).toMatchObject(refused('reader_check_limit'));
    expect(await site.count()).toBe(50);
  }, 60_000);

  it('saves a question once per site and language, however it is sent', async () => {
    const site = await fixture();
    const settled = await Promise.allSettled([1, 2].map(() => checks.createReaderCheck(site.id, site.body('How do I export?'))));
    expect(settled.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(settled.find((outcome) => outcome.status === 'rejected')).toMatchObject(refused('reader_check_duplicate'));

    // Another language, and another site, can ask the same thing.
    await checks.createReaderCheck(site.id, site.body('How do I export?', 'ar'));
    const other = await fixture();
    await checks.createReaderCheck(other.id, other.body('How do I export?'));
    expect(await site.count()).toBe(2);

    const second = await checks.createReaderCheck(site.id, site.body('How do I import?'));
    await expect(checks.updateReaderCheck(site.id, second.id, { question: 'How do I export?' })).rejects.toMatchObject(
      refused('reader_check_duplicate').reason,
    );
  }, 60_000);
});
