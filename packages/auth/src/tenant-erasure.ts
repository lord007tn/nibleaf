import { createJob, getJob, QueueNames, removeJob } from '@nibleaf/bullmq';
import { ERASE_PROJECT_STORAGE_START_DELAY_MS, eraseProjectStorageJobId } from '@nibleaf/bullmq/jobs/erasure';
import {
  keys as clickHouseKeys,
  clickHouseWritesEnabled,
  deleteProjectAiConversations,
  deleteProjectAnalytics,
  deleteProjectUsage,
} from '@nibleaf/clickhouse';
import { beginUsageDeletion, type Prisma, prisma } from '@nibleaf/database';
import { metadataWithSiteSettings } from '@nibleaf/shared';

/** BullMQ ignores a new job whose id it still retains, so a retried deletion must
 * clear an exhausted failed job to queue erasure again. A waiting, delayed, or
 * active job is left alone: it already waits for the relational delete. */
const enqueueProjectStorageErasure = async (projectId: string) => {
  const jobId = eraseProjectStorageJobId(projectId);
  const existing = await getJob(QueueNames.ERASURE, jobId);
  if (await existing?.isFailed()) await removeJob(QueueNames.ERASURE, jobId);
  await createJob(QueueNames.ERASURE, { name: 'erase-project-storage', data: { projectId } }, { jobId, delay: ERASE_PROJECT_STORAGE_START_DELAY_MS });
};

export class TenantUsageDeletionPendingError extends Error {
  constructor(readonly pendingCount: number) {
    super('Usage ingestion is still draining.');
    this.name = 'TenantUsageDeletionPendingError';
  }
}

export class TenantErasureProjectNotFoundError extends Error {
  constructor() {
    super('Tenant project not found.');
    this.name = 'TenantErasureProjectNotFoundError';
  }
}

/**
 * The organization still mirrors one website's settings for older builds, and
 * the legacy_org_settings trigger copies that mirror into the organization's only
 * website on its next update. So the mirror must stop describing the website
 * being erased (#1022): it takes the settings of the one website that remains, or
 * none. Runs before the delete: with two websites present, the trigger stays quiet.
 */
const releaseSettingsMirror = async (tx: Prisma.TransactionClient, projectId: string, organizationId: string) => {
  const [organization, others] = await Promise.all([
    tx.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { metadata: true } }),
    tx.project.findMany({
      where: { organizationId, id: { not: projectId } },
      select: { gitSettings: true, legacySettings: true, gitWebhookSecret: { select: { secret: true } } },
      take: 2,
    }),
  ]);
  const remaining = others.length === 1 ? others[0] : undefined;
  const webhookSecret = remaining?.gitWebhookSecret?.secret ?? null;
  const metadata = metadataWithSiteSettings(
    organization.metadata,
    remaining ? { git: remaining.gitSettings?.settings ?? null, legacy: remaining.legacySettings?.metadata ?? null, webhookSecret } : null,
  );
  await tx.organization.update({ where: { id: organizationId }, data: { metadata } });
  if (webhookSecret) {
    // The row may be gone: an earlier deletion that left several websites cleared it.
    await tx.organizationGitWebhookSecret.upsert({
      where: { organizationId },
      create: { organizationId, secret: webhookSecret },
      update: { secret: webhookSecret },
    });
  } else await tx.organizationGitWebhookSecret.deleteMany({ where: { organizationId } });
};

/**
 * Organization first, then website: the order every settings write takes. Null
 * when the website changed organization while this waited for the lock; the
 * caller retries in a new transaction, so it never holds a stale owner's lock.
 */
const lockProjectForErasure = async (tx: Prisma.TransactionClient, projectId: string): Promise<string | null> => {
  const [owner] = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT o.id FROM organization o JOIN project p ON p."organizationId" = o.id
    WHERE p.id = ${projectId} FOR NO KEY UPDATE OF o`;
  const [locked] = await tx.$queryRaw<Array<{ organizationId: string }>>`
    SELECT "organizationId" FROM project WHERE id = ${projectId} FOR UPDATE`;
  if (!locked) throw new TenantErasureProjectNotFoundError();
  return owner?.id === locked.organizationId ? owner.id : null;
};

const MAX_ERASURE_LOCK_ATTEMPTS = 3;

/** Erase exactly one immutable website partition, regardless of its billing org. */
export const eraseProject = async (projectId: string) => {
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { id: true, organizationId: true, dataTenantId: true } });
  if (!project) throw new TenantErasureProjectNotFoundError();
  const partitionId = project.dataTenantId;
  const deletion = await beginUsageDeletion(partitionId, project.id);
  if (!deletion.exists) throw new TenantErasureProjectNotFoundError();
  if (deletion.pendingCount > 0) throw new TenantUsageDeletionPendingError(deletion.pendingCount);
  if (clickHouseWritesEnabled(clickHouseKeys().ANALYTICS_MODE) || deletion.hadStorageMarker) {
    await Promise.all([
      deleteProjectAiConversations(partitionId, project.id),
      deleteProjectAnalytics(partitionId, project.id),
      deleteProjectUsage(partitionId, project.id),
    ]);
  }
  await enqueueProjectStorageErasure(project.id);
  await createJob(QueueNames.SEARCH, { name: 'delete-project', data: { projectId: project.id } }, { jobId: `search-delete-${project.id}` });
  await prisma.usageProviderCheckpoint.updateMany({
    where: { organizationId: partitionId, OR: [{ projectId: project.id }, { projectId: null }] },
    data: { status: 'deletion_pending', hasError: false },
  });
  const eraseRows = async (tx: Prisma.TransactionClient) => {
    const organizationId = await lockProjectForErasure(tx, project.id);
    if (!organizationId) return null;
    await releaseSettingsMirror(tx, project.id, organizationId);
    // Explicit privacy erasure, also reached by every website in an org's fixed
    // deletion manifest. Keep this list independent of cascading foreign keys.
    await tx.pageRevision.deleteMany({ where: { projectId: project.id } });
    await tx.pageRevisionState.deleteMany({ where: { projectId: project.id } });
    // Trash holds deleted page content and comment bodies.
    await tx.pageTrash.deleteMany({ where: { projectId: project.id } });
    // Translation reviews hold a copy of the source page's text.
    await tx.pageTranslationReview.deleteMany({ where: { projectId: project.id } });
    // Proposals hold page text and comment bodies (their events cascade).
    await tx.changeProposal.deleteMany({ where: { projectId: project.id } });
    await tx.project.delete({ where: { id: project.id } });
    return organizationId;
  };
  for (let attempt = 0; attempt < MAX_ERASURE_LOCK_ATTEMPTS; attempt++) {
    const organizationId = await prisma.$transaction(eraseRows);
    if (organizationId) return { organizationId, projectId: project.id };
  }
  throw new Error('Project moved; retry its deletion.');
};

export class TenantErasureManifestMismatchError extends Error {
  constructor() {
    super('A website outside the deletion manifest belongs to this organization.');
    this.name = 'TenantErasureManifestMismatchError';
  }
}

/**
 * Erase an organization and every website in it (design §6.12). The fence and
 * a fixed website manifest are written atomically first: by the owner's own
 * transaction for an org deletion, or here, under the org row lock, for a
 * caller that has none. Each manifest website is then erased on its own,
 * outside any long transaction, so a retry resumes with whatever is left. A
 * website that is not on the manifest is never erased; it stops the deletion
 * (fenced orgs refuse new websites, so it can only be a bug). The org row goes
 * last, once it holds no website (`project → organization` is Restrict).
 */
export const eraseOrganization = async (organizationId: string) => {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM organization WHERE id = ${organizationId} FOR NO KEY UPDATE`;
    const org = await tx.organization.findUnique({ where: { id: organizationId }, select: { deletionStartedAt: true } });
    if (!org || org.deletionStartedAt) return;
    const websites = await tx.project.findMany({ where: { organizationId }, select: { id: true }, orderBy: { id: 'asc' } });
    await tx.organization.update({
      where: { id: organizationId },
      data: { deletionStartedAt: new Date(), deletionWebsiteIds: websites.map((website) => website.id) },
    });
  });
  const org = await prisma.organization.findUnique({ where: { id: organizationId }, select: { deletionWebsiteIds: true } });
  if (!org) return { organizationId };
  const manifest = new Set(org.deletionWebsiteIds);
  const present = await prisma.project.findMany({ where: { organizationId }, select: { id: true }, orderBy: { id: 'asc' } });
  if (present.some((website) => !manifest.has(website.id))) throw new TenantErasureManifestMismatchError();
  for (const website of present) {
    try {
      await eraseProject(website.id);
    } catch (error) {
      // A concurrent retry already erased it.
      if (!(error instanceof TenantErasureProjectNotFoundError)) throw error;
    }
  }
  await prisma.organization.deleteMany({ where: { id: organizationId, projects: { none: {} } } });
  return { organizationId };
};

/** Compatibility for current 1:1 deletion callers. A sibling always survives. */
export const eraseProjectOrganization = async (organizationId: string, expectedProjectId?: string) => {
  if (!expectedProjectId) return eraseOrganization(organizationId);
  const project = await prisma.project.findFirst({ where: { id: expectedProjectId, organizationId }, select: { id: true } });
  if (!project) throw new TenantErasureProjectNotFoundError();
  const wasOnlyWebsite = (await prisma.project.count({ where: { organizationId } })) === 1;
  const result = await eraseProject(project.id);
  if (wasOnlyWebsite) await prisma.organization.deleteMany({ where: { id: organizationId, projects: { none: {} } } });
  return result;
};
