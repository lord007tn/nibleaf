import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  update: vi.fn(),
  forget: vi.fn(),
  warn: vi.fn(),
  fail: false,
}));

vi.mock('@nibleaf/database', () => {
  const prisma = {
    $transaction: (run: (tx: unknown) => unknown) => run(prisma),
    $queryRaw: vi.fn(async () => []),
    page: { findFirst: async () => null },
    openApiMentionDismissal: { deleteMany: mocks.forget },
    openApiDocument: {
      findUnique: async () => mocks.row,
      upsert: async ({ create, update }: { create: Record<string, unknown>; update: Record<string, unknown> }) => {
        mocks.update(update);
        mocks.row = mocks.row ? { ...mocks.row, ...update } : create;
        return { ...mocks.row, updatedAt: new Date(0) };
      },
    },
  };
  return { prisma };
});
vi.mock('@nibleaf/logger', () => ({ logger: { warn: mocks.warn } }));
vi.mock('./projects', () => ({ assertProjectInOrg: vi.fn() }));
vi.mock('@nibleaf/shared/openapi-changes', async (importOriginal) => {
  const original = await importOriginal<typeof import('@nibleaf/shared/openapi-changes')>();
  return {
    ...original,
    updateApiChanges: (input: Parameters<typeof original.updateApiChanges>[0]) => {
      if (mocks.fail) throw new Error('comparison failed');
      return original.updateApiChanges(input);
    },
  };
});

import type { StoredApiChanges } from '@nibleaf/shared/openapi-changes';
import { upsertOpenApiDocument } from './openapi';

const save = (properties: string[], rest: { title?: string } = {}) =>
  upsertOpenApiDocument('org', 'site', {
    title: rest.title ?? 'API',
    path: 'api-reference',
    source: {
      type: 'upload',
      content: JSON.stringify({
        openapi: '3.1.0',
        info: { title: 'API', version: '1' },
        paths: {},
        components: { schemas: { Charge: { type: 'object', properties: Object.fromEntries(properties.map((name) => [name, { type: 'string' }])) } } },
      }),
    },
  });
const names = () => (mocks.row?.changes as StoredApiChanges | undefined)?.changes.map(({ name }) => name);

beforeEach(() => {
  mocks.row = null;
  mocks.fail = false;
  vi.clearAllMocks();
});

describe('what a spec save remembers', () => {
  it('has nothing to compare on the first save', async () => {
    await save(['charge_id']);
    expect(mocks.row).not.toHaveProperty('changes');
  });

  it('keeps what each later save removed, and never returns it', async () => {
    await save(['charge_id', 'order_id']);
    const view = await save(['order_id']);
    expect(names()).toEqual(['charge_id']);
    expect(view).not.toHaveProperty('changes');
    await save([]);
    expect(names()).toEqual(['order_id', 'charge_id']);
  });

  it('leaves the list alone when the document is the same or only the name changes', async () => {
    await save(['charge_id']);
    await save([]);
    vi.clearAllMocks();
    await save([], { title: 'Payments' });
    await upsertOpenApiDocument('org', 'site', { title: 'Billing', path: 'billing' });
    for (const [update] of mocks.update.mock.calls) expect(update).not.toHaveProperty('changes');
    expect(mocks.update).toHaveBeenLastCalledWith({ title: 'Billing', path: 'billing' });
    expect(names()).toEqual(['charge_id']);
    expect(mocks.forget).not.toHaveBeenCalled();
  });

  it('ignores a list that describes another document', async () => {
    await save(['charge_id', 'order_id']);
    await save(['order_id']);
    // An older release saved in between and knew nothing of the list.
    if (mocks.row) mocks.row.contentHash = 'saved-by-another-release';
    await save([]);
    expect(names()).toEqual(['order_id']);
  });

  it('forgets marks for changes that no longer hold', async () => {
    await save(['charge_id', 'order_id']);
    await save([]);
    expect(mocks.forget).not.toHaveBeenCalled();
    await save(['charge_id']);
    const [order] = (mocks.row?.changes as StoredApiChanges | undefined)?.changes ?? [];
    expect(order?.name).toBe('order_id');
    expect(mocks.forget).toHaveBeenCalledWith({ where: { projectId: 'site', changeKey: { notIn: [order?.key] } } });
  });

  it('still saves the document when it cannot be compared', async () => {
    await save(['charge_id']);
    mocks.fail = true;
    await expect(save([])).resolves.toMatchObject({ title: 'API' });
    expect(mocks.row).not.toHaveProperty('changes');
    expect(mocks.warn).toHaveBeenCalledOnce();
  });
});
