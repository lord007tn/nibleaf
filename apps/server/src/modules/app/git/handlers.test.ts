import { Hono } from 'hono';
import { contextStorage } from 'hono/context-storage';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError, conflict } from '@/errors';
import type { HonoEnv } from '@/lib/hono/context';

const mocks = vi.hoisted(() => ({
  role: 'member' as string,
  authorizeGitHub: vi.fn(async () => ({ login: 'octocat', name: 'The Octocat' })),
  connectGitHub: vi.fn(),
  resolveGitConflicts: vi.fn(),
  retryGitOperation: vi.fn(),
}));

vi.mock('@/actions/projects', () => ({
  assertProjectAccess: async () => {
    const role = mocks.role;
    if (!role) throw new AppError({ code: 'database:not_found' });
    return { organizationId: 'org-1', role };
  },
}));

vi.mock('@nibleaf/database', () => ({
  prisma: {
    user: { findUnique: vi.fn(async () => ({ suspendedAt: null })) },
    project: { findUnique: vi.fn(async () => ({ id: 'project', organizationId: 'org' })) },
    member: { findUnique: vi.fn(async () => ({ role: mocks.role })) },
  },
}));

vi.mock('@/actions/git/workflow', () => ({
  authorizeGitHub: mocks.authorizeGitHub,
  connectGitHub: mocks.connectGitHub,
  getGitWorkspaceStatus: vi.fn(),
  queueGitOperation: vi.fn(),
  resolveGitConflict: vi.fn(),
  resolveGitConflicts: mocks.resolveGitConflicts,
  retryGitOperation: mocks.retryGitOperation,
  rotateConnectionWebhookSecret: vi.fn(),
}));

import handlers from './handlers';

const appFor = (authenticated: boolean) => {
  const app = new Hono<HonoEnv>();
  app.use('*', contextStorage());
  app.use('*', async (ctx, next) => {
    ctx.set('user', authenticated ? { id: 'user', name: 'User', email: 'user@example.com' } : null);
    ctx.set('organizationId', null);
    ctx.set('membership', null);
    await next();
  });
  app.onError((error, ctx) =>
    error instanceof AppError ? ctx.json(error.toJSON(), error.status) : ctx.json({ error: { message: error.message } }, 500),
  );
  app.route('/projects/:projectId/git', handlers);
  return app;
};

describe('Git provider authorization permissions', () => {
  beforeEach(() => {
    mocks.role = 'member';
    vi.clearAllMocks();
  });

  it('does not accept provider credentials from anonymous callers', async () => {
    const response = await appFor(false).request('/projects/project/git/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'github_pat_12345678901234567890' }),
    });
    expect(response.status).toBe(401);
    expect(mocks.authorizeGitHub).not.toHaveBeenCalled();
  });

  it('requires a project admin to verify a provider identity', async () => {
    const response = await appFor(true).request('/projects/project/git/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'github_pat_12345678901234567890' }),
    });
    expect(response.status).toBe(403);
    expect(mocks.authorizeGitHub).not.toHaveBeenCalled();
  });

  it('validates and verifies an admin credential without persisting it', async () => {
    mocks.role = 'admin';
    const response = await appFor(true).request('/projects/project/git/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'github_pat_12345678901234567890' }),
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ data: { login: 'octocat', name: 'The Octocat' } });
    expect(mocks.authorizeGitHub).toHaveBeenCalledWith('github_pat_12345678901234567890');
  });
});

describe('Git conflict batches', () => {
  const input = { operationId: 'op', conflictIds: ['file'], revision: 'a'.repeat(64), resolution: 'OURS' };
  const submit = (body: object) =>
    appFor(true).request('/projects/project/git/conflicts/resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  beforeEach(() => {
    mocks.role = 'member';
    vi.clearAllMocks();
  });

  it('only lets members retry an operation by ID', async () => {
    const retry = () => appFor(true).request('/projects/project/git/operations/op/retry', { method: 'POST' });
    mocks.role = 'viewer';
    expect((await retry()).status).toBe(403);
    expect(mocks.retryGitOperation).not.toHaveBeenCalled();
    mocks.role = 'member';
    expect((await retry()).status).toBe(202);
    expect(mocks.retryGitOperation).toHaveBeenCalledWith('project', 'user', 'op');
  });

  it('requires the same member role as a single answer', async () => {
    mocks.role = 'viewer';
    expect((await submit(input)).status).toBe(403);
    expect(mocks.resolveGitConflicts).not.toHaveBeenCalled();
    mocks.role = 'member';
    mocks.resolveGitConflicts.mockRejectedValueOnce(conflict('The conflicts changed. Review the new list.'));
    expect((await submit(input)).status).toBe(409);
    expect(mocks.resolveGitConflicts).toHaveBeenCalledWith('project', 'user', input);
  });

  it('rejects custom and implicit answers, duplicate IDs, oversized lists and absent revisions', async () => {
    for (const invalid of [
      { resolution: 'CUSTOM' },
      { content: null },
      { content: 'draft' },
      { conflictIds: [] },
      { conflictIds: ['x', 'x'] },
      { conflictIds: Array.from({ length: 201 }, (_, i) => String(i)) },
      { revision: undefined },
    ]) {
      expect((await submit({ ...input, ...invalid })).status).toBe(422);
    }
    expect(mocks.resolveGitConflicts).not.toHaveBeenCalled();
  });
});

describe('Git connection save conflicts', () => {
  it('returns an ordinary safe 409 to an authorized admin', async () => {
    mocks.role = 'admin';
    mocks.connectGitHub.mockRejectedValueOnce(conflict('The repository connection changed. Refresh and save again.'));
    const response = await appFor(true).request('/projects/project-1/git/connection', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repository: 'fictional/docs', baseBranch: 'main', headBranch: 'nibleaf/docs' }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: { code: 'database:conflict', message: 'The repository connection changed. Refresh and save again.' },
    });
    expect(mocks.connectGitHub).toHaveBeenCalledWith('project-1', 'user', {
      repository: 'fictional/docs',
      baseBranch: 'main',
      headBranch: 'nibleaf/docs',
    });
  });
});
