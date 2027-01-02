import type { GitConnection, GitFileState, Prisma } from '@nibleaf/database';
import { gitBlobSha } from './older-agreements';
import type { GitProviderClient, RemoteFile } from './types';

export type BranchSnapshot = ReadonlyMap<string, string | null>;

/** Older connections only kept the last bytes across both branches. Retrieve a
 * prior commit only when the blob on this branch differs from those bytes. */
export const previousContents = async (
  provider: GitProviderClient,
  connection: GitConnection,
  previous: { sha: string; versions: ReadonlyMap<string, string> },
  shared: ReadonlyMap<string, GitFileState>,
  known: BranchSnapshot,
  remote: ReadonlyMap<string, RemoteFile>,
) => {
  const missing = new Map<string, string>();
  const verified = new Map<string, string | null>();
  for (const [path, state] of shared) {
    if (known.has(path) || state.ownership !== 'SHARED') continue;
    const sha = previous.versions.get(path);
    if (sha === remote.get(path)?.sha) continue;
    if (!sha) verified.set(path, null);
    else if (state.baseContent === null || gitBlobSha(state.baseContent) !== sha) missing.set(path, sha);
  }
  if (missing.size) {
    const list = provider.listThemeRepositoryFiles ?? provider.listMarkdownFiles;
    const files = await list.call(provider, connection.repository, previous.sha, connection.contentPath).catch(() => []);
    for (const file of files) {
      if (file.tooLarge || missing.get(file.path) !== file.sha || gitBlobSha(file.content) !== file.sha) continue;
      verified.set(file.path, file.content);
      missing.delete(file.path);
    }
  }
  return { verified, missing };
};

/** Persist the branch that was read, and on a push the branch that was
 * written. The first push can read main and create the PR branch at once. */
export const recordBranch = async (
  tx: Prisma.TransactionClient,
  connectionId: string,
  branch: string,
  previous: BranchSnapshot,
  files: ReadonlyMap<string, string | null>,
) => {
  const added: Prisma.GitBranchAgreementCreateManyInput[] = [];
  for (const [path, content] of files) {
    const before = previous.get(path);
    if (before === content) continue;
    const key = { connectionId, branch, path };
    const data = { content, deleted: content === null };
    if (before === undefined) added.push({ ...key, ...data });
    else await tx.gitBranchAgreement.update({ where: { connectionId_branch_path: key }, data });
  }
  if (added.length) await tx.gitBranchAgreement.createMany({ data: added });
};
