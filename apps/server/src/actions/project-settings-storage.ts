import { type Prisma, prisma } from '@nibleaf/database';
import { metadataWithSiteSettings } from '@nibleaf/shared';

export const readProjectGitSettings = async (projectId: string): Promise<Record<string, unknown>> => {
  const row = await prisma.projectGitSettings.findUnique({ where: { projectId }, select: { settings: true } });
  return (row?.settings ?? {}) as Record<string, unknown>;
};

/** Org first, then project: matches ownership moves and organization erasure. */
export const lockProjectSettings = async (tx: Prisma.TransactionClient, projectId: string) => {
  const rows = await tx.$queryRaw<Array<{ organizationId: string }>>`
  SELECT o.id AS "organizationId" FROM organization o JOIN project p ON p."organizationId" = o.id
  WHERE p.id = ${projectId} FOR NO KEY UPDATE OF o`;
  const project = rows[0];
  if (!project) throw new Error('Project not found.');
  const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM project
  WHERE id = ${projectId} AND "organizationId" = ${project.organizationId} FOR UPDATE`;
  if (!locked[0]) throw new Error('Project moved; retry settings update.');
  return project;
};

/** Serialize read/modify/write and the legacy mirror with the project move.
 * Unknown site metadata remains server-only and is never folded into a DTO. */
export const writeProjectSettings = async (
  projectId: string,
  change: (current: { git: Record<string, unknown>; legacy: Record<string, unknown> }) => {
    git: Record<string, unknown>;
    legacy: Record<string, unknown>;
  },
) =>
  prisma.$transaction(async (tx) => {
    const project = await lockProjectSettings(tx, projectId);
    const [git, legacy, secret, org] = await Promise.all([
      tx.projectGitSettings.findUnique({ where: { projectId } }),
      tx.projectLegacySettings.findUnique({ where: { projectId } }),
      tx.projectGitWebhookSecret.findUnique({ where: { projectId }, select: { secret: true } }),
      tx.organization.findUniqueOrThrow({ where: { id: project.organizationId }, select: { metadata: true } }),
    ]);
    const next = change({ git: (git?.settings ?? {}) as Record<string, unknown>, legacy: (legacy?.metadata ?? {}) as Record<string, unknown> });
    const { webhookSecret: _secret, ...safeGit } = next.git;
    const settings = JSON.parse(JSON.stringify(safeGit)) as Prisma.InputJsonObject;
    const metadata = JSON.parse(JSON.stringify(next.legacy)) as Prisma.InputJsonObject;
    await tx.projectGitSettings.upsert({ where: { projectId }, create: { projectId, settings }, update: { settings } });
    await tx.projectLegacySettings.upsert({ where: { projectId }, create: { projectId, metadata }, update: { metadata } });
    // Rollout mirror only. Website reads exclusively use the project rows above.
    // It never keeps another website's keys: with one website, the
    // legacy_org_settings trigger copies the whole mirror back into its rows.
    await tx.organization.update({
      where: { id: project.organizationId },
      data: { metadata: metadataWithSiteSettings(org.metadata, { git: settings, legacy: metadata, webhookSecret: secret?.secret ?? null }) },
    });
  });

/**
 * Organization metadata as an organization-level write must store it. While the
 * organization has one website, the legacy_org_settings trigger copies the
 * metadata's website part into that website on every update, so that part has to
 * be the website's own: the stored one may come from a website that was deleted
 * or moved away (#1022). Call it with the organization row locked.
 */
export const withOnlySiteSettings = async (tx: Prisma.TransactionClient, organizationId: string, metadata: string): Promise<string> => {
  const [site, another] = await tx.project.findMany({ where: { organizationId }, select: { id: true }, take: 2 });
  if (another) return metadata;
  if (!site) return metadataWithSiteSettings(metadata, null);
  const where = { projectId: site.id };
  const [git, legacy, secret] = await Promise.all([
    tx.projectGitSettings.findUnique({ where }),
    tx.projectLegacySettings.findUnique({ where }),
    tx.projectGitWebhookSecret.findUnique({ where, select: { secret: true } }),
  ]);
  return metadataWithSiteSettings(metadata, {
    git: git?.settings ?? null,
    legacy: legacy?.metadata ?? null,
    webhookSecret: secret?.secret ?? null,
  });
};
