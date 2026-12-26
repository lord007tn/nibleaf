import { MemberRole } from '@nibleaf/shared/constants';
import { Hono } from 'hono';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ role: 'admin', rehearse: vi.fn(), run: vi.fn(), track: vi.fn(), notify: vi.fn() }));
vi.mock('@/actions/importers', () => ({
  importers: { gitbook: { run: mocks.run }, mintlify: { run: vi.fn() }, ghost: { run: vi.fn() } },
  rehearseGitBookImport: mocks.rehearse,
}));
vi.mock('@/actions/analytics', () => ({ trackProjectEvent: mocks.track }));
vi.mock('@/actions/notifications', () => ({ createNotificationsForOrgMembers: mocks.notify }));
vi.mock('@/lib/access', () => ({
  resolveSiteAccess: async () => ({ project: { id: 'p1' }, organizationId: 'org', role: mocks.role }),
}));
vi.mock('@/lib/hono/context', async (original) => ({
  ...(await original<typeof import('@/lib/hono/context')>()),
  getContextOrganizationIdOrThrow: () => 'org',
  getContextUserOrThrow: () => ({ id: 'user' }),
}));
// Only the sign-in is replaced: the role check is the real one.
vi.mock('@/middlewares/guard', async (original) => ({
  ...(await original<typeof import('@/middlewares/guard')>()),
  isAuthenticated: async (ctx: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
    ctx.set('user', { id: 'user' });
    await next();
  },
}));

import { AppError } from '@/errors';
import handlers from './handlers';

const app = new Hono()
  .route('/projects/:projectId/import', handlers)
  .onError((error, ctx) => (error instanceof AppError ? ctx.json(error.toJSON(), error.status) : ctx.json({ error: String(error) }, 500)));
const post = (path: string, body: unknown = { repo: 'acme/handbook' }) =>
  app.request(`/projects/p1/import/${path}`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  });

beforeEach(() => {
  mocks.role = MemberRole.ADMIN;
  mocks.rehearse.mockReset().mockResolvedValue({ version: 1 });
  mocks.run.mockReset().mockResolvedValue({ imported: 1, updated: 0, skipped: 0, warnings: [] });
  mocks.track.mockReset().mockResolvedValue(undefined);
  mocks.notify.mockReset().mockResolvedValue(undefined);
});

it('previews a GitBook import for an admin, without recording an import', async () => {
  const response = await post('gitbook/rehearsal');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ data: { version: 1 } });
  expect(mocks.rehearse).toHaveBeenCalledWith({ organizationId: 'org', projectId: 'p1', input: expect.objectContaining({ repo: 'acme/handbook' }) });
  expect(mocks.run).not.toHaveBeenCalled();
  expect(mocks.track).not.toHaveBeenCalled();
  expect(mocks.notify).not.toHaveBeenCalled();
});

it.each([MemberRole.MEMBER, MemberRole.VIEWER])('refuses a preview to a %s', async (role) => {
  mocks.role = role;
  expect((await post('gitbook/rehearsal')).status).toBe(403);
  expect(mocks.rehearse).not.toHaveBeenCalled();
});

it('does not run a preview and an import of one site together', async () => {
  let finish: (value: unknown) => void = () => undefined;
  const held = new Promise((resolve) => {
    finish = resolve;
  });
  mocks.rehearse.mockReturnValue(held);
  const preview = post('gitbook/rehearsal');
  await vi.waitFor(() => expect(mocks.rehearse).toHaveBeenCalled());
  const refused = await post('gitbook');
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({ error: { code: 'import:in_progress' } });
  finish({ version: 1 });
  expect((await preview).status).toBe(200);
  expect((await post('gitbook')).status).toBe(200);
});
