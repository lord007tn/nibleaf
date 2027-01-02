import { type GitConnection, type GitFileState, Prisma } from '@nibleaf/database';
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

// Five bound parameters per file, at most 2,500 per statement.
const AGREEMENT_BATCH_SIZE = 500;

/** Persist the branch that was read, and on a push the branch that was
 * written. The first push can read main and create the PR branch at once. */
export const recordBranch = async (
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  connectionId: string,
  branch: string,
  previous: BranchSnapshot,
  files: ReadonlyMap<string, string | null>,
) => {
  const rows: Prisma.Sql[] = [];
  for (const [path, content] of files) {
    if (previous.get(path) === content) continue;
    rows.push(Prisma.sql`(${connectionId}, ${branch}, ${path}, ${content}, ${content === null})`);
  }
  for (let i = 0; i < rows.length; i += AGREEMENT_BATCH_SIZE) {
    await tx.$executeRaw`
      INSERT INTO git_branch_agreement ("connectionId", branch, path, content, deleted)
      VALUES ${Prisma.join(rows.slice(i, i + AGREEMENT_BATCH_SIZE))}
      ON CONFLICT ("connectionId", branch, path) DO UPDATE
      SET content = EXCLUDED.content, deleted = EXCLUDED.deleted`;
  }
};
