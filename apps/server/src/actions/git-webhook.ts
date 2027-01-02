import { createHmac, timingSafeEqual } from 'node:crypto';
import { createJob, QueueNames } from '@nibleaf/bullmq';
import type { PublishDeploymentJobData } from '@nibleaf/bullmq/jobs/publish';
import { prisma } from '@nibleaf/database';
import { logger } from '@nibleaf/logger';
import type { GitConfigStored } from '@nibleaf/validators';
import { z } from 'zod';
import { AppError, badRequest } from '@/errors';
import { nextDeploymentVersion, restoredSince, withPublishLock } from './deployments';
import { type GitImportSummary, importFromGitProvider } from './git-import';
import { isWebhookFailure } from './git-webhook-error';
import { describeError } from './importers/describe-error';
import { logPlatformEvent } from './platform-events';
import { readProjectGitSettings, writeProjectSettings } from './project-settings-storage';

/**
 * Push-to-deploy webhook (Mintlify-style, self-hosted flavour). Mintlify installs
 * a central GitHub App and redeploys docs on every push to the deployment branch;
 * a self-hosted instance has no central app, so the same process shape is a
 * standard repository webhook instead: the user adds our payload URL + a
 * per-project secret to their repo, and every verified push to the configured
 * branch re-runs the one-way import (and optionally auto-publishes).
 *
 * Sync bookkeeping lives in ProjectGitSettings next to the
 * client-editable GitConfig (see GitConfigStored in @nibleaf/validators). The
 * secret itself is server-only storage (see ./git-webhook-secret).
 */

/** Constant-time string equality (length mismatch short-circuits, which only
 *  leaks the length — not the content — of the expected value). */
const timingSafeEqualStrings = (a: string, b: string): boolean => {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
};

/**
 * Verify GitHub's `X-Hub-Signature-256` header: `sha256=` + HMAC-SHA256 of the
 * RAW request body keyed with the webhook secret, hex-encoded.
 */
export const verifyGitHubSignature = (rawBody: string, signatureHeader: string | undefined, secret: string): boolean => {
  if (!(secret && signatureHeader?.startsWith('sha256='))) {
    return false;
  }
  const provided = signatureHeader.slice('sha256='.length).trim().toLowerCase();
  const expected = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  return timingSafeEqualStrings(provided, expected);
};

/** Verify GitLab's `X-Gitlab-Token` header: plain secret equality (compared in
 *  constant time all the same). */
export const verifyGitLabToken = (token: string | undefined, secret: string): boolean =>
  Boolean(secret && token) && timingSafeEqualStrings(token as string, secret);

/** Branch name from a push payload's `ref` (`refs/heads/main` → `main`), or null
 *  for tag pushes / non-push payloads. GitHub and GitLab share this field. */
export const extractPushBranch = (payload: unknown): string | null => {
  const parsed = z.object({ ref: z.string() }).safeParse(payload);
  if (!parsed.success || !parsed.data.ref.startsWith('refs/heads/')) {
    return null;
  }
  const branch = parsed.data.ref.slice('refs/heads/'.length);
  return branch.length > 0 ? branch : null;
};

/** The website's configuration; organizationId is used only for authorization. */
export const getStoredGitConfig = async (projectId: string): Promise<GitConfigStored> => (await readProjectGitSettings(projectId)) as GitConfigStored;

const patchStoredGitConfig = async (projectId: string, patch: Partial<GitConfigStored>): Promise<void> => {
  await writeProjectSettings(projectId, ({ git, legacy }) => ({ git: { ...git, ...patch }, legacy }));
};

/**
 * Enqueue a publish after a successful webhook import, mirroring the dashboard
 * publish endpoint (PENDING deployment row + PUBLISH job) and the starter-site
 * auto-publish in packages/auth. Attributed to the org owner when one exists
 * (`createdById` is nullable, so a missing owner does not block). `auto: true`
 * keeps system publishes out of the activation funnel's manual-publish count.
 */
/**
 * Who a push-triggered publish is attributed to: the organization's Owner by
 * `orgRole` (one per org, enforced by a partial unique index). The legacy
 * `role` column can hold several `owner` rows (legacy data, or merged orgs'
 * former owners), so it never decides this. No Owner (an org needing repair)
 * means no author; the publish still runs.
 */
export const webhookPublishAuthor = (organizationId: string): Promise<{ userId: string } | null> =>
  prisma.member.findFirst({ where: { organizationId, orgRole: 'owner' }, select: { userId: true } });

const enqueueWebhookPublish = async (organizationId: string, projectId: string, branch: string, firstVersion: number) => {
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { takedownAt: true } });
  if (project?.takedownAt) {
    throw badRequest('This site has been taken down by the platform moderators and cannot be published.', { projectId });
  }
  const owner = await webhookPublishAuthor(organizationId);

  // The worker reads the drafts after this row exists. Created under the
  // project lock like createDeployment's row (withPublishLock: FOR NO KEY UPDATE, the
  // same bounds, version-conflict retries), so a first-title address adoption
  // in progress commits first, and a later one sees this PENDING row and keeps
  // the address being published.
  const deployment = await withPublishLock(projectId, async (tx) => {
    const version = await nextDeploymentVersion(tx, projectId);
    if (version > firstVersion && (await restoredSince(tx, projectId, firstVersion))) return null;
    return tx.deployment.create({
      data: {
        projectId,
        version,
        status: 'PENDING',
        createdById: owner?.userId ?? null,
        commitMessage: `Sync from git push (${branch})`,
      },
    });
  });
  if (!deployment) return 'publish:restored';
  const jobData: PublishDeploymentJobData = { deploymentId: deployment.id, projectId, auto: true };
  await createJob(QueueNames.PUBLISH, { name: 'publish-deployment', data: jobData });
  logPlatformEvent('publish_clicked', {
    userId: owner?.userId ?? null,
    projectId,
    metadata: { auto: true, source: 'git-webhook', version: deployment.version },
  });
};

/**
 * The background half of the webhook: run the one-way import, record the sync
 * outcome on the git metadata, and auto-publish when enabled. The HTTP handler
 * answers 202 first and fires this without awaiting — errors land in the log
 * and in `lastSyncStatus`/`lastSyncError`, never in the webhook response.
 */
export const runGitWebhookSync = async (organizationId: string, projectId: string, branch: string): Promise<void> => {
  let firstVersion: number;
  let summary: GitImportSummary;
  try {
    // Even two restores of the same target get distinct deployment versions.
    // Do not hold the publish lock across network requests.
    firstVersion = await nextDeploymentVersion(prisma, projectId);
    summary = await importFromGitProvider(organizationId, projectId);
  } catch (error) {
    const reason = error instanceof AppError ? error.details?.reason : undefined;
    await patchStoredGitConfig(projectId, {
      lastSyncAt: new Date().toISOString(),
      lastSyncStatus: 'failed',
      lastSyncError: isWebhookFailure(reason) ? reason : 'import:failed',
    }).catch(() => undefined);
    logger.warn({ cause: describeError(error), projectId }, 'git webhook sync failed');
    return;
  }

  const { imported, updated, skipped, files, listingIncomplete } = summary;
  logger.info({ projectId, imported, updated, skipped, files }, 'git webhook sync imported');
  let reason: string | undefined;
  try {
    // An incomplete list may not even reach the content folder. Do not publish unrelated drafts.
    const nothingImported = (listingIncomplete || skipped) && !imported && !updated;
    if (!nothingImported && (await getStoredGitConfig(projectId)).autoPublish === true) {
      reason = await enqueueWebhookPublish(organizationId, projectId, branch, firstVersion);
    }
  } catch (error) {
    logger.warn({ cause: describeError(error), projectId }, 'git webhook auto-publish failed; content was imported');
  }
  await patchStoredGitConfig(projectId, {
    lastSyncAt: new Date().toISOString(),
    lastSyncStatus: 'ok',
    lastSyncError: reason,
  }).catch((error) => logger.warn({ cause: describeError(error), projectId, reason }, 'git webhook sync result could not be saved'));
};
