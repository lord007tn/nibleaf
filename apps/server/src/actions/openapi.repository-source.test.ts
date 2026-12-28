import { PassThrough } from 'node:stream';
import type { Prisma } from '@nibleaf/database';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ORGANIZATION = 'org-1';

/** The rows these actions touch, held in memory so the real settings writer and
 * the real refresh run against the same state. */
const store = vi.hoisted(() => ({
  metadata: null as string | null,
  git: new Map<string, unknown>(),
  connections: new Map<string, { repository: string; baseBranch: string; credentialEncrypted?: string }>(),
  legacy: new Map<string, unknown>(),
  openapi: new Map<string, Record<string, unknown>>(),
}));
const network = vi.hoisted(() => ({ stream: vi.fn() }));

vi.mock('@nibleaf/database', () => {
  type ByProject = { where: { projectId: string } };
  const prisma = {
    $transaction: (run: (tx: unknown) => unknown) => run(prisma),
    $queryRaw: async () => [{ id: 'locked', organizationId: 'org-1' }],
    organization: {
      findUnique: async () => ({ metadata: store.metadata }),
      findUniqueOrThrow: async () => ({ metadata: store.metadata }),
      update: async ({ data }: { data: { metadata: string } }) => {
        store.metadata = data.metadata;
      },
    },
    gitConnection: { findUnique: async ({ where }: ByProject) => store.connections.get(where.projectId) ?? null },
    projectGitSettings: {
      findUnique: async ({ where }: ByProject) => (store.git.has(where.projectId) ? { settings: store.git.get(where.projectId) } : null),
      upsert: async ({ where, update }: ByProject & { update: { settings: unknown } }) => {
        store.git.set(where.projectId, update.settings);
      },
    },
    projectLegacySettings: {
      findUnique: async ({ where }: ByProject) => (store.legacy.has(where.projectId) ? { metadata: store.legacy.get(where.projectId) } : null),
      upsert: async ({ where, update }: ByProject & { update: { metadata: unknown } }) => {
        store.legacy.set(where.projectId, update.metadata);
      },
    },
    projectGitWebhookSecret: { findUnique: async () => null },
    page: { findFirst: async () => null },
    openApiDocument: {
      findUnique: async ({ where }: ByProject) => store.openapi.get(where.projectId) ?? null,
      upsert: async ({ where, update }: ByProject & { update: Prisma.OpenApiDocumentUpdateInput }) => {
        const row = { ...store.openapi.get(where.projectId), ...update, updatedAt: new Date(0) };
        store.openapi.set(where.projectId, row);
        return row;
      },
    },
  };
  return { prisma };
});
vi.mock('node:dns/promises', () => ({ lookup: async () => [{ address: '203.0.113.10', family: 4 }] }));
vi.mock('got', () => ({ default: { stream: network.stream } }));
vi.mock('./projects', () => ({ assertProjectInOrg: vi.fn() }));

import { syncOpenApiDocument } from './openapi';
import { writeProjectSettings } from './project-settings-storage';

const connect = (projectId: string, git: Record<string, unknown>) => writeProjectSettings(projectId, ({ legacy }) => ({ git, legacy }));

const useRepositorySpec = (projectId: string) =>
  store.openapi.set(projectId, {
    title: 'API',
    path: 'api-reference',
    sourceType: 'REPOSITORY',
    sourceUrl: null,
    sourcePath: 'openapi.json',
    document: {},
    contentHash: 'before',
  });

const requested = () => network.stream.mock.calls.map(([url]) => String(url));

beforeEach(() => {
  store.metadata = null;
  store.git.clear();
  store.connections.clear();
  store.legacy.clear();
  store.openapi.clear();
  network.stream.mockReset();
  network.stream.mockImplementation((url: URL) => {
    const request = new PassThrough();
    queueMicrotask(() => {
      request.emit('response', { statusCode: 200, headers: {} });
      // The title names the address, so the stored document shows its origin.
      request.end(JSON.stringify({ openapi: '3.1.0', info: { title: url.pathname, version: '1' }, paths: {} }));
    });
    return request;
  });
});

describe('repository-backed OpenAPI with two sites in one organization', () => {
  it("refreshes each site from that site's own GitHub repository", async () => {
    await connect('site-a', { provider: 'github', repo: 'acme/api-a', branch: 'main' });
    await connect('site-b', { provider: 'github', repo: 'acme/api-b', branch: 'release' });
    useRepositorySpec('site-a');
    useRepositorySpec('site-b');

    await syncOpenApiDocument(ORGANIZATION, 'site-a');
    await syncOpenApiDocument(ORGANIZATION, 'site-b');

    expect(requested()).toEqual([
      'https://raw.githubusercontent.com/acme/api-a/main/openapi.json',
      'https://raw.githubusercontent.com/acme/api-b/release/openapi.json',
    ]);
    expect(store.openapi.get('site-a')?.document).toMatchObject({ info: { title: '/acme/api-a/main/openapi.json' } });
    expect(store.openapi.get('site-b')?.document).toMatchObject({ info: { title: '/acme/api-b/release/openapi.json' } });
  });

  it("uses the site's own GitLab instance, repository and branch", async () => {
    await connect('site-a', { provider: 'gitlab', repo: 'group/api-a', branch: 'stable', instanceUrl: 'https://gitlab.example' });
    await connect('site-b', { provider: 'github', repo: 'acme/api-b', branch: 'main' });
    useRepositorySpec('site-a');

    await syncOpenApiDocument(ORGANIZATION, 'site-a');

    expect(requested()).toEqual(['https://gitlab.example/api/v4/projects/group%2Fapi-a/repository/files/openapi.json/raw?ref=stable']);
  });

  it('asks a site without a repository to connect one, whatever its sibling uses', async () => {
    await connect('site-b', { provider: 'github', repo: 'acme/api-b', branch: 'main' });
    useRepositorySpec('site-a');

    await expect(syncOpenApiDocument(ORGANIZATION, 'site-a')).rejects.toThrow('requires a configured public GitHub or GitLab repository');
    expect(network.stream).not.toHaveBeenCalled();
    expect(store.openapi.get('site-a')?.contentHash).toBe('before');
  });
});

describe('repository-backed OpenAPI on a site connected from the Git page', () => {
  it('keeps the stored Git credential out of the repository refresh request', async () => {
    store.connections.set('site-a', { repository: 'acme/api-a', baseBranch: 'main', credentialEncrypted: 'stored-test-token' });
    useRepositorySpec('site-a');

    await syncOpenApiDocument(ORGANIZATION, 'site-a');

    expect(requested()).toEqual(['https://raw.githubusercontent.com/acme/api-a/main/openapi.json']);
    const options = network.stream.mock.calls[0]?.[1];
    expect(
      Object.keys(options.headers)
        .map((key) => key.toLowerCase())
        .sort(),
    ).toEqual(['accept', 'user-agent']);
    expect(JSON.stringify(options.headers)).not.toContain('stored-test-token');
  });

  it('refreshes each site from its own connection', async () => {
    store.connections.set('site-a', { repository: 'acme/api-a', baseBranch: 'main' });
    store.connections.set('site-b', { repository: 'acme/api-b', baseBranch: 'release' });
    useRepositorySpec('site-a');
    useRepositorySpec('site-b');

    await syncOpenApiDocument(ORGANIZATION, 'site-a');
    await syncOpenApiDocument(ORGANIZATION, 'site-b');

    expect(requested()).toEqual([
      'https://raw.githubusercontent.com/acme/api-a/main/openapi.json',
      'https://raw.githubusercontent.com/acme/api-b/release/openapi.json',
    ]);
  });

  it.each([true, false])('reads the connection, not the one-way import it replaced (still importing: %s)', async (connected) => {
    await connect('site-a', { provider: 'github', repo: 'acme/old', branch: 'main', connected });
    store.connections.set('site-a', { repository: 'acme/new', baseBranch: 'docs' });
    useRepositorySpec('site-a');

    await syncOpenApiDocument(ORGANIZATION, 'site-a');

    expect(requested()).toEqual(['https://raw.githubusercontent.com/acme/new/docs/openapi.json']);
  });

  it('no longer reads a repository the site disconnected', async () => {
    await connect('site-a', { provider: 'github', repo: 'acme/old', branch: 'main', connected: false });
    useRepositorySpec('site-a');

    await expect(syncOpenApiDocument(ORGANIZATION, 'site-a')).rejects.toThrow('requires a configured public GitHub or GitLab repository');
    expect(network.stream).not.toHaveBeenCalled();
  });
});
