import { createHash } from 'node:crypto';
import { createJob, getJob, QueueNames } from '@nibleaf/bullmq';
import { type GitConflict, type GitConnection, type GitSyncOperation, Prisma, prisma } from '@nibleaf/database';
import { MemberRole } from '@nibleaf/shared/constants';
import { roleAtLeast } from '@nibleaf/shared/rbac';
import { GIT_CONFLICT_BATCH_LIMIT, type GitConflictBatchBody } from '@nibleaf/validators';
import { AppError, badRequest, conflict, notFound } from '@/errors';
import { activeSiteRole } from '@/lib/access';
import { isDatabaseBusy, isDatabaseTimeout, isWriteConflict } from '@/lib/sql-state';
import { renamePaths } from './failure';

const changed = () => conflict('The conflicts changed. Review the new list.');
const running = () => conflict('Git sync is running. Try again shortly.', { retryable: true });

/** Status and confirmation both read in database path order (unique per operation).
 * Neither table has updatedAt. Reopening identical text poses the same question,
 * but even an unselected file or a changed base invalidates the review. */
export const conflictBatch = (
  connection: Pick<GitConnection, 'id' | 'settingsRevision'>,
  operation: GitSyncOperation & { conflicts: GitConflict[] },
) => {
  if (operation.status !== 'CONFLICT') return null;
  const open = operation.conflicts.filter((file) => file.status === 'OPEN');
  if (!open.length) return null;
  const moves = renamePaths(operation.error);
  const eligible = open.filter((file) => moves && !moves.has(file.path) && file.oursContent !== null && file.theirsContent !== null);
  const hash = createHash('sha256');
  hash.update(JSON.stringify([connection.id, connection.settingsRevision, operation.id, operation.status, operation.error]));
  for (const file of open) {
    hash.update(JSON.stringify([file.id, file.path, file.status, file.baseContent, file.oursContent, file.theirsContent]));
  }
  return {
    revision: hash.digest('hex'),
    eligibleIds: eligible.slice(0, GIT_CONFLICT_BATCH_LIMIT).map((file) => file.id),
    eligibleCount: eligible.length,
  };
};

// Disconnect locks the connection before cascading to its operations. Take
// the locks in separate statements so the join plan cannot change the order.
const lockOperation = async (tx: Prisma.TransactionClient, projectId: string, operationId: string) => {
  const [connection] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM git_connection WHERE "projectId" = ${projectId} FOR SHARE`;
  if (!connection) throw changed();
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM git_sync_operation WHERE id = ${operationId} AND "connectionId" = ${connection.id} FOR UPDATE`;
  if (!rows.length) throw changed();
};

// A worker or reconnect can hold the lock for 60 s. Allow time after that
// wait to read and verify the complete open set. Queue errors occur outside.
const answerTransaction = async <T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> => {
  try {
    return await prisma.$transaction(work, { timeout: 90_000, maxWait: 10_000 });
  } catch (error) {
    if (isDatabaseBusy(error) || isDatabaseTimeout(error) || isWriteConflict(error)) {
      throw conflict('Git sync is busy. Try again shortly.', { retryable: true });
    }
    throw error;
  }
};

const lockMemberOperation = async (tx: Prisma.TransactionClient, projectId: string, actorUserId: string, operationId: string) => {
  await lockOperation(tx, projectId, operationId);
  const role = await activeSiteRole(projectId, actorUserId, tx);
  if (!roleAtLeast(role ?? '', MemberRole.MEMBER)) throw new AppError({ code: 'auth:insufficient_role' });
};

// The transaction that put this row back in QUEUED identifies the round.
// A manual retry sees the same row version, even after a lost acknowledgement.
// A later reopen gets a new one, even with identical files or clock skew.
const resumeJobId = async (tx: Prisma.TransactionClient, operationId: string) => {
  const [row] = await tx.$queryRaw<{ version: string }[]>`
    SELECT o.xmin::text AS version FROM git_sync_operation o
    WHERE o.id = ${operationId} AND o.status = 'QUEUED'
      AND NOT EXISTS (SELECT 1 FROM git_conflict WHERE "operationId" = o.id AND status = 'OPEN')`;
  if (!row) throw changed();
  return `${operationId}-resolved-${row.version}`;
};

const finish = async (tx: Prisma.TransactionClient, operationId: string, remaining: number) => {
  if (remaining) return;
  await tx.gitSyncOperation.update({ where: { id: operationId }, data: { status: 'QUEUED', error: null } });
  return resumeJobId(tx, operationId);
};

// Enqueue only after commit. Retry the job, never the writes.
const resume = async (operationId: string, jobId: string) => {
  const enqueue = () => createJob(QueueNames.GIT, { name: 'process-git-operation', data: { operationId } }, { jobId });
  try {
    await enqueue();
  } catch {
    await enqueue();
  }
};

export const retryGitOperation = async (projectId: string, actorUserId: string, operationId: string) => {
  const jobId = await answerTransaction(async (tx) => {
    await lockMemberOperation(tx, projectId, actorUserId, operationId);
    return resumeJobId(tx, operationId);
  });
  // BullMQ keeps failed jobs and ignores an add with the same ID.
  const job = await getJob(QueueNames.GIT, jobId);
  if (!job) return resume(operationId, jobId);
  const state = await job.getState();
  if (state === 'unknown') return resume(operationId, jobId);
  if (state === 'failed') await job.retry('failed', { resetAttemptsMade: true });
};

export const resolveGitConflicts = async (projectId: string, actorUserId: string, input: GitConflictBatchBody) => {
  const { operationId, conflictIds, resolution, revision } = input;
  const result = await answerTransaction(async (tx) => {
    await lockMemberOperation(tx, projectId, actorUserId, operationId);
    const operation = await tx.gitSyncOperation.findUniqueOrThrow({
      where: { id: operationId },
      include: { connection: { select: { id: true, settingsRevision: true } }, conflicts: { where: { status: 'OPEN' }, orderBy: { path: 'asc' } } },
    });
    const review = conflictBatch(operation.connection, operation);
    if (!review || review.revision !== revision || conflictIds.some((id) => !review.eligibleIds.includes(id))) throw changed();

    // Copy the stored bytes directly. No client-provided text and no query per file.
    const resolved = await tx.$executeRaw`
      UPDATE git_conflict SET status='RESOLVED', resolution=${resolution},
        "resolvedContent"=CASE WHEN ${resolution}='OURS' THEN "oursContent" ELSE "theirsContent" END,
        "resolvedById"=${actorUserId}, "resolvedAt"=CURRENT_TIMESTAMP
      WHERE "operationId"=${operationId} AND status='OPEN' AND id IN (${Prisma.join(conflictIds)})`;
    if (resolved !== conflictIds.length) throw changed();
    const selected = new Set(conflictIds);
    await tx.gitAuditEvent.createMany({
      data: operation.conflicts
        .filter((file) => selected.has(file.id))
        .map((file) => ({
          connectionId: operation.connectionId,
          projectId,
          actorUserId,
          action: 'conflict.resolved',
          metadata: { operationId, path: file.path, resolution },
        })),
    });
    const remaining = operation.conflicts.length - resolved;
    return { resolved, remaining, jobId: await finish(tx, operationId, remaining) };
  });
  if (result.jobId) await resume(operationId, result.jobId);
  return { resolved: result.resolved, remaining: result.remaining };
};

export const resolveGitConflict = async (
  projectId: string,
  conflictId: string,
  actorUserId: string,
  resolution: 'OURS' | 'THEIRS' | 'CUSTOM',
  customContent?: string | null,
) => {
  const result = await answerTransaction(async (tx) => {
    const match = await tx.gitConflict.findFirst({
      where: { id: conflictId, operation: { connection: { projectId } } },
      select: { operationId: true, operation: { select: { status: true } } },
    });
    if (!match) throw notFound('git conflict', { id: conflictId });
    if (match.operation.status === 'RUNNING') throw running();
    await lockOperation(tx, projectId, match.operationId);
    const { operation, ...file } = await tx.gitConflict.findUniqueOrThrow({
      where: { id: conflictId },
      include: { operation: { select: { status: true, connectionId: true } } },
    });
    if (file.status !== 'OPEN') return { file, jobId: undefined };
    if (operation.status === 'RUNNING') throw running();
    if (resolution === 'CUSTOM' && customContent === undefined)
      throw badRequest('Custom resolution content is required. Use null to delete the file.');
    const resolvedContent = resolution === 'OURS' ? file.oursContent : resolution === 'THEIRS' ? file.theirsContent : (customContent ?? null);
    const updated = await tx.gitConflict.update({
      where: { id: conflictId },
      data: { status: 'RESOLVED', resolution, resolvedContent, resolvedById: actorUserId, resolvedAt: new Date() },
    });
    const { operationId, path } = file;
    await tx.gitAuditEvent.create({
      data: {
        connectionId: operation.connectionId,
        projectId,
        actorUserId,
        action: 'conflict.resolved',
        metadata: { operationId, path, resolution },
      },
    });
    const remaining = await tx.gitConflict.count({ where: { operationId, status: 'OPEN' } });
    return { file: updated, jobId: await finish(tx, operationId, remaining) };
  });
  if (result.jobId) await resume(result.file.operationId, result.jobId);
  return result.file;
};
