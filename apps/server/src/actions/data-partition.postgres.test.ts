import { createHmac, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const effects = vi.hoisted(() => ({ eraseAnalytics: vi.fn(), eraseUsage: vi.fn(), eraseAi: vi.fn(), queue: vi.fn() }));
vi.mock('@nibleaf/bullmq', async (original) => ({
  ...(await original<typeof import('@nibleaf/bullmq')>()),
  createJob: effects.queue,
  getJob: async () => null,
  removeJob: vi.fn(),
}));
vi.mock('@nibleaf/clickhouse', async (original) => ({
  ...(await original<typeof import('@nibleaf/clickhouse')>()),
  deleteProjectAnalytics: effects.eraseAnalytics,
  deleteProjectUsage: effects.eraseUsage,
  deleteProjectAiConversations: effects.eraseAi,
}));

const DETECTION = `WITH sole AS (
  SELECT o.id AS org_id, o.name AS org_name, legacy_metadata_json(o.metadata) AS mirror, min(p.id) AS site_id
  FROM organization o JOIN project p ON p."organizationId" = o.id
  GROUP BY o.id HAVING count(*) = 1
), gone AS (
  SELECT "organizationId" AS org_id, "projectId" AS site_id, max("createdAt") AS last_seen FROM notification
  WHERE "organizationId" IS NOT NULL AND "projectId" IS NOT NULL GROUP BY 1, 2
  UNION
  SELECT "billingOrganizationId", "projectId", NULL::timestamp FROM usage_provider_checkpoint
  WHERE "billingOrganizationId" IS NOT NULL AND "projectId" IS NOT NULL
)
SELECT s.org_id, s.org_name, s.site_id, p.name AS site_name, p."createdAt" AS site_created_at,
  g.settings ->> 'repo' AS repo_now, g.settings ->> 'branch' AS branch_now,
  c.repository AS connected_repo,
  count(DISTINCT gone.site_id) AS deleted_or_moved_sites, max(gone.last_seen) AS other_site_last_seen
FROM sole s
JOIN project p ON p.id = s.site_id
JOIN gone ON gone.org_id = s.org_id AND gone.site_id <> s.site_id
JOIN project_git_settings g ON g."projectId" = s.site_id
LEFT JOIN project_legacy_settings l ON l."projectId" = s.site_id
LEFT JOIN git_connection c ON c."projectId" = s.site_id
WHERE s.mirror IS NOT NULL
  AND g.settings - 'webhookSecret' = COALESCE(s.mirror -> 'git', '{}'::jsonb) - 'webhookSecret'
  AND COALESCE(l.metadata, '{}'::jsonb) = s.mirror - ARRAY['plan','notifications','entitlements','git']
  AND (g.settings <> '{}'::jsonb OR COALESCE(l.metadata, '{}'::jsonb) <> '{}'::jsonb)
GROUP BY s.org_id, s.org_name, s.site_id, p.name, p."createdAt", g.settings, c.repository
ORDER BY other_site_last_seen DESC NULLS LAST`;

// The relational boundary is real. Queue/ClickHouse calls are captured so this
// suite never contacts another team's services. All rows/schemas are synthetic.
describe.skipIf(process.env.DATA_PARTITION_INTEGRATION !== '1')('website data partitions on PostgreSQL', () => {
  let db: typeof import('@nibleaf/database');
  let erasure: typeof import('@nibleaf/auth/tenant-erasure');
  let account: typeof import('@nibleaf/auth/account-deletion');
  let git: typeof import('./git-webhook-secret');
  let signatures: typeof import('./git-webhook');
  const orgIds: string[] = [];
  const userIds: string[] = [];

  beforeAll(async () => {
    db = await import('@nibleaf/database');
    erasure = await import('@nibleaf/auth/tenant-erasure');
    account = await import('@nibleaf/auth/account-deletion');
    git = await import('./git-webhook-secret');
    signatures = await import('./git-webhook');
  }, 120_000);
  afterAll(async () => {
    if (!db) return;
    await db.prisma.project.deleteMany({ where: { organizationId: { in: orgIds } } });
    await db.prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
    await db.prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await db.prisma.$disconnect();
  });

  const org = async () => {
    const id = `partition-${randomUUID()}`;
    const row = await db.prisma.organization.create({ data: { name: id, slug: id } });
    orgIds.push(row.id);
    return row;
  };
  const site = async (organizationId: string) => {
    const id = `site-${randomUUID()}`;
    return db.prisma.project.create({
      data: {
        organizationId,
        name: id,
        slug: id,
        gitSettings: { create: { settings: { repo: id } } },
        gitWebhookSecret: { create: { secret: `secret-${id}` } },
        legacySettings: { create: { metadata: { integrations: { website: id }, unclassified: id } } },
      },
    });
  };
  const seedUsage = async (project: { id: string; dataTenantId: string }) => {
    const event = {
      eventId: randomUUID(),
      schemaVersion: 1 as const,
      occurredAt: new Date().toISOString(),
      receivedAt: new Date().toISOString(),
      tenantId: project.dataTenantId,
      projectId: project.id,
      meterKey: 'search_query' as const,
      quantity: '1',
      kind: 'usage' as const,
      correctionOfEventId: null,
      source: 'worker' as const,
    };
    const id = randomUUID();
    await db.markUsageStoragePending({ id, partitionId: project.dataTenantId, projectId: project.id, events: [event] });
    await db.markUsageStorageDrained(id, project.dataTenantId);
    return id;
  };

  it('rehearses the expand migration over old rows without changing legacy values', async () => {
    const requireDb = createRequire(import.meta.resolve('@nibleaf/database'));
    const requireAdapter = createRequire(requireDb.resolve('@prisma/adapter-pg'));
    interface Client {
      connect(): Promise<void>;
      end(): Promise<void>;
      query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
    }
    const { Client: PgClient } = requireAdapter('pg') as { Client: new (config: { connectionString: string }) => Client };
    const client = new PgClient({ connectionString: process.env.POSTGRES_URL ?? '' });
    const schema = `partition_rehearsal_${randomUUID().replaceAll('-', '')}`;
    const migrations = fileURLToPath(new URL('../../../../packages/database/prisma/migrations/', import.meta.url));
    const migration = '20261110130000_website_data_partition';
    const metadata = {
      plan: 'pro',
      notifications: { a: false },
      entitlements: {},
      git: { repo: 'old/repo', webhookSecret: 'fallback-exact-secret', lastSyncAt: 'unchanged' },
      integrations: { token: 'fictional' },
      unknown: { keep: ['exact', 2] },
    };
    await client.connect();
    try {
      await client.query(`CREATE SCHEMA "${schema}"; SET search_path TO "${schema}", public`);
      for (const entry of readdirSync(migrations)
        .filter((name) => name < migration)
        .sort()) {
        if (!/^\d/u.test(entry)) continue;
        await client.query(readFileSync(`${migrations}/${entry}/migration.sql`, 'utf8'));
      }
      await client.query(`INSERT INTO organization (id,name,slug,metadata) VALUES ('old-org','Old','old-org',$1)`, [JSON.stringify(metadata)]);
      await client.query(`INSERT INTO project (id,"organizationId",name,slug,"updatedAt") VALUES ('old-site','old-org','Old','old-site',now())`);
      await client.query(
        `INSERT INTO organization_git_webhook_secret ("organizationId",secret,"updatedAt") VALUES ('old-org','stored-exact-secret',now())`,
      );
      await client.query(`INSERT INTO usage_storage_marker ("organizationId") VALUES ('old-org')`);
      await client.query(
        `INSERT INTO usage_ingest_checkpoint (id,"organizationId","projectId","firstOccurredAt","lastOccurredAt",events,"payloadDigest","updatedAt") VALUES ('receipt','old-org','old-site',now(),now(),'[]','digest',now())`,
      );
      await client.query(readFileSync(`${migrations}/${migration}/migration.sql`, 'utf8'));
      const one = async (sql: string) => (await client.query(sql)).rows[0];
      expect(await one(`SELECT "dataTenantId" FROM project WHERE id='old-site'`)).toEqual({ dataTenantId: 'old-org' });
      expect(await one(`SELECT settings FROM project_git_settings WHERE "projectId"='old-site'`)).toEqual({
        settings: { repo: 'old/repo', lastSyncAt: 'unchanged' },
      });
      expect(await one(`SELECT secret FROM project_git_webhook_secret WHERE "projectId"='old-site'`)).toEqual({ secret: 'stored-exact-secret' });
      expect(await one(`SELECT metadata FROM project_legacy_settings WHERE "projectId"='old-site'`)).toEqual({
        metadata: { integrations: metadata.integrations, unknown: metadata.unknown },
      });
      expect(await one(`SELECT metadata FROM organization WHERE id='old-org'`)).toEqual({ metadata: JSON.stringify(metadata) });
      expect(await one(`SELECT "partitionId","projectId","organizationId" FROM usage_storage_marker`)).toEqual({
        partitionId: 'old-org',
        projectId: 'old-site',
        organizationId: 'old-org',
      });
      expect(await one(`SELECT "partitionId","projectId","organizationId" FROM usage_ingest_checkpoint`)).toEqual({
        partitionId: 'old-org',
        projectId: 'old-site',
        organizationId: 'old-org',
      });
      await expect(client.query(`UPDATE project SET "dataTenantId"='changed' WHERE id='old-site'`)).rejects.toThrow('immutable');
      // An old image can still insert without the new columns.
      await client.query(`INSERT INTO organization(id,name,slug) VALUES ('old-insert','Old image','old-insert')`);
      await client.query(
        `INSERT INTO project(id,"organizationId",name,slug,"updatedAt") VALUES ('old-insert-site','old-insert','Old image','old-insert-site',now())`,
      );
      await client.query(`INSERT INTO usage_storage_marker("organizationId") VALUES ('old-insert')`);
      expect(await one(`SELECT "partitionId","projectId" FROM usage_storage_marker WHERE "organizationId"='old-insert'`)).toEqual({
        partitionId: 'old-insert',
        projectId: 'old-insert-site',
      });
    } finally {
      await client.query('ROLLBACK');
      await client.query(`SET search_path TO public; DROP SCHEMA "${schema}" CASCADE`);
      await client.end();
    }
  }, 120_000);

  it('rejects partition mutation and keeps receipts/settings/signatures after an org move and source deletion', async () => {
    const source = await org();
    const destination = await org();
    const project = await site(source.id);
    const receipt = await seedUsage(project);
    const before = await db.prisma.projectGitSettings.findUnique({ where: { projectId: project.id } });
    const secret = await git.getGitWebhookSecret(project.id);
    await expect(db.prisma.project.update({ where: { id: project.id }, data: { dataTenantId: 'changed' } })).rejects.toThrow();
    await db.prisma.project.update({ where: { id: project.id }, data: { organizationId: destination.id } });
    await db.prisma.organization.delete({ where: { id: source.id } });
    expect(await db.prisma.usageIngestCheckpoint.findUnique({ where: { id: receipt } })).toMatchObject({
      partitionId: project.dataTenantId,
      projectId: project.id,
    });
    expect(await db.prisma.usageStorageMarker.findUnique({ where: { partitionId: project.dataTenantId } })).toMatchObject({ projectId: project.id });
    expect(await db.prisma.projectGitSettings.findUnique({ where: { projectId: project.id } })).toEqual(before);
    const body = '{"ref":"refs/heads/main"}';
    const signature = `sha256=${createHmac('sha256', secret ?? '')
      .update(body)
      .digest('hex')}`;
    expect(signatures.verifyGitHubSignature(body, signature, (await git.getGitWebhookSecret(project.id)) ?? '')).toBe(true);
  });

  it('dual-writes website settings and returns only that website configuration', async () => {
    const workspace = await import('./workspace');
    const organization = await org();
    const a = await site(organization.id);
    const b = await site(organization.id);
    const beforeSibling = await db.prisma.projectGitSettings.findUnique({ where: { projectId: b.id } });
    const secret = await git.getGitWebhookSecret(a.id);
    await workspace.updateWorkspaceSettings(
      organization.id,
      'website-settings-only-actor',
      { git: { provider: 'github', repo: 'synthetic/updated' }, integrations: { website: a.id } },
      a.id,
    );
    expect(await db.prisma.projectGitSettings.findUnique({ where: { projectId: a.id } })).toMatchObject({ settings: { repo: 'synthetic/updated' } });
    expect(await db.prisma.projectGitSettings.findUnique({ where: { projectId: b.id } })).toEqual(beforeSibling);
    expect(await git.getGitWebhookSecret(a.id)).toBe(secret);
    const mirror = JSON.parse((await db.prisma.organization.findUniqueOrThrow({ where: { id: organization.id } })).metadata ?? '{}');
    expect(mirror.git.repo).toBe('synthetic/updated');
    expect(mirror.integrations).toEqual({ website: a.id });
    const dto = await workspace.getScopedWorkspaceSettings(organization.id, 'admin', a.id);
    expect(dto.git.repo).toBe('synthetic/updated');
    expect(dto).not.toHaveProperty('unclassified');
    expect(dto.integrations).toEqual({ website: a.id });
    expect((await workspace.getScopedWorkspaceSettings(organization.id, 'viewer', b.id)).git.repo).toBe(b.slug);
  });

  it('records provider source partition and billing owner without changing accepted receipts', async () => {
    const source = await org();
    const destination = await org();
    const project = await site(source.id);
    await db.prisma.project.update({ where: { id: project.id }, data: { organizationId: destination.id } });
    const record = {
      tenantId: project.dataTenantId,
      projectId: project.id,
      meterKey: 'search_query' as const,
      periodStart: '2026-10-01T00:00:00Z',
      periodEndExclusive: '2026-11-01T00:00:00Z',
      quantity: '7',
      reconciliationId: randomUUID(),
    };
    try {
      const checkpoint = await db.markUsageProviderAttempt('synthetic', record);
      expect(checkpoint).toMatchObject({ organizationId: project.dataTenantId, projectId: project.id, billingOrganizationId: destination.id });
      await db.prisma.usageProviderCheckpoint.update({ where: { id: checkpoint.id }, data: { status: 'accepted', acceptedAt: new Date() } });
      await db.prisma.project.update({ where: { id: project.id }, data: { organizationId: source.id } });
      expect(await db.markUsageProviderAttempt('synthetic', record)).toMatchObject({
        status: 'accepted',
        billingOrganizationId: destination.id,
        organizationId: project.dataTenantId,
      });
    } finally {
      await db.prisma.usageProviderCheckpoint.deleteMany({ where: { reconciliationId: record.reconciliationId } });
    }
  });

  it('erases one website without touching its sibling partition, fence, settings or secret', async () => {
    const organization = await org();
    const first = await site(organization.id);
    const sibling = await site(organization.id);
    await seedUsage(first);
    await seedUsage(sibling);
    const marker = await db.prisma.usageStorageMarker.findUnique({ where: { partitionId: sibling.dataTenantId } });
    const settings = await db.prisma.projectGitSettings.findUnique({ where: { projectId: sibling.id } });
    const secret = await git.getGitWebhookSecret(sibling.id);
    effects.eraseUsage.mockClear();
    await erasure.eraseProject(first.id);
    expect(effects.eraseUsage).toHaveBeenCalledExactlyOnceWith(first.dataTenantId, first.id);
    expect(await db.prisma.project.findUnique({ where: { id: first.id } })).toBeNull();
    expect(await db.prisma.organization.findUnique({ where: { id: organization.id } })).not.toBeNull();
    expect(await db.prisma.usageStorageMarker.findUnique({ where: { partitionId: sibling.dataTenantId } })).toEqual(marker);
    expect(await db.prisma.projectGitSettings.findUnique({ where: { projectId: sibling.id } })).toEqual(settings);
    expect(await git.getGitWebhookSecret(sibling.id)).toBe(secret);
    expect(await db.markAnalyticsStoragePending(sibling.dataTenantId, sibling.id)).toEqual({ accepted: true });
  });

  // The legacy_org_settings trigger copies organization.metadata into the only
  // website of an organization on every metadata update (#1022).
  describe('a website keeps its own settings when its organization goes from two websites to one', () => {
    const ownerOf = async (organizationId: string) => {
      const user = await db.prisma.user.create({ data: { name: 'Synthetic owner', email: `partition-${randomUUID()}@nibleaf.test` } });
      userIds.push(user.id);
      await db.prisma.member.create({ data: { userId: user.id, organizationId, role: 'owner', orgRole: 'owner' } });
      return user.id;
    };
    const own = async (projectId: string) => ({
      git: (await db.prisma.projectGitSettings.findUnique({ where: { projectId } }))?.settings ?? {},
      legacy: (await db.prisma.projectLegacySettings.findUnique({ where: { projectId } }))?.metadata ?? {},
      secret: await git.getGitWebhookSecret(projectId),
    });
    const mirror = async (organizationId: string) => {
      const row = await db.prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, include: { gitWebhookSecret: true } });
      return { metadata: JSON.parse(row.metadata ?? '{}') as Record<string, unknown>, secret: row.gitWebhookSecret?.secret ?? null };
    };
    /** The website that saves last owns the mirror: its repository, integrations and webhook secret. */
    const saveLast = async (organizationId: string, actorId: string, projectId: string) => {
      const workspace = await import('./workspace');
      await workspace.updateWorkspaceSettings(
        organizationId,
        actorId,
        { git: { provider: 'github', repo: `synthetic/${projectId}`, branch: 'last' }, integrations: { website: projectId } },
        projectId,
      );
      await git.rotateGitWebhookSecret(projectId);
    };
    const editOrganization = async (organizationId: string, actorId: string) => {
      const organizations = await import('./organizations');
      await organizations.updateOrganization(organizationId, actorId, { sendInvitationEmails: false });
    };

    it('after the other website is deleted', async () => {
      const organization = await org();
      const owner = await ownerOf(organization.id);
      const a = await site(organization.id);
      const b = await site(organization.id);
      await saveLast(organization.id, owner, b.id);
      const before = await own(a.id);
      await erasure.eraseProject(b.id);
      await editOrganization(organization.id, owner);
      expect(await own(a.id)).toEqual(before);
      // The mirror an older build would read and write is the remaining website's too.
      const after = await mirror(organization.id);
      expect(after.metadata).toEqual({ ...(before.legacy as object), git: before.git, notifications: { member_invited: false } });
      expect(after.secret).toBe(before.secret);
    });

    // Temporary: proves the operator query of the pull request on real damage.
    it('DETECTION QUERY lists the damaged website', async () => {
      const organization = await org();
      const owner = await ownerOf(organization.id);
      const a = await site(organization.id);
      const b = await site(organization.id);
      await saveLast(organization.id, owner, b.id);
      await db.prisma.notification.create({ data: { userId: owner, organizationId: organization.id, projectId: b.id, type: 'x', title: 'x' } });
      await erasure.eraseProject(b.id);
      await editOrganization(organization.id, owner);
      const healthy = await org();
      const fine = await site(healthy.id);
      const rows = await db.prisma.$queryRawUnsafe<Array<{ site_id: string }>>(DETECTION);
      console.log('DETECTION ROWS', JSON.stringify(rows, (_key, value) => (typeof value === 'bigint' ? Number(value) : value)));
      expect(rows.map((row) => row.site_id)).toContain(a.id);
      expect(rows.map((row) => row.site_id)).not.toContain(fine.id);
    });

    it('after two of three websites are deleted, with nothing of a deleted website left in between', async () => {
      const organization = await org();
      const owner = await ownerOf(organization.id);
      const a = await site(organization.id);
      const b = await site(organization.id);
      const c = await site(organization.id);
      await db.prisma.organization.update({ where: { id: organization.id }, data: { metadata: JSON.stringify({ plan: 'pro' }) } });
      await saveLast(organization.id, owner, c.id);
      const before = await own(a.id);
      await erasure.eraseProject(c.id);
      expect(await mirror(organization.id)).toEqual({ metadata: { plan: 'pro' }, secret: null });
      await saveLast(organization.id, owner, b.id);
      await erasure.eraseProject(b.id);
      await editOrganization(organization.id, owner);
      expect(await own(a.id)).toEqual(before);
    });

    it('and a new website never inherits the settings of a deleted last one', async () => {
      const organization = await org();
      const owner = await ownerOf(organization.id);
      const last = await site(organization.id);
      await saveLast(organization.id, owner, last.id);
      await erasure.eraseProject(last.id);
      expect(await mirror(organization.id)).toEqual({ metadata: {}, secret: null });
      const id = `site-${randomUUID()}`;
      const next = await db.prisma.project.create({ data: { organizationId: organization.id, name: id, slug: id } });
      await editOrganization(organization.id, owner);
      expect(await own(next.id)).toEqual({ git: {}, legacy: {}, secret: null });
    });

    it('after the other website moves to another organization', async () => {
      const source = await org();
      const destination = await org();
      const owner = await ownerOf(source.id);
      const destinationOwner = await ownerOf(destination.id);
      const a = await site(source.id);
      const b = await site(source.id);
      await saveLast(source.id, owner, b.id);
      const before = { a: await own(a.id), b: await own(b.id) };
      // What org-merge does: only organizationId changes, both mirrors stay as they were.
      await db.prisma.organization.update({
        where: { id: destination.id },
        data: { metadata: JSON.stringify({ git: { repo: 'synthetic/stale' }, integrations: { website: 'stale' } }) },
      });
      await db.prisma.project.update({ where: { id: b.id }, data: { organizationId: destination.id } });
      await editOrganization(source.id, owner);
      await editOrganization(destination.id, destinationOwner);
      expect({ a: await own(a.id), b: await own(b.id) }).toEqual(before);
    });

    // A website deleted by a build without the fix leaves its mirror behind.
    it('when a stale mirror from an earlier build is still there and the workspace settings change', async () => {
      const workspace = await import('./workspace');
      const organization = await org();
      const owner = await ownerOf(organization.id);
      const a = await site(organization.id);
      const b = await site(organization.id);
      await db.prisma.projectLegacySettings.update({ where: { projectId: a.id }, data: { metadata: { unclassified: a.id } } });
      await db.prisma.organization.update({
        where: { id: organization.id },
        data: {
          metadata: JSON.stringify({ plan: 'pro', git: { repo: `synthetic/${b.id}`, webhookSecret: 'secret-of-b' }, integrations: { website: b.id } }),
        },
      });
      await db.prisma.project.delete({ where: { id: b.id } });
      const before = await own(a.id);
      // Its own save must not pull in keys only the deleted website had.
      await workspace.updateWorkspaceSettings(organization.id, owner, { git: { provider: 'github', repo: 'synthetic/own' } }, a.id);
      const saved = await own(a.id);
      expect(saved).toMatchObject({ git: { repo: 'synthetic/own' }, legacy: before.legacy, secret: before.secret });
      expect(saved.legacy).toEqual(before.legacy);
      await workspace.updateWorkspaceSettings(organization.id, owner, { notifications: { project_new: false } }, a.id);
      expect(await own(a.id)).toEqual(saved);
      expect((await mirror(organization.id)).metadata).toMatchObject({ plan: 'pro', notifications: { project_new: false } });
    });
  });

  it('erases every website before its organization', async () => {
    const organization = await org();
    const a = await site(organization.id);
    const b = await site(organization.id);
    await seedUsage(a);
    await seedUsage(b);
    effects.eraseUsage.mockClear();
    await erasure.eraseOrganization(organization.id);
    expect(effects.eraseUsage).toHaveBeenCalledWith(a.dataTenantId, a.id);
    expect(effects.eraseUsage).toHaveBeenCalledWith(b.dataTenantId, b.id);
    expect(await db.prisma.organization.findUnique({ where: { id: organization.id } })).toBeNull();
    expect(await db.prisma.usageStorageMarker.count({ where: { projectId: { in: [a.id, b.id] } } })).toBe(0);
  });

  it('refuses account deletion while owning any organization, including empty ones', async () => {
    const user = await db.prisma.user.create({ data: { name: 'Synthetic owner', email: `partition-${randomUUID()}@nibleaf.test` } });
    userIds.push(user.id);
    const empty = await org();
    const populated = await org();
    for (const organizationId of [empty.id, populated.id])
      await db.prisma.member.create({ data: { userId: user.id, organizationId, role: 'owner', orgRole: 'owner' } });
    const project = await site(populated.id);
    await expect(account.reassignOrDeleteOrgs(user.id)).rejects.toThrow('Transfer ownership or delete your organization first');
    expect(await db.prisma.organization.findUnique({ where: { id: empty.id } })).not.toBeNull();
    await db.prisma.project.delete({ where: { id: project.id } });
    const other = await db.prisma.user.create({ data: { name: 'Synthetic member', email: `partition-${randomUUID()}@nibleaf.test` } });
    userIds.push(other.id);
    const member = await db.prisma.member.create({ data: { organizationId: populated.id, userId: other.id, role: 'viewer' } });
    await expect(account.reassignOrDeleteOrgs(user.id)).rejects.toThrow('Transfer ownership or delete your organization first');
    await db.prisma.member.delete({ where: { id: member.id } });
    await expect(account.reassignOrDeleteOrgs(user.id)).rejects.toThrow('Transfer ownership or delete your organization first');
    expect(await db.prisma.organization.count({ where: { id: { in: [empty.id, populated.id] } } })).toBe(2);
  });
});
