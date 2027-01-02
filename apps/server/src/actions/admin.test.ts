import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  prisma: {
    deployment: { findMany: vi.fn(), count: vi.fn(async () => 1) },
    domain: { findMany: vi.fn(), count: vi.fn(async () => 1) },
    exportJob: { findMany: vi.fn(), groupBy: vi.fn(), count: vi.fn(async () => 0) },
    user: { findUnique: vi.fn() },
    project: { findUnique: vi.fn() },
    organization: { findUnique: vi.fn(async () => null) },
    organizationHandle: { findUnique: vi.fn(async () => null) },
    platformEvent: { findMany: vi.fn() },
    gitSyncOperation: { findMany: vi.fn(), count: vi.fn(async () => 0) },
  },
}));

vi.mock('@nibleaf/database', () => ({ prisma: mocks.prisma }));
vi.mock('@nibleaf/shared', () => ({ slugify: (value: string) => value }));
vi.mock('@/env', () => ({ env: { APP_URL: 'https://nibleaf.test' } }));
vi.mock('./members', () => ({ inviteMember: vi.fn() }));
vi.mock('./usage', () => ({ getProjectUsage: vi.fn() }));
vi.mock('./workspace', () => ({ parseWorkspaceMetadata: () => ({ plan: 'free' }) }));

import { getAdminOperations, getAdminSite, getAdminUser, uniqueAdminProjectSlug } from './admin';
import { renameConflict } from './git/failure';

describe('admin operations privacy boundary', () => {
  beforeEach(() => {
    mocks.prisma.deployment.findMany.mockResolvedValue([
      {
        id: 'dep-1',
        version: 2,
        status: 'FAILED',
        pagesCount: 7,
        error: 'token=secret',
        createdAt: new Date('2026-08-21T00:00:00Z'),
        completedAt: null,
        project: { id: 'project-1', name: 'Docs' },
      },
    ]);
    mocks.prisma.domain.findMany.mockResolvedValue([
      {
        id: 'domain-1',
        domain: 'docs.example.com',
        provider: 'CLOUDFLARE',
        dnsStatus: 'ERROR',
        sslStatus: 'PENDING',
        isPrimary: true,
        lastError: 'provider private payload',
        lastCheckedAt: null,
        createdAt: new Date('2026-08-21T00:00:00Z'),
        project: { id: 'project-1', name: 'Docs' },
      },
    ]);
    mocks.prisma.exportJob.findMany.mockResolvedValue([]);
    mocks.prisma.gitSyncOperation.findMany.mockResolvedValue([]);
  });

  it('reports actionable status without returning raw error strings', async () => {
    const result = await getAdminOperations();
    expect(result.deployments[0]).toMatchObject({ status: 'FAILED', hasError: true });
    expect(result.domains[0]).toMatchObject({ dnsStatus: 'ERROR', hasError: true });
    expect(JSON.stringify(result)).not.toContain('token=secret');
    expect(JSON.stringify(result)).not.toContain('provider private payload');
  });

  it('selects only the domain fields needed for operations', async () => {
    await getAdminOperations();
    const select = mocks.prisma.domain.findMany.mock.calls[0]?.[0].select;
    expect(select).not.toHaveProperty('providerData');
    expect(select).not.toHaveProperty('verificationToken');
  });

  it('does not present an empty rename check as a Git error', async () => {
    mocks.prisma.gitSyncOperation.findMany.mockResolvedValue([
      {
        id: 'op',
        kind: 'PULL',
        status: 'CONFLICT',
        error: renameConflict([]),
        createdAt: new Date(),
        connection: { project: { id: 'project', name: 'Docs' } },
      },
    ]);
    expect((await getAdminOperations()).git[0]).toMatchObject({ status: 'CONFLICT', hasError: false });
  });
});

describe('admin activity delivery markers', () => {
  const now = new Date();
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.user.findUnique.mockResolvedValue({ id: 'user', createdAt: now, updatedAt: now, accounts: [], sessions: [], members: [] });
    mocks.prisma.project.findUnique.mockResolvedValue({
      id: 'project',
      createdAt: now,
      updatedAt: now,
      organization: { id: 'org', members: [], invitations: [] },
      languages: [],
      deployments: [],
      domains: [],
      _count: { readers: 0, audiences: 0 },
    });
    mocks.prisma.exportJob.groupBy.mockResolvedValue([]);
    mocks.prisma.platformEvent.findMany.mockResolvedValue([]);
  });

  it.each(['user', 'site'] as const)('excludes internal receipt events before limiting %s activity', async (scope) => {
    await (scope === 'user' ? getAdminUser('user') : getAdminSite('project'));
    expect(mocks.prisma.platformEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          ...(scope === 'user' ? { userId: 'user' } : { projectId: 'project' }),
          type: { notIn: ['publish_delivery_backfilled', 'publish_announced'] },
        },
        take: 30,
      }),
    );
  });
});

it('filters unresolved operations in the database before applying page limits', async () => {
  mocks.prisma.deployment.findMany.mockResolvedValue([]);
  mocks.prisma.domain.findMany.mockResolvedValue([]);
  mocks.prisma.exportJob.findMany.mockResolvedValue([]);
  mocks.prisma.gitSyncOperation.findMany.mockResolvedValue([]);
  await getAdminOperations({ onlyIssues: true, search: 'Older', queue: 'deployments', cursor: 'page-2' });
  expect(mocks.prisma.deployment.findMany).toHaveBeenLastCalledWith(
    expect.objectContaining({
      where: { project: { name: { contains: 'Older', mode: 'insensitive' } }, status: { in: ['FAILED', 'BUILDING', 'PENDING'] } },
      take: 51,
      cursor: { id: 'page-2' },
      skip: 1,
    }),
  );
});

describe('admin-provisioned site address', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.project.findUnique.mockResolvedValue(null);
  });

  // P0-DASH-001: an invited site named "Docs" must not get the reserved `docs`.
  it.each([
    ['docs', 'docs-2'],
    ['nibleaf', 'nibleaf-2'],
    ['', 'documentation'],
    ['handbook', 'handbook'],
  ])('gives %j the address %s', async (desired, slug) => {
    await expect(uniqueAdminProjectSlug(desired)).resolves.toBe(slug);
  });

  it('keeps a numbered address within one DNS label after truncation', async () => {
    mocks.prisma.project.findUnique.mockResolvedValueOnce({ id: 'occupied' });
    const slug = await uniqueAdminProjectSlug('a'.repeat(80));
    expect(slug).toBe(`${'a'.repeat(61)}-2`);
    expect(slug).toHaveLength(63);
  });
});
