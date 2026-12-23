import { parseAddonConfigRecord } from '@nibleaf/shared/addons';
import type { Context } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HonoEnv } from '@/lib/hono/context';

const database = vi.hoisted(() => ({
  authorizeProject: vi.fn(),
  findAuditCursor: vi.fn(),
  listAuditEvents: vi.fn(),
  resolveCapability: vi.fn(),
  invalidatePublishedSiteConfig: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock('@nibleaf/database', () => ({
  Prisma: { sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values }) },
  prisma: {
    project: { findFirst: database.authorizeProject, findUnique: vi.fn() },
    projectAddon: { findMany: vi.fn(), findUnique: vi.fn() },
    projectAddonAuditEvent: { findFirst: database.findAuditCursor, findMany: database.listAuditEvents },
    $transaction: database.transaction,
  },
}));

vi.mock('@/lib/access', () => ({
  resolveSiteAccess: async () => {
    const project = await database.authorizeProject();
    if (!project) throw (await import('@/errors')).notFound('project');
    return { project, organizationId: project.organizationId, role: project.organization.members[0]?.role ?? '' };
  },
}));

vi.mock('./usage', () => ({ resolveProjectCapability: database.resolveCapability }));
vi.mock('./sites', () => ({ invalidatePublishedSiteConfig: database.invalidatePublishedSiteConfig }));

import { activateProjectAddon, deactivateProjectAddon, listProjectAddonAuditEvents, updateProjectAddon } from './addons';

interface AddonRow {
  id: string;
  key: string;
  enabled: boolean;
  config: Record<string, unknown>;
  revision: number;
  updatedAt: Date;
}

const projectId = 'project-1';
const organizationId = 'org-1';
const userContext = {
  get: (key: string) => {
    if (key === 'user') return { id: 'user-1', name: 'Owner', email: 'owner@example.com' };
    return null;
  },
} as unknown as Context<HonoEnv>;
const legacyWildcardContext = {
  get: (key: string) => (key === 'apiKey' ? { id: 'key-1', projectId, scopes: ['*'] } : null),
} as unknown as Context<HonoEnv>;

const initialRows = (): AddonRow[] => [
  {
    id: 'addon-feedback',
    key: 'feedback',
    enabled: true,
    config: { placement: 'after-content', presentation: 'compact' },
    revision: 1,
    updatedAt: new Date('2026-08-23T00:00:00.000Z'),
  },
  {
    id: 'addon-consent',
    key: 'consent-banner',
    enabled: true,
    config: { placement: 'bottom-end', presentation: 'comfortable', buttonLayout: 'inline' },
    revision: 1,
    updatedAt: new Date('2026-08-23T00:00:00.000Z'),
  },
];

describe('project add-on mutations', () => {
  let rows: Map<string, AddonRow>;
  let projectConfig: Record<string, unknown>;
  let projectUpdatedAt: Date;
  let auditEvents: unknown[];
  let transactionQueue: Promise<void>;
  let forceRevisionConflict: string | null;
  let forceCreateConflict: string | null;

  beforeEach(() => {
    rows = new Map(initialRows().map((row) => [row.key, row]));
    projectConfig = { search: { mode: 'hybrid' }, theme: { preset: 'signal' }, analytics: { provider: 'plausible' } };
    projectUpdatedAt = new Date('2026-08-23T00:00:00.000Z');
    auditEvents = [];
    transactionQueue = Promise.resolve();
    forceRevisionConflict = null;
    forceCreateConflict = null;

    database.authorizeProject.mockReset();
    database.authorizeProject.mockResolvedValue({
      id: projectId,
      organizationId,
      config: projectConfig,
      organization: { metadata: null, members: [{ role: 'owner' }] },
    });
    database.findAuditCursor.mockReset();
    database.listAuditEvents.mockReset();
    database.resolveCapability.mockReset();
    database.invalidatePublishedSiteConfig.mockClear();
    database.resolveCapability.mockImplementation(async (_ctx, requestedProjectId: string, input: { capabilityKey: string }) => ({
      schemaVersion: 1,
      projectId: requestedProjectId,
      capabilityKey: input.capabilityKey,
      availability: 'complete',
      decision: 'enabled',
      planKey: 'free',
      source: 'plan',
      limit: null,
      meterKey: null,
      behavior: 'observe',
      enforcement: 'advisory',
    }));

    const transactionClient = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: projectId }]),
      projectAddon: {
        findUnique: vi.fn(async ({ where }: { where: { projectId_key: { key: string } } }) => rows.get(where.projectId_key.key) ?? null),
        findMany: vi.fn(async () => [...rows.values()].map((row) => ({ key: row.key, enabled: row.enabled, config: row.config }))),
        updateManyAndReturn: vi.fn(
          async ({ where, data }: { where: { id: string; revision: number }; data: { enabled?: boolean; config?: Record<string, unknown> } }) => {
            const current = [...rows.values()].find((row) => row.id === where.id);
            if (!current || current.revision !== where.revision || forceRevisionConflict === current.key) return [];
            const next = {
              ...current,
              ...(data.enabled === undefined ? {} : { enabled: data.enabled }),
              ...(data.config === undefined ? {} : { config: data.config }),
              revision: current.revision + 1,
              updatedAt: new Date(current.updatedAt.getTime() + 1),
            };
            rows.set(current.key, next);
            return [next];
          },
        ),
        create: vi.fn(async ({ data }: { data: Omit<AddonRow, 'id' | 'updatedAt'> }) => {
          if (forceCreateConflict === data.key || rows.has(data.key)) {
            throw Object.assign(new Error('Unique constraint'), { code: 'P2002' });
          }
          const row = { ...data, id: `addon-${data.key}`, updatedAt: new Date('2026-08-23T00:00:00.000Z') };
          rows.set(data.key, row);
          return row;
        }),
      },
      projectAddonAuditEvent: {
        create: vi.fn(async ({ data }: { data: unknown }) => {
          auditEvents.push(data);
          return data;
        }),
      },
      project: {
        findFirst: vi.fn(async () => ({ config: projectConfig, updatedAt: projectUpdatedAt })),
        updateManyAndReturn: vi.fn(async ({ where, data }: { where: { updatedAt: Date }; data: { config: Record<string, unknown> } }) => {
          if (where.updatedAt.getTime() !== projectUpdatedAt.getTime()) return [];
          projectConfig = data.config;
          projectUpdatedAt = new Date(projectUpdatedAt.getTime() + 1);
          return [{ id: projectId, config: projectConfig, updatedAt: projectUpdatedAt }];
        }),
      },
    };

    database.transaction.mockReset();
    database.transaction.mockImplementation((callback: (tx: typeof transactionClient) => Promise<unknown>) => {
      const run = transactionQueue.then(() => callback(transactionClient));
      transactionQueue = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    });
  });

  it('serializes different add-ons so durable rows and the compatibility projection both survive', async () => {
    await Promise.all([
      deactivateProjectAddon(userContext, projectId, 'feedback', { expectedRevision: 1 }),
      deactivateProjectAddon(userContext, projectId, 'consent-banner', { expectedRevision: 1 }),
    ]);

    expect(rows.get('feedback')).toMatchObject({ enabled: false, revision: 2 });
    expect(rows.get('consent-banner')).toMatchObject({ enabled: false, revision: 2 });
    expect(projectConfig).toMatchObject({
      search: { mode: 'hybrid' },
      theme: { preset: 'signal' },
      addons: { feedback: false, consentBanner: { enabled: false } },
      analytics: { provider: 'plausible', cookieConsent: false },
    });
    expect(auditEvents).toHaveLength(2);
  });

  it('maps a failed revision compare-and-swap to the stable conflict code', async () => {
    forceRevisionConflict = 'feedback';
    await expect(
      updateProjectAddon(userContext, projectId, 'feedback', {
        expectedRevision: 1,
        config: { placement: 'after-navigation', presentation: 'card' },
      }),
    ).rejects.toMatchObject({ code: 'addon:revision_conflict', status: 409 });
    expect(rows.get('feedback')).toMatchObject({ revision: 1, config: { placement: 'after-content' } });
    expect(auditEvents).toHaveLength(0);
  });

  it('keeps a matching activation idempotent without a revision or audit event', async () => {
    const addon = await activateProjectAddon(userContext, projectId, 'feedback', { expectedRevision: 1 });
    expect(addon).toMatchObject({ enabled: true, revision: 1 });
    expect(rows.get('feedback')).toMatchObject({ enabled: true, revision: 1 });
    expect(auditEvents).toHaveLength(0);
    expect(database.invalidatePublishedSiteConfig).toHaveBeenCalledWith(projectId);
  });

  it('invalidates same-replica live chrome after every successful mutation', async () => {
    await updateProjectAddon(userContext, projectId, 'feedback', {
      expectedRevision: 1,
      config: { placement: 'after-navigation', presentation: 'card' },
    });
    await activateProjectAddon(userContext, projectId, 'feedback', { expectedRevision: 2 });
    await deactivateProjectAddon(userContext, projectId, 'feedback', { expectedRevision: 2 });

    expect(database.invalidatePublishedSiteConfig).toHaveBeenCalledTimes(3);
    expect(database.invalidatePublishedSiteConfig).toHaveBeenNthCalledWith(1, projectId);
    expect(database.invalidatePublishedSiteConfig).toHaveBeenNthCalledWith(2, projectId);
    expect(database.invalidatePublishedSiteConfig).toHaveBeenNthCalledWith(3, projectId);
  });

  describe('help panel', () => {
    const addons = () => parseAddonConfigRecord(projectConfig.addons);

    it('turns on only once a website is saved, and leaves the public config when turned off', async () => {
      await expect(activateProjectAddon(userContext, projectId, 'help-panel', { expectedRevision: 0 })).rejects.toMatchObject({
        code: 'addon:configuration_required',
      });
      const saved = await updateProjectAddon(userContext, projectId, 'help-panel', {
        expectedRevision: 0,
        config: { allowedOrigins: ['https://App.example.com/', 'https://app.example.com'] },
      });
      expect(saved).toMatchObject({ enabled: false, status: 'inactive', config: { allowedOrigins: ['https://app.example.com'] } });
      expect(addons()).not.toHaveProperty('helpPanel');

      await expect(activateProjectAddon(userContext, projectId, 'help-panel', { expectedRevision: 1 })).resolves.toMatchObject({ status: 'active' });
      expect(addons().helpPanel).toEqual({ allowedOrigins: ['https://app.example.com'] });

      await deactivateProjectAddon(userContext, projectId, 'help-panel', { expectedRevision: 2 });
      expect(addons()).not.toHaveProperty('helpPanel');
    });

    it.each(['https://*.example.com', 'http://app.example.com', 'https://app.example.com/path', 'https://a.example; script-src *'])(
      'refuses to save %s',
      async (website) => {
        await expect(
          updateProjectAddon(userContext, projectId, 'help-panel', { expectedRevision: 0, config: { allowedOrigins: [website] } }),
        ).rejects.toMatchObject({ code: 'validation:failed' });
        expect(rows.has('help-panel')).toBe(false);
      },
    );

    it('is changed by Admins only', async () => {
      database.authorizeProject.mockResolvedValue({
        id: projectId,
        organizationId,
        config: projectConfig,
        organization: { metadata: null, members: [{ role: 'editor' }] },
      });
      await expect(
        updateProjectAddon(userContext, projectId, 'help-panel', { expectedRevision: 0, config: { allowedOrigins: ['https://app.example.com'] } }),
      ).rejects.toMatchObject({ code: 'auth:insufficient_role' });
      await expect(activateProjectAddon(userContext, projectId, 'help-panel', { expectedRevision: 0 })).rejects.toMatchObject({
        code: 'auth:insufficient_role',
      });
      expect(database.transaction).not.toHaveBeenCalled();
    });
  });

  it('does not treat a legacy wildcard API key as an add-on write scope', async () => {
    await expect(deactivateProjectAddon(legacyWildcardContext, projectId, 'feedback', { expectedRevision: 1 })).rejects.toMatchObject({
      code: 'auth:insufficient_role',
      status: 403,
    });
    expect(database.transaction).not.toHaveBeenCalled();
  });

  it('fails closed when the shared capability resolver cannot prove availability', async () => {
    database.resolveCapability.mockResolvedValueOnce({
      schemaVersion: 1,
      projectId,
      capabilityKey: 'addons.feedback',
      availability: 'unavailable',
      decision: 'unknown',
      planKey: null,
      source: null,
      limit: null,
      meterKey: null,
      behavior: 'observe',
      enforcement: 'advisory',
    });

    await expect(deactivateProjectAddon(userContext, projectId, 'feedback', { expectedRevision: 1 })).resolves.toMatchObject({
      status: 'unavailable',
      enabled: false,
      availability: { available: false, availability: 'unavailable', decision: 'unknown' },
    });
    database.resolveCapability.mockResolvedValueOnce({
      schemaVersion: 1,
      projectId,
      capabilityKey: 'addons.feedback',
      availability: 'unavailable',
      decision: 'unknown',
      planKey: null,
      source: null,
      limit: null,
      meterKey: null,
      behavior: 'observe',
      enforcement: 'advisory',
    });
    await expect(activateProjectAddon(userContext, projectId, 'feedback', { expectedRevision: 2 })).rejects.toMatchObject({
      code: 'addon:unavailable',
      details: { availability: 'unavailable', decision: 'unknown', planKey: null },
    });
  });

  it('keeps an unauthorized project selector opaque across tenants', async () => {
    database.authorizeProject.mockResolvedValueOnce(null);
    await expect(deactivateProjectAddon(userContext, 'other-project', 'feedback', { expectedRevision: 1 })).rejects.toMatchObject({
      code: 'database:not_found',
      status: 404,
    });
    expect(database.transaction).not.toHaveBeenCalled();
  });

  it('maps a revision-zero unique create race to the same stable conflict', async () => {
    rows.delete('issue-links');
    forceCreateConflict = 'issue-links';
    await expect(
      updateProjectAddon(userContext, projectId, 'issue-links', {
        expectedRevision: 0,
        config: { urlTemplate: 'https://github.com/acme/docs/issues/new?path={path}' },
      }),
    ).rejects.toMatchObject({ code: 'addon:revision_conflict', status: 409 });
    expect(auditEvents).toHaveLength(0);
  });

  it('keeps empty URL-template add-on projections valid durable JSON', async () => {
    await updateProjectAddon(userContext, projectId, 'edit-suggestions', { expectedRevision: 0, config: {} });
    await updateProjectAddon(userContext, projectId, 'issue-links', { expectedRevision: 0, config: {} });

    const addons = parseAddonConfigRecord(projectConfig.addons);
    expect(addons).not.toHaveProperty('editUrl');
    expect(addons).not.toHaveProperty('issueUrl');
    expect(addons).toMatchObject({ editSuggestions: true, issueLinks: true });
    expect(JSON.parse(JSON.stringify(projectConfig))).toEqual(projectConfig);
    expect(auditEvents).toHaveLength(2);
  });

  it('rejects an audit cursor that belongs to a different filtered add-on', async () => {
    database.findAuditCursor.mockResolvedValue(null);

    await expect(
      listProjectAddonAuditEvents(userContext, projectId, { addonId: 'consent-banner', cursor: 'feedback-event', limit: 30 }),
    ).rejects.toMatchObject({ code: 'database:not_found', status: 404 });
    expect(database.findAuditCursor).toHaveBeenCalledWith({
      where: { id: 'feedback-event', projectId, addonKey: 'consent-banner' },
      select: { id: true },
    });
    expect(database.listAuditEvents).not.toHaveBeenCalled();
  });
});
