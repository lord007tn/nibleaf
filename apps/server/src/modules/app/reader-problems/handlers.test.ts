import { Hono } from 'hono';
import { contextStorage } from 'hono/context-storage';
import { beforeEach, expect, it, vi } from 'vitest';
import { AppError } from '@/errors';
import type { HonoEnv } from '@/lib/hono/context';

const mocks = vi.hoisted(() => ({ role: 'viewer' as string | null, list: vi.fn(), dismiss: vi.fn(), restore: vi.fn() }));
vi.mock('@nibleaf/database', () => ({ prisma: { user: { findUnique: async () => ({ suspendedAt: null }) } } }));
vi.mock('@/actions/projects', () => ({
  assertProjectAccess: async () => {
    if (!mocks.role) throw new AppError({ code: 'database:not_found' });
    return { project: { id: 'site', organizationId: 'org' }, organizationId: 'org', role: mocks.role };
  },
}));
vi.mock('@/actions/reader-problems', () => ({
  listReaderProblems: mocks.list,
  dismissReaderProblem: mocks.dismiss,
  restoreReaderProblem: mocks.restore,
}));

import handlers from './handlers';

const base = '/projects/site/reader-problems';
const signals = [{ kind: 'page', key: 'a'.repeat(64) }];
const app = new Hono<HonoEnv>()
  .use('*', contextStorage())
  .use('*', async (c, next) => {
    c.set('user', { id: 'user', name: 'User', email: 'user@example.com' });
    c.set('organizationId', null);
    c.set('membership', null);
    await next();
  })
  .route('/projects/:projectId/reader-problems', handlers);
app.onError((e, c) => (e instanceof AppError ? c.json(e.toJSON(), e.status) : c.json({ error: 'failed' }, 500)));
const post = (path: string, body: unknown = { signals }) =>
  app.request(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.role = 'viewer';
  mocks.list.mockResolvedValue({ problems: [] });
  mocks.dismiss.mockResolvedValue({});
  mocks.restore.mockResolvedValue({});
});

it('lets a Viewer read, uncached, but not dismiss or undo', async () => {
  const response = await app.request(base);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(mocks.list).toHaveBeenCalledWith('org', 'site');
  for (const path of ['/dismissals', '/dismissals/undo']) expect((await post(path)).status).toBe(403);
  expect(mocks.dismiss).not.toHaveBeenCalled();
  expect(mocks.restore).not.toHaveBeenCalled();
});
it('lets an Editor dismiss and undo', async () => {
  mocks.role = 'member';
  expect((await post('/dismissals')).status).toBe(200);
  expect(mocks.dismiss).toHaveBeenCalledWith('org', 'site', signals);
  expect((await post('/dismissals/undo')).status).toBe(200);
  expect(mocks.restore).toHaveBeenCalledWith('org', 'site', signals);
});
it('hides the website from anyone outside it', async () => {
  mocks.role = null;
  expect((await app.request(base)).status).toBe(404);
  for (const path of ['/dismissals', '/dismissals/undo']) expect((await post(path)).status).toBe(404);
  expect(mocks.list).not.toHaveBeenCalled();
});
it.each([
  ['no signals', { signals: [] }],
  ['too many signals', { signals: Array.from({ length: 21 }, () => signals[0]) }],
  ['reader text in place of a key', { signals: [{ kind: 'search', key: 'reset password' }] }],
  ['an unknown kind', { signals: [{ kind: 'comment', key: 'a'.repeat(64) }] }],
  ['extra fields', { signals, projectId: 'other-site' }],
])('refuses %s', async (_case, body) => {
  mocks.role = 'member';
  expect((await post('/dismissals', body)).status).toBe(422);
  expect(mocks.dismiss).not.toHaveBeenCalled();
});
