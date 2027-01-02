import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createJob, QUEUE_CONFIGS, QueueNames } from '@nibleaf/bullmq';
import { type GitConflict, type GitConnection, type GitFileState, type GitPullRequest, type Prisma, prisma } from '@nibleaf/database';
import { createLogger } from '@nibleaf/logger';
import { scanDocusaurus } from '@nibleaf/shared/docusaurus';
import type { SiteSnapshot } from '@nibleaf/shared/site';
import {
  buildThemeRepository,
  type ThemeContentLocation,
  type ThemeRepositoryOwnership,
  themeContentLocation,
  themeContentMap,
  themeRepositoryOwnershipForPath,
  themeRepositoryTemplateId,
  validateThemeRepositoryImport,
} from '@nibleaf/shared/theme-repository';
import { z } from 'zod';
import { env } from '@/env';
import { AppError, badRequest, conflict, notFound } from '@/errors';
import { isDatabaseTimeout, isWriteConflict } from '@/lib/sql-state';
import { getDefaultBranch } from '../branches';
import { getCurrentSnapshot } from '../deployments';
import { createImportHistory } from '../import-overwrite';
import { pageNoindex, serializeGitPage } from '../importers/content';
import { describeError } from '../importers/describe-error';
import { getDefaultLanguage } from '../languages';
import { isSiteMemberRequest } from '../reader-access';
import {
  addressKey,
  applyGitContentChanges,
  GitApplyConflictError,
  type GitContentChange,
  importAddress,
  isNumberedAddress,
  newPage,
  type ObservedPage,
  readsAsText,
} from './apply';
import { type FileStateUpdate, updateFileStates } from './apply-batches';
import { type BranchSnapshot, previousContents, recordBranch } from './branch-agreements';
import { conflictBatch } from './conflicts';
import { decryptGitSecret, encryptGitSecret, gitCredentialFingerprint } from './crypto';
import { GitSyncError, gitFailure, githubStatus, MAX_EDIT_REQUEUES, publicGitFailure, type Rename, renameConflict, themeFailure } from './failure';
import { GitHubProvider } from './github';
import { gitBlobSha, untrustedAgreements } from './older-agreements';
import { isLivePreview, LISTED_PREVIEW, listedPreview, newestPreviews } from './preview-lifetime';
import { gitPreviewSnapshot } from './preview-snapshot';
import { clearClosedBranch, lockGitConnection } from './pull-requests';
import { conflictSnapshotMatches, neverImported, reconcileOwnedFile, repositoryOurs } from './reconcile';
import type { GitProviderClient, RemoteFile, RemotePullRequest } from './types';
import { gitVisibility, readGitFile, settleVisibility, type Visibility } from './visibility';

const log = createLogger({ module: 'git' });

const reportFailure = (error: unknown, operationId: string, projectId?: string) => {
  const failure = gitFailure(error);
  log.error({ projectId, operationId, status: githubStatus(error), code: failure.code, cause: describeError(error) }, 'Git sync failed');
  return failure;
};

const MAX_AUDIT_METADATA = 30;
const GIT_OPERATION_CLAIM_TIMEOUT = QUEUE_CONFIGS[QueueNames.GIT].operationClaimTimeout ?? 12 * 60 * 1000;
/** One sync applies up to a few hundred files in a single transaction. */
const GIT_APPLY_TRANSACTION = { timeout: 60_000, maxWait: 10_000 } as const;

export interface ConnectGitInput {
  repository: string;
  baseBranch: string;
  headBranch: string;
  contentPath?: string;
  importBranchId?: string;
  importLanguageId?: string;
  token?: string;
  /** The `settingsRevision` the form was loaded with; null expects no connection. Left out, nothing is checked. */
  expectedRevision?: number | null;
}

export interface QueueGitInput {
  idempotencyKey: string;
  kind: 'PUSH' | 'PULL';
  commitMessage?: string;
  authorName?: string;
  authorEmail?: string;
  createPullRequest?: boolean;
  pullRequestTitle?: string;
  pullRequestBody?: string;
  pullRequestNumber?: number;
  sourceRef?: string;
  sourceSha?: string;
  sourceRepository?: string;
}

const invalidBranchCharacter = (character: string): boolean =>
  character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 || '~^:?*[\\'.includes(character) || /\s/.test(character);

const normalizeRepository = (value: string): string => {
  const repository = value
    .trim()
    .replace(/^https:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '');
  const parts = repository.split('/');
  if (parts.length !== 2 || parts.some((part) => !/^[A-Za-z0-9_.-]{1,100}$/.test(part))) {
    throw badRequest('GitHub repository must use owner/repository.');
  }
  return repository;
};

const normalizeGitBranch = (value: string, label = 'Git branch'): string => {
  const branch = value.trim().replace(/^refs\/heads\//, '');
  if (
    !branch ||
    branch.length > 180 ||
    branch.startsWith('.') ||
    branch.endsWith('.') ||
    branch.endsWith('/') ||
    branch.includes('..') ||
    branch.includes('@{') ||
    [...branch].some(invalidBranchCharacter)
  ) {
    throw badRequest(`${label} is not a valid branch name.`);
  }
  return branch;
};

const normalizeGitPath = (value = ''): string => {
  const path = value
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');
  if (path.split('/').some((part) => part === '.' || part === '..') || /^[A-Za-z]:/.test(path)) {
    throw badRequest('Git content path must stay inside the repository.');
  }
  return path;
};

const requestHash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const payloadHash = (value: string): string => createHash('sha256').update(value).digest('hex');
const previewToken = (): string => randomBytes(24).toString('base64url');

const audit = async (
  connection: { id: string; projectId: string },
  actorUserId: string | null,
  action: string,
  metadata: Record<string, unknown> = {},
  db: Prisma.TransactionClient = prisma,
): Promise<void> => {
  const safe = Object.fromEntries(Object.entries(metadata).slice(0, MAX_AUDIT_METADATA));
  await db.gitAuditEvent.create({
    data: { connectionId: connection.id, projectId: connection.projectId, actorUserId, action, metadata: safe as Prisma.InputJsonValue },
  });
};

const providerFor = (connection: { provider: string; credentialEncrypted: string | null }): GitProviderClient => {
  if (connection.provider !== 'github') {
    throw badRequest(`Provider ${connection.provider} does not support two-way sync yet.`);
  }
  if (!connection.credentialEncrypted) {
    throw badRequest('Add a GitHub credential before pushing or creating a pull request.');
  }
  return new GitHubProvider(decryptGitSecret(connection.credentialEncrypted));
};

type AuthoringPage = ObservedPage & { path: string };

const authoringContext = async (
  connection: { projectId: string; importBranchId: string | null; importLanguageId: string | null },
  db: Prisma.TransactionClient = prisma,
) => {
  const [branch, language] = await Promise.all([
    connection.importBranchId
      ? db.branch.findFirst({
          where: { id: connection.importBranchId, projectId: connection.projectId, importStagingAt: null },
          omit: { forkBaseline: true },
        })
      : getDefaultBranch(connection.projectId, db),
    connection.importLanguageId
      ? db.language.findFirst({ where: { id: connection.importLanguageId, projectId: connection.projectId } })
      : getDefaultLanguage(connection.projectId, db),
  ]);
  if (!(branch && language)) throw badRequest('The configured Nibleaf branch or language no longer exists.');
  return { branch, language };
};

const fileKey = (path: string) => path.normalize('NFC').toLowerCase();

const validContentPath = (path: string, root: string) =>
  !(
    (root && !path.startsWith(`${root}/`)) ||
    /^(?:[a-z]:)|[\\\p{Cc}]/iu.test(path) ||
    path.split('/').some((part) => !part || part === '.' || part === '..') ||
    themeRepositoryOwnershipForPath(path, root) !== 'SHARED'
  );

const boundPath = (state: GitFileState, address: string, generated: string, former?: GitFileState) => {
  if (!state.pagePathAtAgreement || state.pagePathAtAgreement === address) return state.path;
  if (former?.pagePathAtAgreement === address) return former.path;
  const suffix = /(?:\/index)?\.mdx?$/i.exec(state.path)?.[0];
  return generated.slice(0, -4) + (suffix ?? '.mdx');
};

// Compare the page to the projection of the agreed bytes, never to incoming
// bytes. Even leading blank lines and unknown header fields belong to Git.
const linkedContent = (page: AuthoringPage, raw: string, relative: string) => {
  const base = newPage(raw, relative, page.icon);
  if (
    base.title === page.title &&
    base.description === page.description &&
    base.icon === page.icon &&
    base.hidden === page.hidden &&
    pageNoindex(base.config) === pageNoindex(page.config)
  ) {
    if (base.content === page.content) return raw;
    if (raw === serializeGitPage(base)) return serializeGitPage(page);
    if (raw.endsWith(base.content) && !gitVisibility(raw).unreadable) {
      const edited = raw.slice(0, raw.length - base.content.length) + page.content;
      const next = newPage(edited, relative, page.icon);
      if (next.title === page.title && next.content === page.content) return edited;
    }
  }
  return serializeGitPage(page);
};

type LocalRepositoryFile = { page: AuthoringPage | null; content: string; ownership: ThemeRepositoryOwnership };

const localFiles = async (
  connection: { projectId: string; contentPath: string; importBranchId: string | null; importLanguageId: string | null },
  db: Prisma.TransactionClient,
  {
    stored = [],
    retired = new Set(),
    reconnect,
    remote = [],
    writable = () => true,
    preferred,
  }: {
    stored?: GitFileState[];
    retired?: ReadonlySet<string>;
    reconnect?: Record<string, string>;
    remote?: RemoteFile[];
    writable?: (path: string) => boolean;
    preferred?: ReadonlyMap<string, string>;
  },
) => {
  const { branch, language } = await authoringContext(connection, db);
  // Every page of the authoring scope, groups included: apply checks a
  // deletion's whole subtree against these revisions.
  const pages: AuthoringPage[] = await db.page.findMany({
    where: { projectId: connection.projectId, branchId: branch.id, languageId: language.id },
    orderBy: { path: 'asc' },
    select: {
      id: true,
      parentId: true,
      translationKey: true,
      kind: true,
      title: true,
      path: true,
      content: true,
      description: true,
      icon: true,
      hidden: true,
      config: true,
      updatedAt: true,
    },
  });
  const snapshot = await getCurrentSnapshot(connection.projectId, db);
  const pageById = new Map(pages.map((page) => [page.id, page]));
  /** Where a file of the version and language this connection syncs stands; null for any other file. */
  const locate = (path: string): ThemeContentLocation | null => {
    const location = themeContentLocation(path, snapshot, connection.contentPath);
    return location?.versionId === branch.id && location.languageCode === language.code ? location : null;
  };
  const skipped = new Set<string>();
  const untrusted = await untrustedAgreements(connection.projectId, stored, pageById, locate);
  const states = stored.filter((state) => !untrusted.has(state.path));
  const bindings = new Map<string, GitFileState>();
  const contentMap = themeContentMap(snapshot, connection.contentPath, 'defer');
  const present = new Set(remote.map((file) => file.path));
  // Older pushes could leave two live names after the PR's deletion record
  // disappeared. Prefer the pinned authoring tree, then the generated name.
  const rank = (state: GitFileState) =>
    (retired.has(state.path) ? 0 : 4) + ((preferred ?? present).has(state.path) ? 2 : 0) + Number(contentMap[state.pageId ?? ''] === state.path);
  const spellings = new Map<string, string>();
  const validate = (path: string) => {
    if (!validContentPath(path, connection.contentPath) || !writable(path)) skipped.add(path);
  };
  const check = (path: string) => {
    validate(path);
    const key = fileKey(path);
    const other = spellings.get(key);
    if (other && other !== path) {
      skipped.add(other);
      skipped.add(path);
    }
    spellings.set(key, path);
  };
  for (const file of remote) if (themeRepositoryOwnershipForPath(file.path, connection.contentPath) === 'SHARED') check(file.path);
  for (const state of states) {
    if (state.ownership !== 'SHARED' || !state.baseExists || !state.pageId) continue;
    // Validate the recorded path even when it lies outside this connection.
    // Only files in the tree and proposed writes participate in spelling checks.
    if (!present.has(state.path)) validate(state.path);
    if (!locate(state.path)) continue;
    const prior = bindings.get(state.pageId);
    if (!prior || rank(state) > rank(prior) || (rank(state) === rank(prior) && state.path < prior.path)) bindings.set(state.pageId, state);
  }

  const former = new Map(
    states.flatMap((row) =>
      row.ownership === 'SHARED' && !row.baseExists && row.pageId && row.pagePathAtAgreement && row.baseContent !== null
        ? [[row.pageId, row] as const]
        : [],
    ),
  );
  const pageIdByPath = new Map<string, string>();
  const files = new Map<string, LocalRepositoryFile>();
  for (const [pageId, generated] of Object.entries(contentMap)) {
    const page = pageById.get(pageId);
    const state = bindings.get(pageId);
    const old = former.get(pageId);
    const path = state && page ? boundPath(state, page.path, generated, old) : (reconnect?.[pageId] ?? generated);
    // An unchanged binding missing from Git is an incoming deletion or rename.
    // Its old spelling must not collide with the file that replaced it.
    if (state?.path !== path) check(path);
    if (pageIdByPath.has(path)) skipped.add(path);
    pageIdByPath.set(path, pageId);
    contentMap[pageId] = path;
    if (page?.kind === 'PAGE') {
      const relative = locate(path)?.relative;
      const raw =
        old?.baseContent != null && relative && readsAsText(old.baseContent, relative, page) && !readsAsText(state?.baseContent ?? '', relative, page)
          ? old.baseContent
          : state?.baseContent;
      const content = relative && raw != null ? linkedContent(page, raw, relative) : serializeGitPage(page);
      files.set(path, { page, content, ownership: 'SHARED' });
    }
  }
  if (skipped.size) {
    // A skipped destination holds back every move that depends on it, in either direction.
    const related = new Map<string, string[]>();
    const link = (from: string, to: string) => {
      const paths = related.get(from);
      if (paths) paths.push(to);
      else related.set(from, [to]);
    };
    const byAddress = new Map<string, string>();
    for (const state of states) {
      const id = state.pageId;
      if (!id || state.ownership !== 'SHARED' || !state.baseExists) continue;
      const page = pageById.get(id);
      if (page) byAddress.set(page.path, state.path);
      const path = contentMap[id];
      if (!path || path === state.path) continue;
      link(state.path, path);
      link(path, state.path);
    }
    for (const file of remote) {
      const location = locate(file.path);
      const source = location && byAddress.get(importAddress(location.relative));
      if (source && source !== file.path) link(source, file.path);
    }
    // Set iteration visits newly added paths too, including cycles only once.
    for (const path of skipped) for (const next of related.get(path) ?? []) skipped.add(next);
  }
  for (const [id, path] of Object.entries(contentMap)) {
    if (!skipped.has(path)) continue;
    const original = bindings.get(id)?.path;
    if (original && validContentPath(original, connection.contentPath)) contentMap[id] = original;
    else delete contentMap[id];
    files.delete(path);
    pageIdByPath.delete(path);
  }
  for (const file of buildThemeRepository(snapshot, { contentPath: connection.contentPath, files: contentMap })) {
    files.set(file.path, { page: null, content: file.content, ownership: file.ownership });
  }
  return {
    files,
    contentMap,
    states,
    bindings,
    vacated: new Set(
      [...bindings].flatMap(([id, state]) => (state.pagePathAtAgreement && contentMap[id] && contentMap[id] !== state.path ? [state.path] : [])),
    ),
    skipped,
    untrusted,
    snapshot,
    pageIdByPath,
    locate,
    observed: pageById as ReadonlyMap<string, AuthoringPage>,
  };
};

/**
 * Records what both sides already agree on. A Markdown file is agreed only
 * when its page exists and reads the same: any other file gets no row, so the
 * first sync imports it, or asks when a page has its address (#1105).
 */
const initializeFileStates = async (
  connection: {
    id: string;
    projectId: string;
    contentPath: string;
    importBranchId: string | null;
    importLanguageId: string | null;
  },
  files: RemoteFile[],
  db: Prisma.TransactionClient,
  reconnect: Record<string, string>,
): Promise<void> => {
  const { files: ours, locate } = await localFiles(connection, db, { reconnect, remote: files });
  const { branch, language } = await authoringContext(connection, db);
  for (const file of files) {
    if (file.tooLarge) continue;
    const ownership = themeRepositoryOwnershipForPath(file.path, connection.contentPath) ?? 'SHARED';
    const page = ours.get(file.path)?.page;
    const location = ownership === 'SHARED' ? locate(file.path) : null;
    if (ownership === 'SHARED' && !(page && location && readsAsText(file.content, location.relative, page))) continue;
    await db.gitFileState.upsert({
      where: { connectionId_path: { connectionId: connection.id, path: file.path } },
      create: {
        connectionId: connection.id,
        path: file.path,
        ownership,
        pageId: page?.id,
        pagePathAtAgreement: page?.path,
        branchId: branch.id,
        languageId: language.id,
        baseContent: file.content,
        remoteBlobSha: null,
        baseExists: true,
      },
      update: {},
    });
  }
};

// With no ledger after disconnect, only match a file that agrees with the
// page at its own address. Never take a binding from the remote manifest.
const reconnectPaths = (snapshot: SiteSnapshot, files: RemoteFile[], root: string) => {
  const paths = themeContentMap(snapshot, root, 'defer');
  const present = new Set(files.map((file) => file.path));
  const pages = new Map(
    snapshot.pages
      .filter((page) => page.kind === 'PAGE' && !present.has(paths[page.id] ?? ''))
      .map((page) => [JSON.stringify([page.versionId, page.languageCode, page.path]), page]),
  );
  for (const file of files) {
    if (file.tooLarge || themeRepositoryOwnershipForPath(file.path, root) !== 'SHARED') continue;
    const location = themeContentLocation(file.path, snapshot, root);
    if (!location) continue;
    const key = JSON.stringify([location.versionId, location.languageCode, importAddress(location.relative)]);
    const page = pages.get(key);
    if (!page || !readsAsText(file.content, location.relative, page)) continue;
    if (!validContentPath(file.path, root)) continue;
    paths[page.id] = file.path;
    pages.delete(key);
  }
  return paths;
};

const remoteThemeRepositoryIssues = (
  files: RemoteFile[],
  snapshot: Awaited<ReturnType<typeof getCurrentSnapshot>>,
  contentPath: string,
  paths?: Record<string, string>,
) => {
  if (!files.some((file) => themeRepositoryOwnershipForPath(file.path, contentPath) === 'PLATFORM')) return [];
  return validateThemeRepositoryImport(
    new Map(files.map((file) => [file.path, file.content])),
    snapshot,
    contentPath,
    themeRepositoryTemplateId(snapshot),
    paths,
  );
};

/**
 * Removes a site's Git connection, with its ledger, operations and audit (by
 * cascade). The removal is audited first and mirrored to the durable platform
 * event table, which outlives the connection. The revision it had reached is
 * kept on the site as `gitSettingsRevisionFloor`, in the same transaction as the
 * delete and read from the row the delete removed, so a save committed just
 * before it still counts: the next connection starts past it (#915).
 */
export const disconnectGitHub = async (projectId: string, actorUserId: string) => {
  await prisma.$transaction(async (tx) => {
    // Locks in the order a first connect takes them (the site, then its connection): a first connect waits for this
    // disconnect and reads the floor it leaves, and a second disconnect waits, then finds no connection (#915).
    await tx.$queryRaw`SELECT "id" FROM "project" WHERE "id" = ${projectId} FOR NO KEY UPDATE`;
    const [connection] = await tx.$queryRaw<Array<{ id: string; repository: string }>>`
      SELECT "id", "repository" FROM "git_connection" WHERE "projectId" = ${projectId} FOR UPDATE`;
    if (!connection) return;
    await tx.gitAuditEvent.create({ data: { connectionId: connection.id, projectId, actorUserId, action: 'connection.disconnected' } });
    await tx.platformEvent.create({
      data: { type: 'git_connection_disconnected', userId: actorUserId, projectId, metadata: { repository: connection.repository } },
    });
    const removed = await tx.$queryRaw<Array<{ settingsRevision: number }>>`
      DELETE FROM "git_connection" WHERE "id" = ${connection.id} AND "projectId" = ${projectId} RETURNING "settingsRevision"`;
    const revision = removed[0]?.settingsRevision;
    if (revision === undefined) return;
    // Raw, so the site's updatedAt doesn't move for a Git disconnect.
    await tx.$executeRaw`
      UPDATE "project" SET "gitSettingsRevisionFloor" = GREATEST("gitSettingsRevisionFloor", ${revision}) WHERE "id" = ${projectId}`;
  });
};

type SyncSettings = Pick<GitConnection, 'repository' | 'baseBranch' | 'headBranch' | 'contentPath'>;

const sameSyncSettings = (current: SyncSettings | undefined, original: SyncSettings) =>
  current?.repository === original.repository &&
  current.baseBranch === original.baseBranch &&
  current.headBranch === original.headBranch &&
  current.contentPath === original.contentPath;

const lockCurrentSettings = async (tx: Prisma.TransactionClient, connection: GitConnection) =>
  sameSyncSettings(await lockGitConnection(tx, connection.id), connection);

// A token rotation does not invalidate a completed read. Before writing with
// a credential from the claim, however, the settings revision must still match.
const requirePushSettings = async (connection: GitConnection) => {
  const current = await prisma.$transaction((tx) => lockGitConnection(tx, connection.id));
  if (!sameSyncSettings(current, connection) || current?.settingsRevision !== connection.settingsRevision)
    throw new GitSyncError('git:settings-changed');
};

const requireCurrentSettings = async (tx: Prisma.TransactionClient, connection: GitConnection) => {
  if (!(await lockCurrentSettings(tx, connection))) throw new GitSyncError('git:settings-changed');
};

export const connectGitHub = async (projectId: string, actorUserId: string, input: ConnectGitInput) => {
  const repository = normalizeRepository(input.repository);
  const baseBranch = normalizeGitBranch(input.baseBranch, 'Base branch');
  const headBranch = normalizeGitBranch(input.headBranch, 'Authoring branch');
  if (headBranch === baseBranch) throw badRequest('Use a dedicated authoring branch distinct from the base branch.');
  const contentPath = normalizeGitPath(input.contentPath);
  // The row and its PostgreSQL version must come from the same statement.
  // xmin is request-local: never return or persist it as a client revision.
  const [observed] = await prisma.$queryRaw<Array<GitConnection & { saveVersion: string }>>`
    SELECT *, xmin::text AS "saveVersion" FROM "git_connection" WHERE "projectId" = ${projectId}`;
  const existing = observed ?? null;
  const changed = () => conflict('The repository connection changed. Refresh and save again.');
  // A form loaded before another save committed carries that save's previous
  // revision (#876). The row version below only covers requests that overlap
  // this one; this covers a save that finished before it began. Checked
  // before GitHub is contacted, so a stale form costs nothing and writes nothing.
  if (input.expectedRevision !== undefined && (existing?.settingsRevision ?? null) !== input.expectedRevision) throw changed();
  if (!input.token && !existing?.credentialEncrypted) throw badRequest('A fine-grained GitHub token is required for the first connection.');
  const provider = input.token
    ? new GitHubProvider(input.token)
    : existing
      ? providerFor(existing)
      : (() => {
          throw badRequest('A fine-grained GitHub token is required for the first connection.');
        })();
  await provider.verifyWriteAccess(repository);
  const [baseSha, headSha] = await Promise.all([provider.getBranchSha(repository, baseBranch), provider.getBranchSha(repository, headBranch)]);
  if (!baseSha) throw badRequest(`Base branch ${baseBranch} was not found.`);
  const baselineRef = headSha ?? baseSha;
  const files = provider.listThemeRepositoryFiles
    ? await provider.listThemeRepositoryFiles(repository, baselineRef, contentPath)
    : await provider.listMarkdownFiles(repository, baselineRef, contentPath);
  const snapshot = await getCurrentSnapshot(projectId);
  const reconnect = reconnectPaths(snapshot, files, contentPath);
  if (
    existing &&
    existing.repository === repository &&
    existing.contentPath === contentPath &&
    existing.importBranchId === (input.importBranchId || null) &&
    existing.importLanguageId === (input.importLanguageId || null)
  ) {
    const stored = await prisma.gitFileState.findMany({ where: { connectionId: existing.id, ownership: 'SHARED', baseExists: true } });
    const present = new Set(files.map((file) => file.path));
    for (const state of stored) {
      if (state.pageId && Object.hasOwn(reconnect, state.pageId) && present.has(state.path) && validContentPath(state.path, contentPath))
        reconnect[state.pageId] = state.path;
    }
  }
  const repositoryIssues = remoteThemeRepositoryIssues(files, snapshot, contentPath, reconnect);
  if (repositoryIssues.length > 0) {
    throw badRequest(`Theme repository validation failed: ${repositoryIssues.map((issue) => issue.message).join(' ')}`);
  }
  const generatedSecret = existing?.webhookSecretEncrypted ? null : randomBytes(32).toString('hex');
  const update = {
    repository,
    baseBranch,
    headBranch,
    contentPath,
    importBranchId: input.importBranchId || null,
    importLanguageId: input.importLanguageId || null,
    ...(input.token ? { credentialEncrypted: encryptGitSecret(input.token), credentialFingerprint: gitCredentialFingerprint(input.token) } : {}),
    ...(generatedSecret ? { webhookSecretEncrypted: encryptGitSecret(generatedSecret) } : {}),
  };
  const settingsChanged = existing !== null && !sameSyncSettings(existing, update);
  const topologyChanged =
    settingsChanged ||
    (existing !== null && (existing.importBranchId !== update.importBranchId || existing.importLanguageId !== update.importLanguageId));
  // What was agreed is kept when only the token changes, so the commits it was read from are too.
  const readFrom = existing && !topologyChanged ? {} : { remoteBaseSha: baseSha, remoteHeadSha: headSha };
  // Provider reads finish before opening this transaction. Hold the row lock
  // through ledger initialization and audit, so success is one atomic commit.
  const connection = await prisma.$transaction(
    async (tx) => {
      let saved: GitConnection;
      if (existing) {
        // READ COMMITTED rechecks xmin after a competing writer releases its lock.
        // Timestamps can be equal; PostgreSQL row versions still differ.
        const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "git_connection"
        WHERE "id" = ${existing.id} AND "projectId" = ${projectId} AND xmin::text = ${existing.saveVersion}
        FOR UPDATE`;
        if (locked.length === 0) throw changed();
        saved = await tx.gitConnection.update({
          where: { id: existing.id, projectId },
          data: {
            ...update,
            ...readFrom,
            ...(settingsChanged && existing.lastSyncStatus === 'RUNNING' ? { lastSyncStatus: 'IDLE' } : {}),
            settingsRevision: { increment: 1 },
          },
        });
      } else {
        // A reconnect carries the revision on past the last disconnected connection's (#915), so a form left open
        // from before the disconnect (which still shows that connection's revision) is refused, never accepted.
        // The site's row lock makes a disconnect still in flight finish first, so the floor read here is the one it left.
        const [site] = await tx.$queryRaw<Array<{ gitSettingsRevisionFloor: number }>>`
          SELECT "gitSettingsRevisionFloor" FROM "project" WHERE "id" = ${projectId} FOR NO KEY UPDATE`;
        try {
          saved = await tx.gitConnection.create({
            data: {
              ...update,
              ...readFrom,
              settingsRevision: (site?.gitSettingsRevisionFloor ?? 0) + 1,
              projectId,
              provider: 'github',
              credentialEncrypted: update.credentialEncrypted as string,
              credentialFingerprint: update.credentialFingerprint as string,
              webhookSecretEncrypted: update.webhookSecretEncrypted as string,
              createdById: actorUserId,
            },
          });
        } catch (error) {
          // This create supplies no id; projectId is its only caller-provided
          // unique key. A simultaneous first connection must never update it.
          if (z.object({ code: z.literal('P2002') }).safeParse(error).success) throw changed();
          throw error;
        }
      }
      const sameFiles =
        existing?.repository === repository &&
        existing.contentPath === contentPath &&
        existing.importBranchId === saved.importBranchId &&
        existing.importLanguageId === saved.importLanguageId;
      const sameBase = sameFiles && existing.baseBranch === saved.baseBranch;
      if (topologyChanged) {
        // Keep shared links when switching branches to the same files.
        const contents = new Map(files.map((file) => [file.path, file.content]));
        const kept = sameFiles
          ? (await tx.gitFileState.findMany({ where: { connectionId: saved.id, ownership: 'SHARED', baseExists: true } }))
              .filter((state) => !neverImported(state) && contents.get(state.path) === state.baseContent)
              .map((state) => state.path)
          : [];
        await tx.gitFileState.deleteMany({ where: { connectionId: saved.id, ...(kept.length > 0 ? { path: { notIn: kept } } : {}) } });
      }
      await initializeFileStates(saved, files, tx, reconnect);
      if (topologyChanged) {
        // Take the shared ledger locks before the branch locks, as in apply.
        await tx.gitBranchAgreement.deleteMany({ where: { connectionId: saved.id, ...(sameBase && { branch: headBranch }) } });
      }
      await audit(
        saved,
        actorUserId,
        existing ? 'connection.updated' : 'connection.created',
        {
          provider: 'github',
          repository,
          baseBranch,
          headBranch,
          credentialRotated: Boolean(input.token && existing),
          // Selecting a different PR branch does not apply edits on either branch.
          ...(sameBase ? {} : { headBranchSha: headSha ?? '', baseBranchSha: baselineRef === baseSha ? baseSha : '' }),
        },
        tx,
      );
      return saved;
    },
    { ...GIT_APPLY_TRANSACTION, isolationLevel: 'ReadCommitted' },
  );
  return { connection: redactConnection(connection), webhookSecret: generatedSecret };
};

/** Verify the provider identity before repository configuration is exposed.
 * The credential is held only for this request and is never persisted here. */
export const authorizeGitHub = async (token: string) => new GitHubProvider(token).verifyIdentity();

const redactConnection = <T extends Pick<GitConnection, 'credentialEncrypted' | 'webhookSecretEncrypted' | 'lastSyncStatus' | 'lastSyncError'>>(
  connection: T,
) => {
  const { credentialEncrypted: _credential, webhookSecretEncrypted: _webhook, ...safe } = connection;
  return {
    ...safe,
    lastSyncError: publicGitFailure(connection.lastSyncError, connection.lastSyncStatus),
    credentialConfigured: Boolean(connection.credentialEncrypted),
    webhookConfigured: Boolean(connection.webhookSecretEncrypted),
  };
};

export const rotateConnectionWebhookSecret = async (projectId: string, actorUserId: string): Promise<string> => {
  const connection = await prisma.gitConnection.findUnique({ where: { projectId } });
  if (!connection) throw notFound('git connection', { projectId });
  const secret = randomBytes(32).toString('hex');
  await prisma.gitConnection.update({ where: { id: connection.id }, data: { webhookSecretEncrypted: encryptGitSecret(secret) } });
  await audit(connection, actorUserId, 'webhook.secret_rotated');
  return secret;
};

export const getConnectionWebhookSecret = (connection: { webhookSecretEncrypted: string | null }): string | null =>
  connection.webhookSecretEncrypted ? decryptGitSecret(connection.webhookSecretEncrypted) : null;

// Replaying a job or its idempotency key must never run the old request against the new repository.
const isFinished = (operation: { status: string; error: string | null }) =>
  operation.status === 'SUCCEEDED' || (operation.status === 'FAILED' && operation.error === 'git:settings-changed');

export const queueGitOperation = async (projectId: string, actorUserId: string | null, input: QueueGitInput) => {
  const connection = await prisma.gitConnection.findUnique({ where: { projectId } });
  if (!connection) throw notFound('git connection', { projectId });
  if (!/^[A-Za-z0-9._-]{8,160}$/.test(input.idempotencyKey)) throw badRequest('Provide an idempotency key between 8 and 160 safe characters.');
  if (input.kind === 'PUSH') {
    if (!input.commitMessage?.trim()) throw badRequest('A commit message is required.');
    if (!(input.authorName?.trim() && input.authorEmail?.trim())) throw badRequest('Commit author name and email are required.');
  }
  const hash = requestHash(input);
  const existing = await prisma.gitSyncOperation.findUnique({
    where: { connectionId_idempotencyKey: { connectionId: connection.id, idempotencyKey: input.idempotencyKey } },
    include: { conflicts: true },
  });
  if (existing) {
    if (existing.requestHash !== hash) throw badRequest('This idempotency key was already used with a different request.');
    if (!isFinished(existing) && existing.status !== 'RUNNING') {
      await createJob(
        QueueNames.GIT,
        { name: 'process-git-operation', data: { operationId: existing.id } },
        { jobId: `${existing.id}-retry-${Date.now()}` },
      );
    }
    return { ...existing, error: publicGitFailure(existing.error, existing.status) };
  }
  const operation = await prisma.gitSyncOperation.create({
    data: {
      connectionId: connection.id,
      kind: input.kind,
      status: 'QUEUED',
      idempotencyKey: input.idempotencyKey,
      requestHash: hash,
      requestedById: actorUserId,
      baseBranch: connection.baseBranch,
      headBranch: connection.headBranch,
      commitMessage: input.commitMessage?.trim(),
      authorName: input.authorName?.trim(),
      authorEmail: input.authorEmail?.trim(),
      request: input as unknown as Prisma.InputJsonValue,
    },
  });
  await createJob(QueueNames.GIT, { name: 'process-git-operation', data: { operationId: operation.id } }, { jobId: operation.id });
  await prisma.gitConnection.update({ where: { id: connection.id }, data: { lastSyncStatus: 'QUEUED', lastSyncError: null } });
  await audit(connection, actorUserId, `operation.${input.kind.toLowerCase()}.queued`, { operationId: operation.id });
  return operation;
};

type MergeEntry = {
  path: string;
  base: string | null;
  ours: string | null;
  theirs: string | null;
  pageId: string | null;
  ownership: ThemeRepositoryOwnership;
  /** Nobody touched the file on this branch since Nibleaf last read it: the recorded agreement stays as it is. */
  untouched?: boolean;
  flags?: Visibility;
  relative?: string;
};

const valueEqual = (a: string | null, b: string | null): boolean => a === b;
const mergeEntries = (
  states: Array<{ path: string; baseContent: string | null; baseExists: boolean; pageId: string | null; ownership: string }>,
  ours: Map<string, LocalRepositoryFile>,
  theirs: Map<string, RemoteFile>,
  contentPath: string,
  pageIdByPath: ReadonlyMap<string, string>,
  agreementPaths: Iterable<string>,
): MergeEntry[] => {
  const paths = new Set([...states.map((state) => state.path), ...ours.keys(), ...theirs.keys(), ...agreementPaths]);
  const stateByPath = new Map(states.map((state) => [state.path, state]));
  return [...paths].sort().map((path) => {
    const state = stateByPath.get(path);
    const ownership =
      (state?.ownership as ThemeRepositoryOwnership | undefined) ??
      ours.get(path)?.ownership ??
      themeRepositoryOwnershipForPath(path, contentPath) ??
      'SHARED';
    const localContent = ours.get(path)?.content ?? null;
    return {
      path,
      // An inactive former name still carries the last bytes agreed on main.
      base: state?.baseContent ?? null,
      // Once customer code has a ledger row, Nibleaf's newer scaffold is not
      // an authoring input. Preserve the recorded Git base, including a
      // tombstoned deletion, so a later push cannot resurrect the file.
      ours: repositoryOurs(ownership, state, localContent),
      theirs: theirs.get(path)?.content ?? null,
      pageId: pageIdByPath.get(path) ?? ours.get(path)?.page?.id ?? state?.pageId ?? null,
      ownership,
    };
  });
};

/** A branch as it was when Nibleaf last read it: its files' versions, or why there are none. */
type LastRead =
  | { kind: 'read'; sha: string; versions: ReadonlyMap<string, string>; fromBase?: boolean }
  /** Never read, as far as anything says. */
  | { kind: 'unread'; missingHistory?: boolean }
  | { kind: 'failed'; branch: string }
  /** The provider can't tell: the recorded agreement decides alone. */
  | { kind: 'unsupported' };

/**
 * The branch a sync reads, compared with that branch when Nibleaf last read it.
 * Old connections have one shared agreement. Use the last commit read on
 * each branch to recover what that branch contained before the change.
 *
 * Only a sync that finished moves the commit on. The connection's own shas say
 * nothing here: before #1105, saving its settings moved them past edits no
 * sync had seen.
 */
const lastReadVersions = async (
  provider: GitProviderClient,
  connection: GitConnection,
  operation: { baseBranch: string; headBranch: string },
  sourceBranch: string,
  otherPull?: number,
): Promise<LastRead> => {
  if (!provider.listFileVersions) return { kind: 'unsupported' };
  if (otherPull) {
    const last = await prisma.gitSyncOperation.findFirst({
      where: { connectionId: connection.id, kind: 'PULL', status: 'SUCCEEDED', pullRequestNo: otherPull, baseBranch: operation.baseBranch },
      orderBy: { completedAt: 'desc' },
      select: { remoteSha: true, request: true },
    });
    // A colleague's first pull can share the last base revision. Subsequent
    // pulls compare with the exact commit delivered for this PR number.
    if (!last) {
      const base = await lastReadVersions(provider, connection, operation, operation.baseBranch);
      return base.kind === 'read' ? { ...base, fromBase: true } : base;
    }
    const sha = (last.request as QueueGitInput | null)?.sourceSha ?? last.remoteSha;
    if (!sha) return { kind: 'unread', missingHistory: true };
    return readVersions(provider, connection.repository, sourceBranch, sha);
  }
  const isHead = sourceBranch === operation.headBranch;
  if (!isHead && sourceBranch !== operation.baseBranch) return { kind: 'unread' };
  const key = isHead ? 'headBranch' : 'baseBranch';
  const noted = await prisma.gitAuditEvent.findFirst({
    where: {
      connectionId: connection.id,
      AND: [{ metadata: { path: [key], equals: sourceBranch } }, { metadata: { path: [`${key}Sha`], string_starts_with: '' } }],
    },
    orderBy: { createdAt: 'desc' },
    select: { metadata: true },
  });
  const metadata = z.record(z.string(), z.unknown()).safeParse(noted?.metadata).data;
  const note = metadata?.[`${key}Sha`];
  const sha = typeof note === 'string' ? note : await lastReadBefore(connection, sourceBranch, isHead);
  // An empty marker explicitly records a branch never read. Missing history
  // on an older connection cannot establish that the branch was untouched.
  if (!sha) return { kind: 'unread', missingHistory: note !== '' };
  const read = await readVersions(provider, connection.repository, sourceBranch, sha);
  if (read.kind !== 'read' || !metadata?.skippedVersions) return read;
  // A successful sync advances the branch, but skipped files still compare
  // against their last accepted versions when they become readable again.
  const versions = new Map(read.versions);
  for (const [path, blob] of z.array(z.tuple([z.string(), z.string().nullable()])).safeParse(metadata.skippedVersions).data ?? []) {
    if (blob === null) versions.delete(path);
    else versions.set(path, blob);
  }
  return { ...read, versions };
};

const readVersions = async (provider: GitProviderClient, repository: string, branch: string, sha: string): Promise<LastRead> => {
  try {
    const versions = await provider.listFileVersions?.(repository, sha);
    if (versions) return { kind: 'read', sha, versions };
  } catch (error) {
    if (githubStatus(error) !== 404) throw error;
  }
  return { kind: 'failed', branch };
};

/** A connection from before #1105 left no note of what it read: its last finished sync of the branch says it. */
const lastReadBefore = async (connection: GitConnection, branch: string, isHead: boolean): Promise<string | null> => {
  // Not one of another repository the connection had.
  const moved = await prisma.gitAuditEvent.findFirst({
    where: {
      connectionId: connection.id,
      action: { in: ['connection.created', 'connection.updated'] },
      NOT: { metadata: { path: ['repository'], equals: connection.repository } },
    },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });
  const last = await prisma.gitSyncOperation.findFirst({
    where: {
      connectionId: connection.id,
      status: 'SUCCEEDED',
      ...(moved ? { createdAt: { gt: moved.createdAt } } : {}),
      OR: [{ kind: 'PULL', request: { path: ['sourceRef'], equals: branch } }, ...(isHead ? [{ kind: 'PUSH', headBranch: branch }] : [])],
    },
    orderBy: { completedAt: 'desc' },
    select: { remoteSha: true },
  });
  return last?.remoteSha ?? null;
};

type LocalRepository = Awaited<ReturnType<typeof localFiles>>;

/** Older pushes flattened folder indexes. Keep those parents only when a tracked child confirms the link. */
const trackedLandingPages = (local: LocalRepository, changes: GitContentChange[]) => {
  const detached = new Set(changes.flatMap((change) => (change.type === 'write' ? [] : [change.pageId])));
  const parents = new Set<string>();
  const flat = new Map<string, string>();
  const indexes = new Map<string, string>();
  const numbered = new Map<string, { file: string; id: string }>();
  for (const [id, state] of local.bindings) {
    if (detached.has(id) || local.pageIdByPath.get(state.path) !== id) continue;
    const page = local.observed.get(id);
    const relative = local.locate(state.path)?.relative;
    if (page?.kind !== 'PAGE' || !relative) continue;
    const parent = page.parentId && local.observed.get(page.parentId);
    if (parent && relative.startsWith(`${parent.path}/`)) parents.add(parent.id);
    if (relative === page.path) flat.set(relative, page.id);
    if (!/\/index$/i.test(relative)) continue;
    const folder = relative.slice(0, -'/index'.length);
    const address = importAddress(relative);
    if (page.path === address) indexes.set(folder, page.id);
    else if (isNumberedAddress(page.path, address)) {
      // Match the file order used for new indexes if every address was taken.
      const prior = numbered.get(folder);
      if (!prior || state.path < prior.file) numbered.set(folder, { file: state.path, id: page.id });
    }
  }
  for (const [folder, id] of flat) if (parents.has(id)) indexes.set(folder, id);
  for (const [folder, page] of numbered) if (!indexes.has(folder)) indexes.set(folder, page.id);
  return indexes;
};

/** Settles what the recorded agreement alone gets wrong, before anything is compared. */
const settleEntries = (
  entries: MergeEntry[],
  states: ReadonlyMap<string, { pageId: string | null; baseExists: boolean }>,
  local: LocalRepository,
  theirs: ReadonlyMap<string, RemoteFile>,
  lastRead: LastRead,
  kind: string,
  branch: BranchSnapshot,
  firstBaseRead: boolean,
): MergeEntry[] => {
  // Pages a file could stand for although no row links them: the repository was disconnected and connected again.
  const linked = new Set([...states].flatMap(([path, state]) => (state.baseExists && state.pageId && theirs.has(path) ? [state.pageId] : [])));
  const unlinked = new Map<string, AuthoringPage[]>();
  for (const [path, { page }] of local.files) {
    if (!page || theirs.has(path) || linked.has(page.id)) continue;
    const key = addressKey(page.path);
    unlinked.set(key, [...(unlinked.get(key) ?? []), page]);
  }
  // A page at the file's own address first: `guide` and `guide-2` can hold the same text.
  const matched = new Map<string, AuthoringPage>();
  for (const exact of [true, false]) {
    for (const { path, ownership, base, theirs: content } of entries) {
      // Base-only Markdown needs the PR comparison even for identical text.
      if (firstBaseRead && kind === 'PULL' && /\.md$/i.test(path)) continue;
      if (matched.has(path) || ownership !== 'SHARED' || base !== null || content === null || local.files.get(path)?.page) continue;
      const location = local.locate(path);
      if (!location) continue;
      const address = importAddress(location.relative);
      const candidates = unlinked.get(addressKey(address)) ?? [];
      const index = candidates.findIndex(
        (page) => (exact ? page.path === address : isNumberedAddress(page.path, address)) && readsAsText(content, location.relative, page),
      );
      const [match] = index === -1 ? [] : candidates.splice(index, 1);
      if (match) matched.set(path, match);
    }
  }
  const rebound = new Set([...matched.values()].map((page) => page.id));
  return entries.flatMap((entry): MergeEntry[] => {
    if (entry.theirs === null && entry.pageId && rebound.has(entry.pageId)) return [{ ...entry, ours: null, pageId: null }];
    const known = states.has(entry.path);
    const before = lastRead.kind === 'read' ? lastRead.versions.get(entry.path) : undefined;
    // On a branch that was never read, a file that is missing was not deleted as far as Nibleaf knows.
    const same =
      known &&
      (lastRead.kind === 'read'
        ? before === theirs.get(entry.path)?.sha
        : lastRead.kind === 'unread' && !(lastRead.missingHistory && entry.ownership === 'SHARED') && entry.theirs === null && entry.base !== null);
    if (entry.ownership === 'CUSTOMER') {
      // Always as in Git, but what the pull request adds isn't deleted because the base branch lacks it so far.
      return [same ? { ...entry, base: entry.theirs, ours: entry.theirs, untouched: true } : entry];
    }
    if (entry.ownership === 'SHARED') {
      const location = local.locate(entry.path);
      // Another version or language: an import refuses a new one (#1114); otherwise it is not this connection's file.
      if (!location) return known || kind === 'PUSH' ? [] : [entry];
      // Restoring from Trash creates a new proposal, even if the branch used to contain the same bytes.
      if (!known && entry.theirs === null && entry.ours !== null) return [entry];
      const prior = branch.get(entry.path);
      if (prior !== undefined) {
        // A file unchanged on this branch cannot undo work accepted on another.
        if (prior === entry.theirs) return [{ ...entry, base: prior, untouched: true }];
        // A PR landed while editing continued. The shared text is now on both branches.
        if (known && entry.theirs === entry.base) return [entry];
        return [{ ...entry, base: prior }];
      }
      if (entry.theirs !== null && (entry.base === null || (firstBaseRead && entry.theirs !== entry.ours && entry.theirs !== entry.base))) {
        const { theirs: content } = entry;
        const page = local.files.get(entry.path)?.page;
        if (page && readsAsText(content, location.relative, page)) return [{ ...entry, base: content }];
        if (entry.base !== null) return [entry];
        if (page && !known) return [entry];
        if (!page) {
          const match = matched.get(entry.path);
          return [match ? { ...entry, base: content, ours: linkedContent(match, content, location.relative), pageId: match.id } : entry];
        }
      }
    }
    if (same) return [{ ...entry, base: entry.theirs, untouched: true }];
    // A new file where a deleted page's file was.
    if (known && lastRead.kind === 'read' && before === undefined && entry.ownership === 'SHARED' && entry.ours === null) {
      return [{ ...entry, base: null }];
    }
    return [entry];
  });
};

/** A first read of main has no ledger for files absent from the PR at connect.
 * Only compare paths already read from main, never follow a provider path. */
const settleBaseOnlyFiles = async (
  provider: GitProviderClient,
  connection: GitConnection,
  baseSha: string,
  unmatched: MergeEntry[],
  theirs: ReadonlyMap<string, RemoteFile>,
  local: LocalRepository,
  states: ReadonlyMap<string, GitFileState>,
  operationId: string,
  conflicts: ReadonlyMap<string, GitConflict>,
) => {
  const uncertain = new Set<string>();
  if (!unmatched.length) return uncertain;
  // An empty first import has nothing to restore. After a disconnect the
  // settings revision increases even when the writer deleted the last page.
  if (
    connection.settingsRevision === 1 &&
    !local.observed.size &&
    !(await prisma.gitSyncOperation.findFirst({ where: { connectionId: connection.id, status: 'SUCCEEDED' }, select: { id: true } }))
  )
    return uncertain;

  const head = connection.remoteHeadSha;
  const removed =
    head && head !== baseSha
      ? await provider.listRemovedFiles?.(connection.repository, baseSha, head).catch(() => {
          log.warn({ operationId, reason: 'compare_failed' }, 'Git comparison unavailable');
          return null;
        })
      : null;
  const occupied = new Map(Array.from(local.observed.values(), (page) => [page.path, page]));
  const candidates = new Map<string, AuthoringPage[]>();
  const generated = pageFiles(local);
  for (const [path, { page }] of local.files) {
    if (!page || theirs.has(path) || !/\.mdx$/i.test(path)) continue;
    const key = addressKey(page.path);
    candidates.set(key, [...(candidates.get(key) ?? []), page]);
  }
  const byPage = new Map<AuthoringPage, MergeEntry | null>();
  let versions: ReadonlyMap<string, string> | null | undefined;
  for (const entry of unmatched) {
    const removal = removed?.get(entry.path);
    if (removed && !removal) {
      // Import an upstream addition independently unless the writer already
      // chose between it and a draft. Rebuild that match from current text.
      const conflict = conflicts.get(entry.path);
      if (conflict?.status !== 'RESOLVED' || conflict.oursContent === null) continue;
    } else if (removal?.oldSha && removal.oldSha === theirs.get(entry.path)?.sha) entry.base = entry.theirs;
    else uncertain.add(entry.path);
    if (!/\.md$/i.test(entry.path)) continue;
    const location = local.locate(entry.path);
    if (!location) continue;
    const address = importAddress(location.relative);
    const matches = (candidates.get(addressKey(address)) ?? []).filter((page) =>
      isNumberedAddress(page.path, address, { occupied, relative: location.relative }),
    );
    const page = matches.length === 1 ? matches[0] : undefined;
    const file = page && generated.get(page.id);
    if (!page || !file || (removal?.renamedTo && removal.renamedTo.path !== file)) continue;
    const state = states.get(file);
    if (!state?.baseExists || state.pageId !== page.id) {
      // A draft edited before reconnect has no agreement. Verify the rename
      // against the pinned PR tree, looking up only the locally generated path.
      if (!head || !removal?.renamedTo) continue;
      if (versions === undefined) versions = (await provider.listFileVersions?.(connection.repository, head).catch(() => null)) ?? null;
      if (versions?.get(file) !== removal.renamedTo.sha) continue;
    }
    byPage.set(page, byPage.has(page) ? null : entry);
  }
  for (const [page, entry] of byPage) {
    if (entry?.theirs == null) continue;
    const location = local.locate(entry.path);
    if (!location) continue;
    uncertain.delete(entry.path);
    entry.pageId = page.id;
    if (readsAsText(entry.theirs, location.relative, page)) entry.base = entry.theirs;
    else {
      entry.base = null;
      entry.ours = serializeGitPage(page);
    }
  }
  return uncertain;
};

/** A rename has two entries for one page. Carry restrictions from its old file to the replacement. */
const prepareVisibility = (
  entries: MergeEntry[],
  states: ReadonlyMap<string, GitFileState>,
  local: LocalRepository,
  kind: string,
  lastRead: LastRead,
) => {
  const hiddenAddresses = new Set([...local.observed.values()].filter((page) => page.kind === 'PAGE' && page.hidden).map((page) => page.path));
  const byPage = new Map<string, Visibility>();
  for (const entry of entries) {
    if (entry.ownership !== 'SHARED') continue;
    const state = states.get(entry.path);
    const page = entry.pageId ? local.observed.get(entry.pageId) : undefined;
    if (entry.theirs === null) {
      // Deleting a file also compares text alone. A dashboard visibility change is not a competing text edit.
      if (page && entry.base !== null && (page.hidden || pageNoindex(page.config) || Object.keys(gitVisibility(entry.base)).length)) {
        entry.relative = local.locate(entry.path)?.relative;
      }
      continue;
    }
    const incoming = gitVisibility(entry.theirs);
    // Only a restricted agreement written by a visibility-aware sync has the remote blob alone.
    const previous = state?.remoteBlobSha && !state.baseBlobSha && state.pageId === page?.id ? gitVisibility(state.baseContent ?? '') : {};
    const flags = page ? settleVisibility(page, previous, incoming) : incoming;
    if (flags.restrictionRemoved && (lastRead.kind !== 'read' || lastRead.versions.get(entry.path) !== state?.remoteBlobSha || entry.untouched))
      delete flags.restrictionRemoved;
    if (!entry.pageId && !state?.baseExists) {
      const location = local.locate(entry.path);
      if (location && hiddenAddresses.has(importAddress(location.relative))) flags.hidden = true;
    }
    if (entry.pageId && !page) {
      const moved = local.snapshot.pages.find((candidate) => candidate.id === entry.pageId);
      if (moved?.hidden) flags.hidden = true;
      if (pageNoindex(moved?.config)) flags.noindex = true;
    }
    if (!(Object.keys(flags).length || previous.hidden || previous.noindex || incoming.hidden || incoming.noindex)) continue;
    entry.flags = flags;
    if (page) byPage.set(page.id, { ...byPage.get(page.id), ...flags });
  }
  for (const entry of entries) {
    if (entry.ownership !== 'SHARED' || !entry.pageId) continue;
    const page = local.observed.get(entry.pageId);
    const flags = kind === 'PULL' ? entry.flags : byPage.get(entry.pageId);
    if (!page || !flags) continue;
    entry.flags = flags;
    entry.relative = local.locate(entry.path)?.relative;
    // A broken header cannot tell us whether the page title or other settings changed.
    // Keep the author's bytes when the body is still the same.
    if (
      flags.unreadable &&
      entry.theirs !== null &&
      entry.ours !== null &&
      serializeGitPage({ ...page, content: readGitFile(entry.theirs).body }) === entry.ours
    )
      entry.ours = entry.theirs;
    if (kind === 'PULL' && entry.ours === null && entry.theirs !== null) entry.ours = serializeGitPage(page);
  }
};

/** Compare page text alone, then use the original bytes of the winning side. */
const reconcileEntry = (entry: MergeEntry) => {
  const { base, ours, theirs, relative } = entry;
  if (!relative) return reconcileOwnedFile(entry.ownership, base, ours, theirs);
  const text = (raw: string | null) => (raw === null ? null : serializeGitPage({ ...newPage(raw, relative), hidden: false, config: null }));
  const result = reconcileOwnedFile(entry.ownership, text(base), text(ours), text(theirs));
  return { ...result, content: result.conflict ? null : result.source === 'ours' ? ours : theirs };
};
const hasConflict = (entry: MergeEntry): boolean => reconcileEntry(entry).conflict;
const chosenContent = (entry: MergeEntry): string | null => reconcileEntry(entry).content;

/** Apply the dashboard settings after text reconciliation, including explicit conflict answers. */
const applyVisibility = (entries: MergeEntry[], target: Map<string, string | null>, local: LocalRepository, kind: string) => {
  for (const entry of entries) {
    const raw = target.get(entry.path);
    if (raw == null || !entry.relative || !entry.pageId || !entry.flags) continue;
    const page = local.observed.get(entry.pageId);
    if (!page) continue;
    const { hidden = false, noindex = false } = entry.flags;
    const sameText = readsAsText(raw, entry.relative, page);
    if (kind === 'PULL' && sameText && hidden === page.hidden && noindex === pageNoindex(page.config)) {
      target.set(entry.path, entry.ours);
      continue;
    }
    if (kind === 'PULL') continue;
    const written = gitVisibility(raw);
    if (written.unreadable && raw === entry.theirs) continue;
    if (Boolean(written.hidden) !== hidden || Boolean(written.noindex) !== noindex) {
      const source = sameText ? page : newPage(raw, entry.relative, page.icon);
      target.set(entry.path, serializeGitPage({ ...source, hidden, config: { seo: { noindex } } }));
    }
  }
};

/** Pages by id, with the file each is written to. */
const pageFiles = (local: LocalRepository): ReadonlyMap<string, string> => new Map([...local.pageIdByPath].map(([path, pageId]) => [pageId, path]));

/** The file this one is renamed to: its page has another file now. */
const replacementOf = (entry: MergeEntry, files: ReadonlyMap<string, string>): string | undefined =>
  entry.ownership === 'SHARED' && entry.ours === null && entry.theirs !== null && entry.pageId ? files.get(entry.pageId) : undefined;

/**
 * A move deletes the old file. When this sync does not write the new file, whatever
 * the reason, the deletion would take the page out of the repository: the
 * person decides instead. `blocked` says why, by path.
 */
const askAboutUnwrittenReplacements = (
  entries: MergeEntry[],
  local: LocalRepository,
  unreadable: ReadonlySet<string>,
): { entries: MergeEntry[]; blocked: Map<string, Rename> } => {
  const files = pageFiles(local);
  const written = new Map(entries.map((entry) => [entry.path, entry]));
  const blocked = new Map<string, Rename>();
  const asked = entries.map((entry): MergeEntry => {
    const replacement = replacementOf(entry, files);
    if (!replacement || !(hasConflict(entry) || chosenContent(entry) === null)) return entry;
    const binding = entry.pageId ? local.bindings.get(entry.pageId) : undefined;
    if (binding?.path === entry.path && entry.theirs !== binding.baseContent) blocked.set(entry.path, ['linked', entry.path, replacement]);
    const destination = written.get(replacement);
    if (destination) {
      if (destination.theirs !== null && !local.vacated.has(replacement)) blocked.set(replacement, ['occupied', entry.path, replacement]);
      return entry;
    }
    const page = local.files.get(replacement)?.page;
    if (!page) {
      blocked.set(entry.path, ['moved', entry.path, replacement]);
      // The file no longer stands for that page: kept, it gets its own.
      return { ...entry, pageId: null };
    }
    // The page's text can stay in the file it came from.
    const ours = serializeGitPage(page);
    if (ours !== entry.theirs) {
      blocked.set(entry.path, [unreadable.has(replacement) ? 'large' : 'unwritten', entry.path, replacement]);
    }
    return { ...entry, ours };
  });
  return { entries: asked, blocked };
};

/**
 * After the answers: a file whose replacement ends up holding Git's own text,
 * or deleted, was not replaced. It stays, and gets a page of its own.
 */
const keepUnreplacedFiles = (
  entries: MergeEntry[],
  target: Map<string, string | null>,
  resolutions: ReadonlyMap<string, string | null>,
  local: LocalRepository,
): MergeEntry[] => {
  const files = pageFiles(local);
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  return entries.map((entry) => {
    const replacement = byPath.get(replacementOf(entry, files) ?? '');
    // A person who wrote or deleted this very file has decided.
    if (!replacement || resolutions.get(entry.path) === 'CUSTOM') return entry;
    const content = target.get(replacement.path) ?? null;
    const keptGit =
      resolutions.get(replacement.path) === 'THEIRS' ||
      (resolutions.has(replacement.path) && content === replacement.theirs && content !== replacement.ours);
    if (content !== null && !keptGit) return entry;
    target.set(entry.path, entry.theirs);
    return { ...entry, pageId: null };
  });
};

// Count all content files, even in languages and versions this connection does not write.
const uniqueBlobs = (versions: Iterable<[string, string]>, contentPath: string) => {
  const paths = new Map<string, string | null>();
  for (const [path, sha] of versions) {
    if (themeRepositoryOwnershipForPath(path, contentPath) === 'SHARED') paths.set(sha, paths.has(sha) ? null : path);
  }
  return paths;
};

/** Only an unchanged, unique file removed at one address and added at another can move a page. */
const upstreamMoves = (
  entries: MergeEntry[],
  states: ReadonlyMap<string, GitFileState>,
  lastRead: LastRead,
  remote: ReadonlyMap<string, RemoteFile>,
  local: LocalRepository,
  contentPath: string,
) => {
  const moves = new Map<string, { from: string; pageId: string; title: string }>();
  if (lastRead.kind !== 'read') return moves;
  const before = uniqueBlobs(lastRead.versions, contentPath);
  const after = uniqueBlobs(
    Array.from(remote, ([path, file]) => [path, file.sha]),
    contentPath,
  );
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  const files = pageFiles(local);
  const occupied = new Map(Array.from(local.observed.values(), (page) => [page.path, page]));
  // An existing Markdown link can share a page with its generated MDX.
  // Only a new match during this sync competes for the move.
  const matched = new Set(
    entries.flatMap((entry) => (entry.pageId && entry.theirs !== null && states.get(entry.path)?.pageId !== entry.pageId ? [entry.pageId] : [])),
  );
  for (const [sha, from] of before) {
    const path = after.get(sha);
    if (!from || !path || remote.has(from) || lastRead.versions.has(path)) continue;
    const next = local.locate(path);
    if (!next) continue;
    const source = byPath.get(from);
    const destination = byPath.get(path);
    if (!source?.pageId || source.base === null || source.theirs !== null || source.untouched || states.get(from)?.pageId !== source.pageId) continue;
    if (matched.has(source.pageId)) continue;
    if (!destination || destination.pageId || destination.base !== null || destination.theirs !== source.base || destination.ours !== null) continue;
    const page = local.observed.get(source.pageId);
    const location = local.locate(from);
    if (!page || !location || !page.content.trim() || !readsAsText(source.base, location.relative, page)) continue;
    // Imported Markdown may have a generated .mdx name and a normalized header.
    // Compare the unchanged page under its original name and bytes, exactly once.
    const generated = byPath.get(files.get(page.id) ?? '');
    if (!generated || (generated !== source && (generated.base !== null || generated.theirs !== null))) continue;
    if (generated !== source) {
      const address = importAddress(location.relative);
      if (!isNumberedAddress(page.path, address, { occupied, relative: location.relative })) continue;
      generated.ours = null;
      generated.pageId = null;
    }
    source.ours = source.base;
    moves.set(path, { from, pageId: page.id, title: newPage(source.base, next.relative, page.icon).title });
  }
  return moves;
};

const changedFileSummary = (entries: MergeEntry[], target: Map<string, string | null>, compare: 'ours' | 'theirs') =>
  entries
    .filter((entry) => !valueEqual(target.get(entry.path) ?? null, entry[compare]))
    .map((entry) => ({
      path: entry.path,
      status: entry[compare] === null ? 'added' : target.get(entry.path) === null ? 'deleted' : 'modified',
    }));

const MAX_LISTED_FILES = 200;

/** GitHub refuses a pull request description over 65,536 characters. */
const pullRequestBody = (
  operation: { id: string },
  request: QueueGitInput,
  changes: Array<{ path: string; status: string }>,
  previewUrl?: string,
): string =>
  [
    request.pullRequestBody?.trim() || 'Draft documentation changes authored in Nibleaf.',
    '',
    ...(previewUrl ? [`Preview: ${previewUrl}`, ''] : []),
    '### Changed files',
    ...changes.slice(0, MAX_LISTED_FILES).map((file) => `- \`${file.path}\` — ${file.status}`),
    ...(changes.length > MAX_LISTED_FILES ? [`- and ${changes.length - MAX_LISTED_FILES} more`] : []),
    '',
    `_Idempotent Nibleaf operation: ${operation.id}_`,
  ].join('\n');

const previewSnapshot = async (connection: { projectId: string }) => gitPreviewSnapshot(await getCurrentSnapshot(connection.projectId));

/** Ends every live preview of a pull request, except `keepId`. */
const retirePreviews = (tx: Prisma.TransactionClient, pullRequestId: string, keepId?: string) =>
  tx.gitPreview.updateMany({ where: { pullRequestId, status: 'READY', id: { not: keepId } }, data: { status: 'SUPERSEDED' } });

/**
 * The live preview of a pull request's commit, made now if there is none. A
 * pull request has one live preview: a new one ends those before it once it is
 * ready, so a failed build leaves the last good one. A link that has ended is
 * never used again: the commit's next preview is a new row with a new token.
 * Another pull request's previews are never touched, at the same commit too.
 */
const upsertPreview = async (connection: { id: string; projectId: string }, sourceSha: string, pullRequest: { id: string; state: string }) => {
  // Saving the pull request as closed has ended its previews.
  if (pullRequest.state === 'closed') return null;
  // A connection has one row for each `sourceSha`, but a commit can have several previews: of two pull requests, or
  // after one has ended. So the commit is stored with the pull request and a part of its own; older rows hold it bare.
  const scope = `${sourceSha}:${pullRequest.id}:`;
  const newest = await newestPreviews([pullRequest.id]);
  // Only the newest can be used again: an older ready one, left by an earlier version, has ended.
  const existing = await prisma.gitPreview.findFirst({
    where: { id: { in: [...newest] }, OR: [{ sourceSha }, { sourceSha: { startsWith: scope } }] },
    select: { id: true, status: true, url: true, completedAt: true, createdAt: true },
  });
  if (existing && isLivePreview(existing, pullRequest, newest)) {
    // Earlier ones can be left from a version that did not end them.
    await retirePreviews(prisma, pullRequest.id, existing.id);
    return existing;
  }
  const preview = await prisma.gitPreview.create({
    data: {
      projectId: connection.projectId,
      connectionId: connection.id,
      pullRequestId: pullRequest.id,
      sourceSha: `${scope}${randomUUID()}`,
      token: previewToken(),
      status: 'BUILDING',
      startedAt: new Date(),
    },
  });
  try {
    const snapshot = await previewSnapshot(connection);
    return await prisma.$transaction(async (tx) => {
      // Closing takes this row first too, so a pull request that closes meanwhile is seen here or retires this preview.
      const [pull] = await tx.$queryRaw<Array<{ state: string }>>`SELECT "state" FROM "git_pull_request" WHERE "id" = ${pullRequest.id} FOR UPDATE`;
      await retirePreviews(tx, pullRequest.id);
      const open = pull !== undefined && pull.state !== 'closed';
      return tx.gitPreview.update({
        where: { id: preview.id },
        data: {
          status: open ? 'READY' : 'SUPERSEDED',
          snapshot: snapshot as unknown as Prisma.InputJsonValue,
          url: open ? `/git-preview/${preview.token}` : null,
          completedAt: new Date(),
        },
      });
    });
  } catch (error) {
    await prisma.gitPreview.update({
      where: { id: preview.id },
      data: { status: 'FAILED', error: gitFailure(error).stored, completedAt: new Date() },
    });
    throw error;
  }
};

/** How many times a sync asks GitHub about a pull request that keeps changing meanwhile. */
const MAX_PULL_REQUEST_READS = 5;

// An unseen number needs a row for a concurrent close webhook to lock.
// Keep it out of branch decisions and the workspace until GitHub confirms it.
const storePullAnswer = async (connection: { id: string; repository: string }, seen: GitPullRequest | null, remote: RemotePullRequest, sha = '') => {
  const connectionId = connection.id;
  const { number } = remote;
  const data = {
    url: remote.url,
    title: remote.title,
    state: remote.state,
    draft: remote.draft,
    baseBranch: remote.baseBranch,
    headBranch: remote.headBranch,
    headRepository: remote.headRepository,
    headSha: remote.headSha || sha,
  };
  return prisma.$transaction(async (tx) => {
    await lockGitConnection(tx, connectionId);
    if (!seen) {
      const existing = await tx.gitPullRequest.findUnique({ where: { connectionId_number: { connectionId, number } } });
      return existing ?? tx.gitPullRequest.create({ data: { ...data, connectionId, number, state: 'pending' } });
    }
    const { id, state, lastSyncedAt } = seen;
    const [pull] = await tx.gitPullRequest.updateManyAndReturn({
      where: { id, number, state, lastSyncedAt },
      data: { ...data, lastSyncedAt: new Date() },
    });
    if (!pull) return null;
    if (state === 'closed' || pull.state === 'closed') await retirePreviews(tx, id);
    if (pull.state === 'closed') await clearClosedBranch(tx, connection, pull);
    return pull;
  });
};

// A close recorded since GitHub was asked takes precedence. Ask again to
// distinguish a stale answer from a pull request that has since reopened.
const savePullRequest = async (
  connection: { id: string; repository: string },
  provider: GitProviderClient,
  stored: GitPullRequest | null,
  answer: RemotePullRequest,
  sha = '',
) => {
  const { number } = answer;
  const where = { connectionId_number: { connectionId: connection.id, number } };
  let seen = stored;
  let remote = answer;
  for (let read = 1; ; read++) {
    const saved = await storePullAnswer(connection, seen, remote, sha);
    if (seen && saved) return { pull: saved, publicRepository: remote.publicRepository };
    if (read === MAX_PULL_REQUEST_READS) throw conflict('The pull request kept changing on GitHub during the sync. Run the sync again.');
    seen = saved ?? (await prisma.gitPullRequest.findUnique({ where }));
    remote = await provider.getPullRequest(connection.repository, number);
  }
};

// Other open numbers can be forks or use a different base. Only GitHub can
// confirm a close. Failed reads leave those rows eligible for the next sync.
const refreshOlderPulls = async (connection: GitConnection, provider: GitProviderClient, pull: GitPullRequest) => {
  if (pull.state !== 'open') return;
  const older = await prisma.gitPullRequest.findMany({
    where: { connectionId: connection.id, headBranch: pull.headBranch, state: 'open', number: { lt: pull.number } },
  });
  for (const prior of older) {
    const remote = await provider.getPullRequest(connection.repository, prior.number).catch(() => null);
    if (remote) await storePullAnswer(connection, prior, remote);
  }
};

const upsertPullRequest = async (
  operation: { id: string; request: unknown; commitMessage: string | null; headBranch: string; baseBranch: string },
  connection: { id: string; projectId: string; repository: string; importBranchId: string | null },
  provider: GitProviderClient,
  sha: string,
  changes: Array<{ path: string; status: string }>,
) => {
  const request = (operation.request ?? {}) as unknown as QueueGitInput;
  if (request.createPullRequest !== true) return null;
  const candidates = await prisma.gitPullRequest.findMany({
    where: { connectionId: connection.id, headBranch: operation.headBranch, state: 'open' },
  });
  const answer = await provider.upsertDraftPullRequest({
    repository: connection.repository,
    baseBranch: operation.baseBranch,
    headBranch: operation.headBranch,
    title: request.pullRequestTitle?.trim() || operation.commitMessage || 'Update documentation',
    body: pullRequestBody(operation, request, changes),
  });
  const stored = candidates.find((candidate) => candidate.number === answer.number);
  return savePullRequest(connection, provider, stored ?? null, answer, sha);
};

const EDIT_REQUEUE_BASE_DELAY_MS = 5000;

/**
 * The apply rolled back because pages changed after the merge read them.
 * Re-read those pages and record conflicts for the writer where they now
 * really conflict with Git; otherwise run the operation again, with
 * backoff and a small cap so a constantly edited page cannot loop it against
 * the provider. A PUSH that already updated the remote branch forgets its
 * commit, so the next run commits only what is still new.
 */
const surfaceConcurrentEdits = async (
  operation: { id: string; kind: string; requestedById: string | null },
  connection: GitConnection,
  entries: MergeEntry[],
  paths: string[],
  remoteBranchUpdated: boolean,
  readLocal: () => Promise<LocalRepository>,
  conflictError: (open: ReadonlySet<string>, fresh: LocalRepository) => string,
): Promise<void> => {
  const fresh = await readLocal();
  const entryByPath = new Map(entries.map((entry) => [entry.path, entry]));
  const conflicted = paths.flatMap((path) => {
    const entry = entryByPath.get(path);
    if (!entry) return [];
    const current = { ...entry, ours: fresh.files.get(path)?.content ?? null };
    return hasConflict(current) ? [current] : [];
  });
  const forgetCommit = remoteBranchUpdated ? { remoteSha: null } : {};
  if (conflicted.length === 0) {
    const requeues = await prisma.gitAuditEvent.count({
      where: { connectionId: connection.id, action: 'operation.requeued_after_edit', metadata: { path: ['operationId'], equals: operation.id } },
    });
    await prisma.$transaction(async (tx) => {
      await requireCurrentSettings(tx, connection);
      if (requeues >= MAX_EDIT_REQUEUES) throw new GitSyncError('git:editing');
      await tx.gitConnection.update({ where: { id: connection.id }, data: { lastSyncStatus: 'QUEUED', lastSyncError: null } });
      await tx.gitSyncOperation.update({ where: { id: operation.id }, data: { status: 'QUEUED', completedAt: null, ...forgetCommit } });
    }, GIT_APPLY_TRANSACTION);
    await createJob(
      QueueNames.GIT,
      { name: 'process-git-operation', data: { operationId: operation.id } },
      { jobId: `${operation.id}-edited-${requeues + 1}`, delay: EDIT_REQUEUE_BASE_DELAY_MS * 2 ** requeues },
    );
    await audit(connection, operation.requestedById, 'operation.requeued_after_edit', {
      operationId: operation.id,
      files: paths.length,
      attempt: requeues + 1,
    });
    return;
  }
  const snapshot = (entry: MergeEntry) => ({ baseContent: entry.base, oursContent: entry.ours, theirsContent: entry.theirs });
  const error = conflictError(new Set(conflicted.map((entry) => entry.path)), fresh);
  await prisma.$transaction(async (tx) => {
    await requireCurrentSettings(tx, connection);
    await tx.gitConnection.update({ where: { id: connection.id }, data: { lastSyncStatus: 'CONFLICT', lastSyncError: error } });
    // Take the operation lock before changing any conflict snapshot.
    await tx.gitSyncOperation.update({
      where: { id: operation.id, status: 'RUNNING' },
      data: { status: 'CONFLICT', error, completedAt: null, ...forgetCommit },
    });
    for (const entry of conflicted) {
      await tx.gitConflict.upsert({
        where: { operationId_path: { operationId: operation.id, path: entry.path } },
        create: { operationId: operation.id, path: entry.path, ...snapshot(entry) },
        update: { ...snapshot(entry), status: 'OPEN', resolution: null, resolvedContent: null, resolvedById: null, resolvedAt: null },
      });
    }
  }, GIT_APPLY_TRANSACTION);
  await audit(connection, operation.requestedById, 'operation.conflict_detected', {
    operationId: operation.id,
    files: conflicted.length,
    reason: 'edited_during_sync',
  });
};

class GitOperationBusyError extends Error {
  constructor(connectionId: string) {
    super(`Another Git operation is already running for connection ${connectionId}.`);
    this.name = 'GitOperationBusyError';
  }
}

/**
 * Claim one operation while holding a serializable transaction on its
 * connection. The RUNNING row is the durable mutex: PostgreSQL aborts one side
 * of concurrent write-skew claims, while a sufficiently old row can be
 * recovered after the API or worker process disappears mid-operation.
 */
const claimGitOperation = async (operationId: string) => {
  try {
    return await prisma.$transaction(
      async (tx) => {
        const operation = await tx.gitSyncOperation.findUnique({
          where: { id: operationId },
          include: { connection: true, conflicts: true },
        });
        if (!operation) throw notFound('git operation', { id: operationId });
        if (isFinished(operation)) return null;

        const now = new Date();
        const staleBefore = new Date(now.getTime() - GIT_OPERATION_CLAIM_TIMEOUT);
        const active = await tx.gitSyncOperation.findFirst({
          where: { connectionId: operation.connectionId, status: 'RUNNING', id: { not: operation.id } },
          select: { id: true, startedAt: true },
        });
        if (active?.startedAt && active.startedAt > staleBefore) throw new GitOperationBusyError(operation.connectionId);
        if (operation.status === 'RUNNING' && operation.startedAt && operation.startedAt > staleBefore) {
          throw new GitOperationBusyError(operation.connectionId);
        }
        await lockGitConnection(tx, operation.connectionId);
        if (active) {
          const released = await tx.gitSyncOperation.updateMany({
            where: {
              id: active.id,
              status: 'RUNNING',
              ...(active.startedAt ? { startedAt: { lte: staleBefore } } : { startedAt: null }),
            },
            data: {
              status: 'FAILED',
              error: 'git:interrupted',
              completedAt: now,
            },
          });
          if (released.count !== 1) throw new GitOperationBusyError(operation.connectionId);
        }

        const claimed = await tx.gitSyncOperation.updateMany({
          where: {
            id: operation.id,
            status: operation.status,
            ...(operation.startedAt ? { startedAt: operation.startedAt } : { startedAt: null }),
          },
          data: { status: 'RUNNING', startedAt: operation.startedAt ?? now, completedAt: null, error: null },
        });
        if (claimed.count !== 1) throw new GitOperationBusyError(operation.connectionId);
        await tx.gitConnection.update({
          where: { id: operation.connectionId },
          data: { lastSyncStatus: 'RUNNING', lastSyncError: null },
        });
        return { ...operation, status: 'RUNNING', startedAt: operation.startedAt ?? now, completedAt: null, error: null };
      },
      { isolationLevel: 'Serializable' },
    );
  } catch (error) {
    if (isWriteConflict(error) || isDatabaseTimeout(error)) throw new GitOperationBusyError(operationId);
    if (error instanceof GitOperationBusyError || (error instanceof AppError && error.code === 'database:not_found')) throw error;
    throw reportFailure(error, operationId);
  }
};

export const processGitOperation = async (operationId: string): Promise<void> => {
  const operation = await claimGitOperation(operationId);
  if (!operation) return;
  const connection = operation.connection;
  try {
    const provider = providerFor(connection);
    const request = (operation.request ?? {}) as unknown as QueueGitInput;
    const sourceBranch =
      operation.kind === 'PULL' && request.sourceRef ? normalizeGitBranch(request.sourceRef, 'Source branch') : operation.headBranch;
    const baseSha = await provider.getBranchSha(connection.repository, operation.baseBranch);
    const headSha = await provider.getBranchSha(connection.repository, sourceBranch);
    if (!baseSha) throw new GitSyncError('git:branch', [operation.baseBranch]);
    const remoteSha = operation.kind === 'PULL' && request.sourceSha ? request.sourceSha : (headSha ?? baseSha);
    const readBranch = headSha || request.sourceSha ? sourceBranch : operation.baseBranch;
    // A webhook's SHA can name a fork commit. A branch we looked up
    // ourselves without a webhook SHA belongs to the configured repository.
    const foreign = Boolean(
      request.pullRequestNumber &&
        (request.sourceRepository !== undefined || request.sourceSha) &&
        request.sourceRepository?.toLowerCase() !== connection.repository.toLowerCase(),
    );
    const otherPull = foreign || (readBranch !== operation.headBranch && readBranch !== operation.baseBranch);
    const [listedFiles, storedStates, lastRead, agreements] = await Promise.all([
      provider.listThemeRepositoryFiles
        ? provider.listThemeRepositoryFiles(connection.repository, remoteSha, connection.contentPath)
        : provider.listMarkdownFiles(connection.repository, remoteSha, connection.contentPath),
      prisma.gitFileState.findMany({ where: { connectionId: connection.id }, orderBy: { path: 'asc' } }),
      // Without the Nibleaf branch, this reads the base branch.
      lastReadVersions(provider, connection, operation, readBranch, otherPull ? request.pullRequestNumber : undefined),
      prisma.gitBranchAgreement.findMany({
        where: {
          connectionId: connection.id,
          OR: [
            { branch: { in: foreign ? [] : operation.kind === 'PUSH' ? [readBranch, operation.headBranch] : [readBranch] } },
            { branch: { in: [operation.baseBranch, operation.headBranch] }, deleted: true },
          ],
        },
      }),
    ]);
    const retired = new Set(agreements.filter((row) => row.branch === operation.headBranch && row.deleted).map((row) => row.path));
    const ids = storedStates.flatMap((row) => (row.ownership === 'SHARED' && row.baseExists && row.pageId ? [row.pageId] : []));
    const authoringSha =
      new Set(ids).size < ids.length && readBranch !== operation.headBranch
        ? await provider.getBranchSha(connection.repository, operation.headBranch)
        : null;
    const preferred = authoringSha && authoringSha !== remoteSha ? await provider.listFileVersions?.(connection.repository, authoringSha) : undefined;
    const writable = (path: string) => provider.canWritePath?.(connection.repository, remoteSha, path) ?? true;
    const readLocal = () =>
      localFiles(connection, prisma, { stored: storedStates, retired, remote: listedFiles, writable, preferred: preferred ?? undefined });
    const local = await readLocal();
    const { states, untrusted } = local;
    const stateByPath = new Map(states.map((state) => [state.path, state]));
    const unreadable = new Set(listedFiles.filter((file) => file.tooLarge).map((file) => file.path));
    const grown = [...unreadable].find((path) => stateByPath.has(path));
    if (grown) throw new GitSyncError('git:large', [grown]);
    const remoteFiles = listedFiles.filter((file) => !file.tooLarge);
    const ours = local.files;
    const theirs = new Map(remoteFiles.map((file) => [file.path, file]));
    const duplicates: string[] = [];
    for (const state of states) {
      if (!state.pageId || state.ownership !== 'SHARED') continue;
      const live = local.bindings.get(state.pageId);
      if (live && live.path !== state.path && theirs.has(live.path) && theirs.has(state.path)) {
        local.skipped.add(state.path);
        if (state.baseExists) duplicates.push(state.path);
      }
    }
    const repositoryIssues = remoteThemeRepositoryIssues(remoteFiles, local.snapshot, connection.contentPath, local.contentMap);
    const fatalRepositoryIssues = repositoryIssues.filter((issue) => issue.code !== 'PLATFORM_FILE_MODIFIED');
    if (fatalRepositoryIssues.length > 0) {
      throw themeFailure(fatalRepositoryIssues);
    }
    const previous = new Map(agreements.filter((row) => !foreign && row.branch === readBranch).map((row) => [row.path, row.content]));
    const deletedOnBase = new Set(agreements.filter((row) => row.branch === operation.baseBranch && row.deleted).map((row) => row.path));
    const trackedPaths = new Set([...stateByPath.keys(), ...previous.keys()]);
    // A deletion on main also removed the shared row. An older connection
    // may have no PR cache yet, even if it already read the PR's file.
    if (readBranch !== operation.baseBranch || foreign) {
      for (const path of deletedOnBase) if (theirs.has(path) && !ours.has(path)) trackedPaths.add(path);
    }
    for (const path of untrusted) trackedPaths.delete(path);
    const prior =
      lastRead.kind === 'read' ? await previousContents(provider, connection, lastRead, stateByPath, previous, trackedPaths, theirs) : null;
    // Reading main while the authoring branch has already renamed this file
    // does not represent a deletion of the page at its new name.
    if (preferred && prior)
      for (const state of states) {
        const live = state.pageId && local.bindings.get(state.pageId);
        if (live && live.path !== state.path && theirs.has(state.path) && !theirs.has(live.path) && preferred.has(live.path))
          prior.verified.set(live.path, null);
      }
    // When the PR branch existed at connect, the shared text came from it.
    // A first read of the base can't distinguish an upstream edit from older text awaiting the PR.
    const firstBaseRead = readBranch === operation.baseBranch && lastRead.kind === 'unread' && !lastRead.missingHistory && !otherPull;
    const settled = settleEntries(
      mergeEntries(
        states,
        ours,
        theirs,
        connection.contentPath,
        local.pageIdByPath,
        agreements
          .filter((row) => row.branch !== operation.headBranch || readBranch === operation.headBranch || operation.kind === 'PUSH')
          .map((row) => row.path),
      ),
      stateByPath,
      local,
      theirs,
      lastRead,
      operation.kind,
      prior?.verified ?? new Map(),
      firstBaseRead,
    ).filter((entry) => !unreadable.has(entry.path) && !local.skipped.has(entry.path));
    const existingConflicts = new Map(operation.conflicts.map((conflict) => [conflict.path, conflict]));
    const unmatched =
      firstBaseRead && operation.kind === 'PULL'
        ? settled.filter((entry) => {
            if (
              entry.ownership !== 'SHARED' ||
              entry.theirs === null ||
              entry.base !== null ||
              entry.ours !== null ||
              entry.pageId ||
              trackedPaths.has(entry.path) ||
              !local.locate(entry.path)
            )
              return false;
            // If GitHub recovered since asking, still honor the writer's explicit
            // choice for identical contents rather than inventing a new baseline.
            const conflict = existingConflicts.get(entry.path);
            return conflict?.status !== 'RESOLVED' || !conflictSnapshotMatches(conflict, entry);
          })
        : [];
    const uncertain = await settleBaseOnlyFiles(
      provider,
      connection,
      remoteSha,
      unmatched,
      theirs,
      local,
      stateByPath,
      operation.id,
      existingConflicts,
    );
    const moves = upstreamMoves(settled, stateByPath, lastRead, theirs, local, connection.contentPath);
    prepareVisibility(settled, stateByPath, local, operation.kind, lastRead);
    const { entries: compared, blocked } =
      operation.kind === 'PUSH'
        ? askAboutUnwrittenReplacements(settled, local, unreadable)
        : { entries: settled, blocked: new Map<string, Rename>() };
    const unverifiable = (entry: MergeEntry) => {
      if (uncertain.has(entry.path)) return true;
      if (!trackedPaths.has(entry.path) || entry.theirs === entry.ours) return false;
      if (!stateByPath.has(entry.path)) {
        if (entry.theirs === null) return false;
        // A marker on main cannot tell whether another PR intentionally restored this file.
        if (lastRead.kind === 'read' && lastRead.fromBase) return true;
      }
      if (prior?.missing.has(entry.path)) return true;
      if (entry.theirs === entry.base && stateByPath.has(entry.path)) return false;
      if (lastRead.kind === 'failed') return true;
      if (entry.ownership !== 'SHARED' || lastRead.kind !== 'unread') return false;
      if (lastRead.missingHistory || otherPull) return true;
      return firstBaseRead && entry.base !== null && entry.ours !== null && entry.theirs !== null && entry.pageId !== null;
    };
    const conflicting = (entry: MergeEntry) => (unverifiable(entry) ? entry.ownership === 'SHARED' : blocked.has(entry.path) || hasConflict(entry));
    const staleResolutions = compared.flatMap((entry) => {
      const conflict = existingConflicts.get(entry.path);
      return conflict?.status === 'RESOLVED' && !conflictSnapshotMatches(conflict, entry) ? [{ entry, conflict }] : [];
    });
    const newConflicts = compared.filter(conflicting).filter((entry) => !existingConflicts.has(entry.path));
    // Use page identity before keepUnreplacedFiles detaches the old file.
    // Visibility can fill in its text on a pull, so ours === null is not a
    // reliable rename test. An edit during apply can also move the page.
    const conflictError = (open: ReadonlySet<string>, fresh?: LocalRepository) => {
      const files = pageFiles(local);
      const latest = fresh && pageFiles(fresh);
      const reasons: Rename[] = [];
      for (const entry of compared) {
        const reason = blocked.get(entry.path);
        if (open.has(entry.path) && reason) {
          reasons.push(reason);
          continue;
        }
        if (entry.ownership !== 'SHARED' || !entry.pageId || entry.theirs === null) continue;
        for (const replacement of new Set([files.get(entry.pageId), latest?.get(entry.pageId)])) {
          if (!replacement || replacement === entry.path) continue;
          if (open.has(replacement) && entry.ours === null) reasons.push(['occupied', entry.path, replacement]);
          else if (open.has(replacement) || (open.has(entry.path) && entry.ours !== null)) reasons.push(['linked', entry.path, replacement]);
        }
      }
      return renameConflict(reasons);
    };
    const conflicts = await prisma.$transaction(async (tx) => {
      // Reopens and new rows become visible together with their operation state.
      await requireCurrentSettings(tx, connection);
      await tx.$queryRaw`SELECT id FROM git_sync_operation WHERE id = ${operationId} FOR UPDATE`;
      for (const { entry, conflict } of staleResolutions) {
        await tx.gitConflict.update({
          where: { id: conflict.id },
          data: {
            baseContent: entry.base,
            oursContent: entry.ours,
            theirsContent: entry.theirs,
            status: conflicting(entry) ? 'OPEN' : 'SUPERSEDED',
            resolution: null,
            resolvedContent: null,
            resolvedById: null,
            resolvedAt: null,
          },
        });
      }
      if (newConflicts.length > 0) {
        await tx.gitConflict.createMany({
          data: newConflicts.map((entry) => ({
            operationId: operation.id,
            path: entry.path,
            baseContent: entry.base,
            oursContent: entry.ours,
            theirsContent: entry.theirs,
          })),
          skipDuplicates: true,
        });
      }
      const conflicts = await tx.gitConflict.findMany({ where: { operationId: operation.id } });
      const open = new Set(conflicts.filter((conflict) => conflict.status === 'OPEN').map((conflict) => conflict.path));
      if (open.size > 0) {
        const error = conflictError(open);
        await tx.gitSyncOperation.update({ where: { id: operation.id }, data: { status: 'CONFLICT', error, completedAt: null } });
        await tx.gitConnection.update({ where: { id: connection.id }, data: { lastSyncStatus: 'CONFLICT', lastSyncError: error } });
        await audit(connection, operation.requestedById, 'operation.conflict_detected', { operationId, files: conflicts.length }, tx);
        return null;
      }
      return conflicts;
    }, GIT_APPLY_TRANSACTION);
    if (!conflicts) return;
    if (lastRead.kind === 'failed') {
      const unknown = compared.find((entry) => entry.ownership !== 'SHARED' && unverifiable(entry));
      if (unknown) throw new GitSyncError('git:last-read', [lastRead.branch, unknown.path]);
    }
    const resolved = new Map(
      conflicts.filter((conflict) => conflict.status === 'RESOLVED').map((conflict) => [conflict.path, conflict.resolvedContent]),
    );
    const target = new Map(
      compared.map((entry) => [entry.path, resolved.has(entry.path) ? (resolved.get(entry.path) ?? null) : chosenContent(entry)]),
    );
    const resolutions = new Map(conflicts.flatMap(({ path, status, resolution }) => (status === 'RESOLVED' ? [[path, resolution] as const] : [])));
    // Accepting an upstream edit to a move's source keeps the move pending.
    // Applying its pending addition as well would publish the pre-answer text.
    const deferred = new Set<string>();
    if (operation.kind === 'PUSH') {
      const paths = pageFiles(local);
      for (const [id, state] of local.bindings) {
        const destination = paths.get(id);
        if (destination && destination !== state.path && resolutions.get(state.path) === 'THEIRS' && target.get(state.path) != null) {
          deferred.add(destination);
          local.contentMap[id] = state.path;
        }
      }
    }
    let entries = keepUnreplacedFiles(
      compared.filter((entry) => !deferred.has(entry.path)),
      target,
      resolutions,
      local,
    );
    applyVisibility(entries, target, local, operation.kind);
    if (operation.kind === 'PUSH') {
      // Check the final commit independently of move planning. A live page
      // must have its text at its new path before its source can be deleted.
      const written = new Map(entries.map((entry) => [entry.path, entry]));
      for (const [id, { path }] of local.bindings) {
        const page = local.observed.get(id);
        if (!page || !written.has(path) || !theirs.has(path) || target.get(path) !== null) continue;
        const destination = written.get(local.contentMap[id] ?? '');
        const content = destination && target.get(destination.path);
        if (
          destination?.pageId === id &&
          content != null &&
          (content === destination.ours || (destination.relative && readsAsText(content, destination.relative, page)))
        )
          continue;
        local.skipped.add(path);
        local.contentMap[id] = path;
        deferred.add(path);
        target.set(path, theirs.get(path)?.content ?? null);
      }
      if (deferred.size) {
        entries = entries.filter((entry) => !deferred.has(entry.path));
        for (const file of buildThemeRepository(local.snapshot, { contentPath: connection.contentPath, files: local.contentMap })) {
          if (file.ownership === 'PLATFORM' && !resolved.has(file.path)) target.set(file.path, file.content);
        }
      }
    }
    const changes = changedFileSummary(entries, target, operation.kind === 'PUSH' ? 'theirs' : 'ours');
    let finalSha = remoteSha;

    if (operation.kind === 'PUSH' && changes.length > 0) {
      if (sourceBranch !== operation.headBranch)
        throw new GitSyncError('git:failed', undefined, 'Push operations cannot target a webhook source branch.');
      await requirePushSettings(connection);
      const commitSha =
        operation.remoteSha ??
        (await provider.createCommit({
          repository: connection.repository,
          baseSha: remoteSha,
          branch: operation.headBranch,
          message: operation.commitMessage as string,
          author: { name: operation.authorName as string, email: operation.authorEmail as string },
          files: changes.map(({ path }) => {
            const id = local.pageIdByPath.get(path);
            const source = id && local.bindings.get(id)?.path;
            const movedFrom = source && source !== path && target.get(source) === null && theirs.has(source) ? source : undefined;
            return { path, content: target.get(path) ?? null, ...(movedFrom && { movedFrom }) };
          }),
        }));
      if (!operation.remoteSha) await prisma.gitSyncOperation.update({ where: { id: operation.id }, data: { remoteSha: commitSha } });
      await requirePushSettings(connection);
      if (headSha) await provider.updateBranch(connection.repository, operation.headBranch, commitSha, headSha);
      else await provider.createBranch(connection.repository, operation.headBranch, commitSha);
      finalSha = commitSha;
    }

    // Apply the merged target only after conflict-free reconciliation. For PULL,
    // this imports upstream-only changes; for PUSH, it also adopts safe upstream
    // edits that arrived while Nibleaf changed different files. Page writes and
    // the file ledger commit in ONE transaction: a failing file leaves every
    // page and the baseline exactly as they were, and a page saved after the
    // merge read makes the whole apply roll back instead of being overwritten.
    const movedFrom = new Set(Array.from(moves.values(), (move) => move.from));
    const contentChanges = entries.flatMap((entry): GitContentChange[] => {
      if (movedFrom.has(entry.path)) return [];
      const move = moves.get(entry.path);
      if (move) return [{ type: 'move', ...move, path: entry.path, flags: entry.flags }];
      const desired = target.get(entry.path) ?? null;
      if (entry.ownership !== 'SHARED') return [];
      const page = entry.pageId ? local.observed.get(entry.pageId) : undefined;
      const restrict = page && desired !== null && ((entry.flags?.hidden && !page.hidden) || (entry.flags?.noindex && !pageNoindex(page.config)));
      if (!restrict && valueEqual(desired, entry.ours)) return [];
      if (desired === null) {
        return entry.pageId ? [{ type: 'delete', path: entry.path, pageId: entry.pageId }] : [];
      }
      const settingsOnly = Boolean(restrict && page && entry.relative && readsAsText(desired, entry.relative, page));
      return [{ type: 'write', path: entry.path, pageId: entry.pageId, content: desired, flags: entry.flags, settingsOnly }];
    });
    const { branch: authoringBranch, language: authoringLanguage } =
      contentChanges.length > 0 ? await authoringContext(connection) : { branch: null, language: null };

    const baseline = operation.kind === 'PUSH' ? target : new Map(entries.map((entry) => [entry.path, entry.theirs]));
    // The history entries' author, unless the account is gone.
    const author =
      operation.requestedById && contentChanges.length > 0
        ? await prisma.user.findUnique({ where: { id: operation.requestedById }, select: { id: true } })
        : null;
    const readsBaseBranch = !foreign && (readBranch === operation.baseBranch || remoteSha === baseSha);
    // The Nibleaf branch as this sync leaves it, when it read it or wrote to it.
    const headBranchSha = !foreign && sourceBranch === operation.headBranch && (headSha || finalSha !== remoteSha) ? finalSha : null;
    const indexPages = trackedLandingPages(local, contentChanges);
    const applyAndRecordBaseline = async (tx: Prisma.TransactionClient) => {
      const history = createImportHistory(author?.id);
      const applied =
        authoringBranch && authoringLanguage
          ? await applyGitContentChanges(
              tx,
              {
                projectId: connection.projectId,
                contentPath: connection.contentPath,
                branch: authoringBranch,
                language: authoringLanguage,
                snapshot: local.snapshot,
                observed: local.observed,
                indexPages,
                pullConnectionId: operation.kind === 'PULL' && !foreign && readBranch === operation.baseBranch ? connection.id : undefined,
                history,
              },
              contentChanges,
            )
          : new Map<string, string | null>();
      // Content changes take the project lock first, as disconnect does.
      // A reconnect here rolls back the pages and History along with the ledger.
      await requireCurrentSettings(tx, connection);
      // Only ledger rows whose recorded base or page link actually changes are
      // written, so a large, mostly unchanged repository keeps the transaction
      // (and the project lock it may hold) short.
      // A row from before #1105 that this sync settles is replaced, never updated.
      const removed: string[] = [...untrusted].filter((path) => !local.skipped.has(path));
      const skipped = new Set(contentChanges.flatMap((change) => (change.type === 'write' && !applied.has(change.path) ? [change.path] : [])));
      const created: Prisma.GitFileStateCreateManyInput[] = [];
      const updates: FileStateUpdate[] = [];
      const entriesByPath = new Map(entries.map((entry) => [entry.path, entry]));
      const destinations = pageFiles(local);
      const readFiles = new Map<string, string | null>();
      const writtenFiles = new Map<string, string | null>();
      // A ledger row never keeps a link to a page that no longer exists
      // (removed with its parent, or deleted in the dashboard since).
      const linked = [
        ...new Set([...entries.flatMap((entry) => (entry.pageId ? [entry.pageId] : [])), ...applied.values()].filter((id): id is string => !!id)),
      ];
      const existing = new Map(
        linked.length > 0
          ? (await tx.page.findMany({ where: { id: { in: linked } }, select: { id: true, path: true } })).map((page) => [page.id, page.path])
          : [],
      );
      for (const entry of entries) {
        // Not imported, so nothing is agreed: the next sync tries again, and no push takes it for a deleted page.
        if (skipped.has(entry.path)) continue;
        if (entry.ownership === 'SHARED' && local.locate(entry.path)) {
          if (operation.kind === 'PULL' || readBranch !== operation.headBranch) readFiles.set(entry.path, entry.theirs);
          if (operation.kind === 'PUSH') writtenFiles.set(entry.path, target.get(entry.path) ?? null);
        }
        const pageId = applied.has(entry.path) ? (applied.get(entry.path) ?? null) : entry.pageId && existing.has(entry.pageId) ? entry.pageId : null;
        const state = stateByPath.get(entry.path);
        const gone = entry.ownership === 'SHARED' && (target.get(entry.path) ?? null) === null;
        let content = baseline.get(entry.path) ?? null;
        if (operation.kind === 'PULL' && entry.untouched && state) content = state.baseContent;
        // Even a first conflict can be resolved by deleting the file. Keep that
        // decision until main confirms the deletion, without reviving a moved link.
        else if (gone && content === null && !(readsBaseBranch && entry.theirs === null) && (state || !deletedOnBase.has(entry.path))) {
          content = entry.theirs ?? state?.baseContent ?? null;
        }
        if (operation.kind === 'PULL' && entry.ownership === 'CUSTOMER' && !state && entry.theirs === null) {
          // A pull before the initial scaffold push must not turn a missing
          // customer file into a durable deletion. Leaving the ledger absent
          // lets the next push seed the generated starter exactly once.
          continue;
        }
        const destination = pageId ? destinations.get(pageId) : undefined;
        const bound = pageId ? local.bindings.get(pageId) : undefined;
        if (
          operation.kind === 'PULL' &&
          gone &&
          content === null &&
          state?.baseExists &&
          bound?.path === entry.path &&
          destination &&
          destination !== entry.path &&
          !moves.has(destination)
        )
          continue;
        if (gone && content === null) {
          if (state) removed.push(entry.path);
          continue;
        }
        // Reading another branch cannot certify restrictions in a file we did not apply.
        const retained = operation.kind === 'PULL' && entry.untouched && content !== entry.theirs ? state : undefined;
        // A local move is only agreed when its destination exists in Git.
        if (operation.kind === 'PULL' && !state && content === null && pageId && local.bindings.has(pageId)) continue;
        // When Git renames a file, the old entry has been detached or moved.
        // The new name is the live link, even if the page address stayed the same.
        const replaced =
          bound &&
          bound.path !== entry.path &&
          destination === bound.path &&
          entriesByPath.get(bound.path)?.pageId !== null &&
          !moves.has(entry.path);
        const formerName = firstBaseRead && replaced && entriesByPath.get(bound.path)?.theirs === null;
        // Keep an inactive link while main still has the original file. A
        // later edit there belongs to this same page, never a second page.
        const moved =
          operation.kind === 'PUSH' &&
          gone &&
          bound?.path === entry.path &&
          destination &&
          destination !== entry.path &&
          target.get(destination) != null;
        const inactive = Boolean(replaced || moved || (state && !state.baseExists && gone && state.pageId && pageId === state.pageId));
        const binding = formerName || (!inactive && gone && operation.kind === 'PUSH') ? null : pageId;
        // A pull can accept new text while a local move is still waiting to be pushed.
        const pagePathAtAgreement =
          binding && entry.ownership === 'SHARED'
            ? applied.has(entry.path) && state?.pageId !== binding
              ? existing.get(binding)
              : ((state?.pageId === binding && (state.baseExists || inactive) ? state.pagePathAtAgreement : null) ??
                local.observed.get(binding)?.path)
            : null;
        const next = {
          ownership: entry.ownership,
          pageId: binding,
          pagePathAtAgreement: pagePathAtAgreement ?? null,
          baseContent: content,
          baseExists: content !== null && !inactive,
          baseBlobSha: retained?.baseBlobSha ?? null,
          remoteBlobSha: retained
            ? retained.remoteBlobSha
            : entry.ownership === 'SHARED' && content && Object.keys(gitVisibility(content)).length
              ? gitBlobSha(content)
              : null,
        };
        if (!state) {
          created.push({
            connectionId: connection.id,
            path: entry.path,
            branchId: connection.importBranchId,
            languageId: connection.importLanguageId,
            ...next,
          });
          continue;
        }
        const unchanged =
          state.ownership === next.ownership &&
          state.pageId === next.pageId &&
          (state.pagePathAtAgreement ?? null) === next.pagePathAtAgreement &&
          (!next.remoteBlobSha || (state.remoteBlobSha === next.remoteBlobSha && !state.baseBlobSha)) &&
          state.baseExists === next.baseExists &&
          state.baseContent === next.baseContent;
        if (!unchanged) updates.push({ path: entry.path, ...next });
      }
      if (duplicates.length)
        await tx.gitFileState.updateMany({ where: { connectionId: connection.id, path: { in: duplicates } }, data: { baseExists: false } });
      await updateFileStates(tx, connection.id, updates);
      if (removed.length > 0) await tx.gitFileState.deleteMany({ where: { connectionId: connection.id, path: { in: removed } } });
      if (created.length > 0) await tx.gitFileState.createMany({ data: created });
      if (!foreign && readBranch === operation.baseBranch && readFiles.size) await recordBranch(tx, connection.id, readBranch, previous, readFiles);
      // A new or moved page can get a numbered address when the requested one is taken.
      const newPages = new Map(
        contentChanges.flatMap(({ path, pageId, type }) => {
          const id = applied.get(path);
          return id && (type === 'move' || id !== pageId) ? [[id, path] as const] : [];
        }),
      );
      const addresses = new Map<string, string>();
      for (const [id, path] of newPages) {
        const location = local.locate(path);
        const address = existing.get(id);
        if (location && address && address !== importAddress(location.relative)) addresses.set(path, `/${address}`);
      }
      return { skipped, addresses, withoutHistory: history.tooLarge, branchFiles: operation.kind === 'PUSH' ? writtenFiles : readFiles };
    };
    let outcome: Awaited<ReturnType<typeof applyAndRecordBaseline>>;
    try {
      outcome = await prisma.$transaction(applyAndRecordBaseline, GIT_APPLY_TRANSACTION);
    } catch (error) {
      if (error instanceof GitSyncError && error.code === 'git:settings-changed') throw error;
      if (error instanceof GitApplyConflictError) {
        await surfaceConcurrentEdits(
          operation,
          connection,
          entries,
          error.paths,
          operation.kind === 'PUSH' && changes.length > 0,
          readLocal,
          conflictError,
        );
        return;
      }
      const failure = reportFailure(error, operation.id, connection.projectId);
      failure.message = `Git sync failed and nothing was changed in Nibleaf. ${failure.message}`;
      throw failure;
    }

    // What the dashboard lists: which changes are pages, and the files that got none, with the reason.
    const { addresses, withoutHistory } = outcome;
    const lostText = new Set(withoutHistory);
    const notes = new Map(
      contentChanges.flatMap(({ path, pageId }) => {
        const page = pageId ? local.observed.get(pageId) : undefined;
        if (page && lostText.has(`/${page.path}`)) return [[path, { address: `/${page.path}`, withoutHistory: true }] as const];
        const address = addresses.get(path);
        return address ? [[path, { address }] as const] : [];
      }),
    );
    const listed = new Set(changes.map((change) => change.path));
    const skipped = new Set([...outcome.skipped, ...unreadable, ...local.skipped]);
    const pagePaths = new Set(entries.flatMap((entry) => (entry.ownership === 'SHARED' ? [entry.path] : [])));
    const pushed = operation.kind === 'PUSH' && headBranchSha ? await upsertPullRequest(operation, connection, provider, finalSha, changes) : null;
    const notices = new Map(entries.flatMap((entry) => (entry.flags && target.get(entry.path) != null ? [[entry.path, entry.flags] as const] : [])));
    const warningFields = (path: string) => {
      const raw = target.get(path);
      if (!raw || !pagePaths.has(path)) return {};
      const { body } = readGitFile(raw);
      const offset = raw.slice(0, raw.length - body.length).split('\n').length - 1;
      const warnings = scanDocusaurus(body).warnings.map(({ code, line }) => ({ code, line: line + offset }));
      return warnings.length ? { warnings } : {};
    };
    const visibility = (path: string) => notices.get(path) ?? (pagePaths.has(path) ? gitVisibility(target.get(path) ?? '') : {});
    const pulled = new Set(contentChanges.map(({ path }) => path));
    const deletions = new Set(contentChanges.flatMap((change) => (change.type === 'delete' && !listed.has(change.path) ? [change.path] : [])));
    for (const [path, flags] of notices) if (flags.restrictionRemoved) pulled.add(path);
    const changedFiles = [
      ...changes
        .filter((change) => !skipped.has(change.path))
        .map((change) => {
          const flags = visibility(change.path);
          return {
            ...change,
            page: pagePaths.has(change.path),
            ...notes.get(change.path),
            ...warningFields(change.path),
            ...flags,
            ...(pushed?.publicRepository && flags.hidden && { publicRepository: true }),
          };
        }),
      // A commit lists what it sends; these pages it brought in.
      ...[...pulled].flatMap((path) => {
        if (listed.has(path) || skipped.has(path)) return [];
        if (deletions.has(path)) return [{ path, status: 'deleted', page: true, ...notes.get(path) }];
        const flags = visibility(path);
        const fields = warningFields(path);
        return notes.has(path) || flags.hidden || flags.noindex || fields.warnings
          ? [{ path, status: 'pulled', page: true, ...notes.get(path), ...fields, ...flags }]
          : [];
      }),
      ...[...skipped].map((path) => ({ path, status: 'skipped', reason: local.skipped.has(path) ? 'path' : 'too-large', page: true })),
    ];

    let pull = pushed?.pull ?? null;
    if (operation.kind === 'PULL' && request.pullRequestNumber) {
      const number = request.pullRequestNumber;
      const stored = await prisma.gitPullRequest.findUnique({ where: { connectionId_number: { connectionId: connection.id, number } } });
      // GitHub may already report a newer head. The operation and preview describe the files we read.
      pull = (await savePullRequest(connection, provider, stored, await provider.getPullRequest(connection.repository, number))).pull;
    }
    if (pull) await refreshOlderPulls(connection, provider, pull);
    if (
      !foreign &&
      sourceBranch !== operation.baseBranch &&
      (operation.kind === 'PUSH' ? headBranchSha : readBranch === sourceBranch) &&
      outcome.branchFiles.size
    ) {
      await prisma.$transaction(async (tx) => {
        // A reconnect may have cleared the agreements while the provider was answering.
        if (!(await lockCurrentSettings(tx, connection))) return;
        const [open] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "git_pull_request"
          WHERE "connectionId"=${connection.id} AND "headBranch"=${sourceBranch} AND state='open'
          AND ("headRepository" IS NULL OR lower("headRepository") = lower(${connection.repository}))
          AND (${pull?.id ?? null}::text IS NULL OR id=${pull?.id ?? null}) FOR UPDATE`;
        if (!open) return;
        // Closing the previous pull may have cleared the branch since the merge read.
        const current = await tx.gitBranchAgreement.findMany({
          where: { connectionId: connection.id, branch: sourceBranch },
          select: { path: true, content: true },
        });
        await recordBranch(tx, connection.id, sourceBranch, new Map(current.map((row) => [row.path, row.content])), outcome.branchFiles);
      }, GIT_APPLY_TRANSACTION);
    }
    const preview = pull ? await upsertPreview(connection, finalSha, pull) : null;
    if (operation.kind === 'PUSH' && pull && preview?.url) {
      const requestBody = (operation.request ?? {}) as unknown as QueueGitInput;
      const previewUrl = `${env.APP_URL.replace(/\/$/, '')}${preview.url}`;
      await provider.upsertDraftPullRequest({
        repository: connection.repository,
        baseBranch: operation.baseBranch,
        headBranch: operation.headBranch,
        title: requestBody.pullRequestTitle?.trim() || operation.commitMessage || 'Update documentation',
        body: pullRequestBody(operation, requestBody, changes, previewUrl),
      });
    }
    await prisma.$transaction(async (tx) => {
      const current = await lockCurrentSettings(tx, connection);
      if (current) {
        await tx.gitConnection.update({
          where: { id: connection.id },
          data: {
            // Only when this sync read it: a commit to the Nibleaf branch has not seen what is new on the base branch.
            ...(readsBaseBranch ? { remoteBaseSha: baseSha } : {}),
            ...(headBranchSha ? { remoteHeadSha: headBranchSha } : {}),
            lastSyncStatus: 'SUCCEEDED',
            lastSyncError: null,
            lastSyncedAt: new Date(),
          },
        });
      }
      await tx.gitSyncOperation.update({
        where: { id: operation.id },
        data: {
          status: 'SUCCEEDED',
          changedFiles: changedFiles as unknown as Prisma.InputJsonValue,
          remoteSha: finalSha,
          pullRequestNo: pull?.number,
          pullRequestUrl: pull?.url,
          error: null,
          completedAt: new Date(),
        },
      });
      // The next sync reads branch positions from the audit log. Save them under the same lock.
      await audit(
        connection,
        operation.requestedById,
        `operation.${operation.kind.toLowerCase()}.succeeded`,
        {
          operationId,
          changedFiles: changes.length + deletions.size,
          ...(skipped.size > 0 ? { skippedFiles: skipped.size } : {}),
          ...(local.skipped.size
            ? {
                skippedVersions: [...local.skipped].map((path) => {
                  if (lastRead.kind === 'read') return [path, lastRead.versions.get(path) ?? null];
                  // No prior tree: only the agreed bytes can be treated as seen.
                  const base = stateByPath.get(path)?.baseContent;
                  return [path, base == null ? null : gitBlobSha(base)];
                }),
              }
            : {}),
          ...(withoutHistory.length > 0 ? { pagesOverHistoryLimit: withoutHistory.slice(0, 20) } : {}),
          ...(current && readsBaseBranch ? { baseBranch: operation.baseBranch, baseBranchSha: remoteSha } : {}),
          ...(current && headBranchSha ? { headBranch: operation.headBranch, headBranchSha } : {}),
          commitSha: operation.kind === 'PULL' ? (pull?.headSha ?? finalSha) : finalSha,
          pullRequest: pull?.number,
          previewId: preview?.id,
        },
        tx,
      );
    }, GIT_APPLY_TRANSACTION);
    if (operation.idempotencyKey.startsWith('webhook-')) {
      await prisma.gitWebhookDelivery.updateMany({
        where: { connectionId: connection.id, providerDeliveryId: operation.idempotencyKey.slice('webhook-'.length) },
        data: { status: 'PROCESSED', processedAt: new Date(), error: null },
      });
    }
  } catch (error) {
    const failure = error instanceof GitSyncError ? error : reportFailure(error, operation.id, connection.projectId);
    try {
      if (operation.idempotencyKey.startsWith('webhook-')) {
        await prisma.gitWebhookDelivery.updateMany({
          where: { connectionId: connection.id, providerDeliveryId: operation.idempotencyKey.slice('webhook-'.length) },
          data: { status: 'FAILED', error: failure.stored, processedAt: new Date() },
        });
      }
      await prisma.$transaction(async (tx) => {
        if (await lockCurrentSettings(tx, connection)) {
          await tx.gitConnection.update({ where: { id: connection.id }, data: { lastSyncStatus: 'FAILED', lastSyncError: failure.stored } });
        }
        await tx.gitSyncOperation.update({ where: { id: operation.id }, data: { status: 'FAILED', error: failure.stored, completedAt: new Date() } });
      }, GIT_APPLY_TRANSACTION);
    } catch (writeError) {
      throw reportFailure(writeError, operation.id, connection.projectId);
    }
    if (failure.code === 'git:settings-changed') return;
    if (error instanceof AppError) throw new AppError({ code: error.code, message: failure.message });
    throw failure;
  }
};

export { resolveGitConflict, resolveGitConflicts, retryGitOperation } from './conflicts';

export const getGitWorkspaceStatus = async (projectId: string) => {
  // Group before limiting: even a long run of closed numbers on one branch
  // cannot crowd out the other nine. Only load previews for the ten winners.
  const listed = await prisma.$queryRaw<{ id: string }[]>`
    SELECT id FROM (
      SELECT DISTINCT ON (lower(coalesce(p."headRepository", c.repository)), p."headBranch")
        p.id, p.state, p."createdAt", p.number
      FROM git_pull_request p JOIN git_connection c ON c.id = p."connectionId"
      WHERE c."projectId" = ${projectId} AND p.state IN ('open', 'closed')
      ORDER BY lower(coalesce(p."headRepository", c.repository)), p."headBranch", p.state DESC,
        (p.state = 'open' AND lower(coalesce(p."headRepository", c.repository)) = lower(c.repository)
          AND p."baseBranch" = c."baseBranch") DESC,
        p."createdAt" DESC, p.number DESC
    ) branches ORDER BY state DESC, "createdAt" DESC, number DESC LIMIT 10`;
  const connection = await prisma.gitConnection.findUnique({
    where: { projectId },
    include: {
      operations: { orderBy: { createdAt: 'desc' }, take: 20, include: { conflicts: { orderBy: { path: 'asc' } } } },
      pullRequests: {
        where: { id: { in: listed.map(({ id }) => id) } },
        orderBy: [{ state: 'desc' }, { createdAt: 'desc' }, { number: 'desc' }],
        include: { previews: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1, select: LISTED_PREVIEW } },
      },
      files: { orderBy: { path: 'asc' }, select: { path: true, pageId: true, updatedAt: true } },
      auditEvents: { orderBy: { createdAt: 'desc' }, take: 30 },
    },
  });
  if (!connection) return null;
  const newest = await newestPreviews(connection.pullRequests.map((pull) => pull.id));
  const pullRequests = connection.pullRequests.map((pull) => ({
    ...pull,
    previews: pull.previews.map((preview) => ({ ...listedPreview(preview, pull, newest), error: publicGitFailure(preview.error, preview.status) })),
  }));
  const operations = connection.operations.map((operation) => ({
    ...operation,
    conflictBatch: conflictBatch(connection, operation),
    error: publicGitFailure(operation.error, operation.status),
  }));
  return redactConnection({ ...connection, operations, pullRequests });
};

/** A live pull-request preview. The link is posted on the pull request, which
 *  may sit in a public repository, so a preview of a site that is not public
 *  (Team only or Invited readers) opens only for a signed-in member of the site.
 *  Readers never see unpublished drafts. What the published site would not
 *  serve is left out here as well as when the preview is stored: older previews
 *  hold it, and a page or language can be withdrawn later.
 *
 *  Every refusal is the same answer, so it does not tell a link that has ended
 *  from one that never was. Only a private site's live preview says more: its
 *  page offers signing in. */
export const getReadyGitPreview = async (token: string, headers: Headers) => {
  if (!/^[A-Za-z0-9_-]{32,64}$/.test(token)) throw notFound('git preview');
  const preview = await prisma.gitPreview.findUnique({
    where: { token },
    select: {
      id: true,
      status: true,
      snapshot: true,
      completedAt: true,
      createdAt: true,
      pullRequest: { select: { id: true, state: true } },
      projectId: true,
      project: { select: { accessMode: true, takedownAt: true } },
    },
  });
  if (!preview?.snapshot) throw notFound('git preview');
  const newest = await newestPreviews(preview.pullRequest ? [preview.pullRequest.id] : []);
  if (!isLivePreview(preview, preview.pullRequest, newest)) throw notFound('git preview');
  // A site taken down by moderation serves none, to members too.
  if (preview.project.takedownAt) throw notFound('git preview');
  if (preview.project.accessMode !== 'PUBLIC' && !(await isSiteMemberRequest(preview.projectId, headers))) {
    throw notFound('git preview', { reason: 'private' });
  }
  const { projectId } = preview;
  const [pages, languages] = await Promise.all([
    prisma.page.findMany({ where: { projectId, hidden: false }, select: { id: true } }),
    prisma.language.findMany({ where: { projectId, enabled: true }, select: { code: true, isDefault: true } }),
  ]);
  const snapshot = gitPreviewSnapshot(preview.snapshot as unknown as SiteSnapshot, {
    pageIds: new Set(pages.map((page) => page.id)),
    languageCodes: new Set(languages.map((language) => language.code)),
    defaultLanguage: languages.find((language) => language.isDefault)?.code,
  });
  return { status: preview.status, snapshot, completedAt: preview.completedAt };
};

export const recordWebhookDelivery = async (input: {
  connectionId: string;
  deliveryId: string;
  event: string;
  rawBody: string;
}): Promise<{ duplicate: boolean; id: string }> => {
  const hash = payloadHash(input.rawBody);
  const existing = await prisma.gitWebhookDelivery.findUnique({
    where: { connectionId_providerDeliveryId: { connectionId: input.connectionId, providerDeliveryId: input.deliveryId } },
  });
  if (existing) {
    if (existing.payloadHash !== hash) throw badRequest('Webhook delivery id was reused with a different payload.');
    return { duplicate: true, id: existing.id };
  }
  const delivery = await prisma.gitWebhookDelivery.create({
    data: { connectionId: input.connectionId, providerDeliveryId: input.deliveryId, event: input.event, payloadHash: hash },
  });
  return { duplicate: false, id: delivery.id };
};
