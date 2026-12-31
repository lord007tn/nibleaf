import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  assetFindMany: vi.fn(),
  createJob: vi.fn(),
  deploymentFindFirst: vi.fn(),
  exportJobCount: vi.fn(),
  exportJobCreate: vi.fn(),
  exportJobUpdate: vi.fn(),
  exportScheduleFindFirst: vi.fn(),
  exportSnapshotCreate: vi.fn(),
  logPlatformEvent: vi.fn(),
  projectFindUnique: vi.fn(),
}));

vi.mock('@nibleaf/bullmq', () => ({
  createJob: mocks.createJob,
  getJob: vi.fn(),
  QueueNames: { EXPORT: 'export' },
  removeJob: vi.fn(),
}));
vi.mock('@nibleaf/database', () => ({
  Prisma: { DbNull: Symbol('DbNull') },
  deliveryPlanSelect: {},
  loadDefaultDeliveryPlan: async () => null,
  prisma: {
    asset: { findMany: mocks.assetFindMany },
    deployment: { findFirst: mocks.deploymentFindFirst },
    exportArtifact: { findFirst: vi.fn() },
    exportJob: { count: mocks.exportJobCount, create: mocks.exportJobCreate, update: mocks.exportJobUpdate },
    exportSchedule: { findFirst: mocks.exportScheduleFindFirst },
    exportSnapshot: { create: mocks.exportSnapshotCreate },
    project: { findUnique: mocks.projectFindUnique },
  },
}));
vi.mock('@nibleaf/storage', () => ({ presignGetUrl: vi.fn() }));
vi.mock('@/env', () => ({
  env: {
    EXPORT_DOWNLOAD_TTL_SECONDS: 300,
    EXPORT_MANUAL_RETENTION_DAYS: 7,
    EXPORT_MAX_ACTIVE_PER_PROJECT: 3,
    EXPORT_MAX_DAILY_PER_PROJECT: 20,
    EXPORT_MAX_PAGES: 5000,
    EXPORT_MAX_SNAPSHOT_BYTES: 50 * 1024 * 1024,
  },
}));
vi.mock('./platform-events', () => ({ logPlatformEvent: mocks.logPlatformEvent }));

import { createExport, runExportSchedule } from './exports';

describe('runExportSchedule', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-17T12:00:00.000Z'));
    mocks.exportJobCount.mockResolvedValue(0);
    mocks.exportScheduleFindFirst.mockResolvedValue({
      id: 'schedule-1',
      projectId: 'project-1',
      formats: ['MARKDOWN', 'PDF'],
      retentionDays: 30,
    });
    mocks.deploymentFindFirst.mockResolvedValue({
      id: 'deployment-4',
      version: 4,
      pagesCount: 2,
      snapshot: {
        project: {
          id: 'project-1',
          name: 'Published',
          config: { visibility: 'public', redirects: [{ source: '/old', destination: '/new' }] },
          languages: [
            { code: 'en', isDefault: true, enabled: true, config: null },
            { code: 'fr', isDefault: false, enabled: true, config: null },
          ],
          versions: [],
        },
        pages: [],
      },
    });
    mocks.projectFindUnique.mockResolvedValue({
      name: 'Current',
      description: null,
      icon: null,
      config: { visibility: 'public' },
      accessMode: 'READERS',
      languages: [
        { code: 'en', enabled: true, config: null, projectTranslations: [] },
        { code: 'fr', enabled: false, config: null, projectTranslations: [] },
      ],
      addons: [],
      organization: { usagePlan: null },
    });
    mocks.assetFindMany.mockResolvedValue([]);
    mocks.exportSnapshotCreate.mockResolvedValue({ id: 'snapshot-1', deploymentVersion: 4 });
    mocks.exportJobCreate.mockResolvedValue({ id: 'export-1' });
    mocks.createJob.mockResolvedValue({ id: 'export-export-1' });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps schedule identity, trigger, and retention on an immediate run', async () => {
    await runExportSchedule('project-1', 'schedule-1', 'user-1');

    expect(mocks.exportJobCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          projectId: 'project-1',
          scheduleId: 'schedule-1',
          trigger: 'SCHEDULED',
          formats: ['MARKDOWN', 'PDF'],
          expiresAt: new Date('2026-09-16T12:00:00.000Z'),
        }),
      }),
    );
    expect(mocks.createJob).toHaveBeenCalledWith(
      'export',
      { name: 'render-export', data: { exportJobId: 'export-1' } },
      { jobId: 'export-export-1' },
    );
  });

  it.each([
    ['a manual export', () => createExport('project-1', 'user-1', ['STATIC_HTML'])],
    ['a schedule run by hand', () => runExportSchedule('project-1', 'schedule-1', 'user-1')],
  ])('captures the settings readers are served now beside the published version, for %s', async (_name, start) => {
    await start();
    const [created] = mocks.exportSnapshotCreate.mock.calls[0] ?? [];
    const { project, served } = created.data.snapshot;
    // The published version itself, for the Markdown export.
    expect(project).toMatchObject({ name: 'Published', languages: [{ code: 'en' }, { code: 'fr', enabled: true }] });
    expect(served).toMatchObject({
      name: 'Current',
      config: { visibility: 'private', redirects: [{ source: '/old', destination: '/new' }] },
      languages: [
        { code: 'en', enabled: true },
        { code: 'fr', enabled: false },
      ],
    });
  });
});
