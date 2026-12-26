import { prisma } from '@nibleaf/database';
import { describe, expect, it, vi } from 'vitest';
import { isAdmin, isAdminOrNotFound } from './is-admin';

vi.mock('@nibleaf/database', () => ({ prisma: { user: { findUnique: vi.fn() } } }));
vi.mock('@/lib/hono/context', () => ({ getContextUserOrThrow: () => ({ id: 'user-1' }) }));

describe('platform admin guard', () => {
  it('allows a current platform admin role from the database', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ role: 'admin' } as never);
    const next = vi.fn(async () => undefined);
    await isAdmin({} as never, next);
    expect(next).toHaveBeenCalledOnce();
  });

  it.each([{ role: 'user' }, null])('rejects the account record %j', async (record) => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(record as never);
    const next = vi.fn(async () => undefined);
    await expect(isAdmin({} as never, next)).rejects.toMatchObject({ code: 'auth:insufficient_role' });
    expect(next).not.toHaveBeenCalled();
  });
});

describe('platform admin guard for routes others must not learn about', () => {
  const context = (user: { id: string } | null) => ({ get: () => user, req: { path: '/api/admin/server-status' } }) as never;
  const admin = { role: 'admin', banned: false, suspendedAt: null };

  it('allows a current platform admin', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(admin as never);
    const next = vi.fn(async () => undefined);
    await isAdminOrNotFound(context({ id: 'user-1' }), next);
    expect(next).toHaveBeenCalledOnce();
  });

  it.each([
    ['a member', { id: 'user-1' }, { ...admin, role: 'user' }],
    ['a suspended admin', { id: 'user-1' }, { ...admin, suspendedAt: new Date() }],
    ['a banned admin', { id: 'user-1' }, { ...admin, banned: true }],
    ['a deleted account', { id: 'user-1' }, null],
    ['an anonymous caller', null, admin],
  ])('answers %s as an address without a route', async (_name, user, record) => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(record as never);
    const next = vi.fn(async () => undefined);
    await expect(isAdminOrNotFound(context(user), next)).rejects.toMatchObject({ code: 'http:not_found', status: 404 });
    expect(next).not.toHaveBeenCalled();
  });
});
