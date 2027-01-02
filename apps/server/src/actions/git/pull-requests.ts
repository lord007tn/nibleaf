import type { Prisma } from '@nibleaf/database';

// Serialize saves, closes and records with reconnect/disconnect, but allow
// KEY SHARE from an older worker inserting an agreement while holding a PR row.
export const lockPullRequests = async (tx: Prisma.TransactionClient, connectionId: string) => {
  await tx.$queryRaw`SELECT id FROM "git_connection" WHERE id = ${connectionId} FOR NO KEY UPDATE`;
};

/** Null identifies a row saved before head repositories were recorded. */
export const ownPull = (repository: string, headRepository: string | null) =>
  headRepository === null || headRepository.toLowerCase() === repository.toLowerCase();

export const clearClosedBranch = async (
  tx: Prisma.TransactionClient,
  connection: { id: string; repository: string },
  closed: { headBranch: string; headRepository: string | null },
) => {
  if (!ownPull(connection.repository, closed.headRepository)) return;
  const branch = closed.headBranch;
  await tx.gitBranchAgreement.deleteMany({
    where: {
      connectionId: connection.id,
      branch,
      connection: {
        baseBranch: { not: branch },
        pullRequests: {
          none: {
            headBranch: branch,
            state: 'open',
            OR: [{ headRepository: null }, { headRepository: { equals: connection.repository, mode: 'insensitive' } }],
          },
        },
      },
    },
  });
};
