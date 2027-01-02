import type { Prisma } from '@nibleaf/database';

// Lock the connection before any pull request row. Inserting an agreement also
// takes a lock on the connection through its foreign key.
export const lockPullRequests = async (tx: Prisma.TransactionClient, connectionId: string) => {
  await tx.$queryRaw`SELECT id FROM "git_connection" WHERE id = ${connectionId} FOR UPDATE`;
};

/** A late close for a previous number must not clear the replacement's agreement. */
export const clearClosedBranch = async (tx: Prisma.TransactionClient, connectionId: string, branch: string) => {
  await tx.gitBranchAgreement.deleteMany({
    where: {
      connectionId,
      branch,
      connection: { baseBranch: { not: branch }, pullRequests: { none: { headBranch: branch, state: 'open' } } },
    },
  });
};
