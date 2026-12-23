import { Hono } from 'hono';
import { contextStorage } from 'hono/context-storage';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError, conflict, notFound } from '@/errors';
import type { HonoEnv } from '@/lib/hono/context';

const mocks = vi.hoisted(() => ({
  role: 'member' as string | null,
  userId: 'user',
  assertProjectInOrg: vi.fn(),
  actions: { list: vi.fn(), results: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() },
}));
vi.mock('@nibleaf/database', () => ({
  prisma: {
    user: { findUnique: async () => ({ suspendedAt: null }) },
    project: { findUnique: async () => ({ id: 'project', organizationId: 'org' }) },
    member: { findUnique: async () => (mocks.role ? { role: mocks.role } : null) },
  },
}));
vi.mock('@/actions/projects', () => ({
  assertProjectInOrg: mocks.assertProjectInOrg,
  assertProjectAccess: async () => {
    if (!mocks.role) throw new AppError({ code: 'database:not_found' });
    return { project: { id: 'project', organizationId: 'org' }, organizationId: 'org', role: mocks.role };
  },
}));
vi.mock('@/actions/reader-checks', () => ({
  listReaderChecks: mocks.actions.list,
  getReaderCheckResults: mocks.actions.results,
  createReaderCheck: mocks.actions.create,
  updateReaderCheck: mocks.actions.update,
  deleteReaderCheck: mocks.actions.remove,
}));

import handlers from './handlers';

const app = new Hono<HonoEnv>();
app.use('*', contextStorage());
app.use('*', async (c, next) => {
  c.set('user', mocks.userId ? { id: mocks.userId, name: 'User', email: 'user@example.com' } : null);
  c.set('organizationId', null);
  c.set('membership', null);
  await next();
});
app.onError((e, c) => (e instanceof AppError ? c.json(e.toJSON(), e.status) : c.json({ error: 'failed' }, 500)));
app.route('/projects/:projectId/reader-checks', handlers);

const base = '/projects/project/reader-checks';
const send = (method: string, path = '', body?: unknown) =>
  app.request(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const body = { question: 'How do I export?', languageCode: 'en', targets: [{ pageId: 'page' }] };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.role = 'member';
  mocks.userId = 'user';
  mocks.actions.list.mockResolvedValue([]);
  mocks.actions.results.mockResolvedValue({ status: 'too-large' });
  mocks.actions.create.mockResolvedValue({ id: 'check', ...body });
  mocks.actions.update.mockResolvedValue({ id: 'check', ...body });
});

describe('search question routes', () => {
  it('lets an Editor read and write, always within the site in the URL', async () => {
    expect((await send('GET')).status).toBe(200);
    expect((await send('POST', '', { ...body, question: '  How do   I export? ' })).status).toBe(201);
    expect(mocks.actions.create).toHaveBeenCalledWith('project', body);
    expect((await send('PATCH', '/check', { question: 'New' })).status).toBe(200);
    expect(mocks.actions.update).toHaveBeenCalledWith('project', 'check', { question: 'New' });
    const removed = await send('DELETE', '/check');
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ data: { id: 'check' } });
    expect(mocks.actions.remove).toHaveBeenCalledWith('project', 'check');
    expect(mocks.assertProjectInOrg.mock.calls).toEqual(Array.from({ length: 4 }, () => ['org', 'project']));
  });

  it('refuses writes from a Viewer, and everything from outsiders', async () => {
    mocks.role = 'viewer';
    expect((await send('GET')).status).toBe(200);
    expect((await send('POST', '', body)).status).toBe(403);
    expect((await send('PATCH', '/check', { question: 'New' })).status).toBe(403);
    expect((await send('DELETE', '/check')).status).toBe(403);
    mocks.role = null;
    for (const path of ['', '/results']) expect((await send('GET', path)).status).toBe(404);
    mocks.userId = '';
    for (const path of ['', '/results']) expect((await send('GET', path)).status).toBe(401);
    expect(mocks.actions.results).not.toHaveBeenCalled();
  });

  it('keeps results out of every cache and stops a site after 6 runs a minute, whoever asks', async () => {
    const first = await send('GET', '/results?draft=draft-hash');
    expect(first.headers.get('cache-control')).toBe('private, no-store');
    expect(mocks.actions.results).toHaveBeenCalledWith('project', 'draft-hash');
    for (let run = 1; run < 6; run += 1) expect((await send('GET', '/results')).status).toBe(200);
    mocks.userId = 'colleague';
    expect((await send('GET', '/results')).status).toBe(429);
    expect(mocks.actions.results).toHaveBeenCalledTimes(6);
    expect((await app.request('/projects/other/reader-checks/results')).status).toBe(200);
  });

  it('answers the two conflicts so the app can tell them apart', async () => {
    for (const reason of ['reader_check_duplicate', 'reader_check_limit']) {
      mocks.actions.create.mockRejectedValueOnce(conflict('No.', { reason }));
      const response = await send('POST', '', body);
      expect(response.status).toBe(409);
      expect(JSON.stringify(await response.json())).toContain(reason);
    }
  });

  it('refuses a bad body and passes on a missing question', async () => {
    expect((await send('POST', '', { ...body, targets: [] })).status).toBe(422);
    expect((await send('PATCH', '/check', {})).status).toBe(422);
    expect(mocks.actions.create).not.toHaveBeenCalled();
    mocks.actions.remove.mockRejectedValueOnce(notFound('question'));
    expect((await send('DELETE', '/other')).status).toBe(404);
  });
});
