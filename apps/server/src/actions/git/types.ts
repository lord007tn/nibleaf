export interface RemoteFile {
  path: string;
  sha: string;
  content: string;
  /** A Markdown file over the size a sync reads, listed with no content: it is skipped, and doesn't stop the others. */
  tooLarge?: true;
}

export interface RemovedFile {
  oldSha: string | null;
  renamedTo?: { path: string; sha: string };
}

interface CommitFile {
  path: string;
  movedFrom?: string;
  content: string | null;
}

export interface RemotePullRequest {
  publicRepository?: boolean;
  number: number;
  url: string;
  title: string;
  state: string;
  draft: boolean;
  baseBranch: string;
  headBranch: string;
  headRepository: string;
  headSha: string;
}

export interface GitCommitInput {
  repository: string;
  baseSha: string;
  branch: string;
  message: string;
  author: { name: string; email: string };
  files: CommitFile[];
}

/** Provider seam: GitHub is implemented first, while workflow and persistence
 * code depend only on these repository primitives. */
export interface GitProviderClient {
  readonly provider: 'github';
  verifyIdentity(): Promise<{ login: string; name: string | null }>;
  verifyWriteAccess(repository: string): Promise<void>;
  getBranchSha(repository: string, branch: string): Promise<string | null>;
  listMarkdownFiles(repository: string, ref: string, contentPath: string): Promise<RemoteFile[]>;
  /** Optional v1 theme-repository surface. Older provider adapters may keep
   * syncing Markdown only until they implement this bounded file listing. */
  listThemeRepositoryFiles?(repository: string, ref: string, contentPath: string): Promise<RemoteFile[]>;
  /** Every file of a commit with its blob sha, without reading any content; null when GitHub can't list them all.
   * Optional: without it, a sync can't tell a file nobody touched from one changed on the branch. */
  listFileVersions?(repository: string, ref: string): Promise<ReadonlyMap<string, string> | null>;
  /** A null old blob is unproven. A null list is incomplete. */
  listRemovedFiles?(repository: string, baseSha: string, headSha: string): Promise<ReadonlyMap<string, RemovedFile> | null>;
  canWritePath?(repository: string, ref: string, path: string): boolean;
  createCommit(input: GitCommitInput): Promise<string>;
  createBranch(repository: string, branch: string, sha: string): Promise<void>;
  updateBranch(repository: string, branch: string, sha: string, expectedOldSha: string): Promise<void>;
  upsertDraftPullRequest(input: {
    repository: string;
    baseBranch: string;
    headBranch: string;
    title: string;
    body: string;
  }): Promise<RemotePullRequest>;
  getPullRequest(repository: string, number: number): Promise<RemotePullRequest>;
}
