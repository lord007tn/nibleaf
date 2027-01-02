import type { GitConnection, GitFileState, Prisma } from '@nibleaf/database';
import { githubStatus } from './failure';
import { gitBlobSha } from './older-agreements';
import type { GitProviderClient, RemoteFile } from './types';

export type BranchSnapshot = ReadonlyMap<string, string | null>;

// A rollback can leave the cache behind. Only the last successful read of
// this branch can vouch for bytes or for a deletion.
export const previousContents = async (
  provider: GitProviderClient,
  connection: GitConnection,
  previous: { sha: string; versions: ReadonlyMap<string, string> },
  shared: ReadonlyMap<string, GitFileState>,
  known: BranchSnapshot,
  paths: ReadonlySet<string>,
  remote: ReadonlyMap<string, RemoteFile>,
) => {
  const missing = new Set<string>();
  const toFetch = new Map<string, string>();
  const verified = new Map<string, string | null>();
  for (const path of paths) {
    const state = shared.get(path);
    if (state && state.ownership !== 'SHARED') continue;
    const sha = previous.versions.get(path);
    if (!sha) {
      verified.set(path, null);
      continue;
    }
    const current = remote.get(path);
    // Git compares the original bytes. Decoding a non-UTF-8 file can lose them.
    if (state && current?.sha === sha) {
      verified.set(path, current.content);
      continue;
    }
    const saved = known.get(path);
    // A settings save may have recorded a commit without applying this file.
    // Without a shared link, neither that commit nor a fresh download proves agreement.
    if (!state && saved !== undefined && (saved === null || gitBlobSha(saved) !== sha)) {
      missing.add(path);
      continue;
    }
    const candidates = [saved, state?.baseContent, current?.content];
    const content = candidates.find((value) => value != null && gitBlobSha(value) === sha);
    if (content == null) toFetch.set(path, sha);
    else verified.set(path, content);
  }
  if (toFetch.size) {
    const list = provider.listThemeRepositoryFiles ?? provider.listMarkdownFiles;
    const files = await list.call(provider, connection.repository, previous.sha, connection.contentPath).catch((error) => {
      if (githubStatus(error) !== 404) throw error;
      return [];
    });
    for (const file of files) {
      if (file.tooLarge || toFetch.get(file.path) !== file.sha || gitBlobSha(file.content) !== file.sha) continue;
      verified.set(file.path, file.content);
      toFetch.delete(file.path);
    }
    for (const path of toFetch.keys()) missing.add(path);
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
    else await tx.gitBranchAgreement.upsert({ where: { connectionId_branch_path: key }, create: { ...key, ...data }, update: data });
  }
  if (added.length) await tx.gitBranchAgreement.createMany({ data: added });
};
