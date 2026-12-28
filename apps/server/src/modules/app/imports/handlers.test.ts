import { MemberRole } from '@nibleaf/shared/constants';
import { Hono } from 'hono';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ role: 'admin', rehearse: vi.fn(), run: vi.fn(), log: vi.fn(), track: vi.fn(), notify: vi.fn() }));
vi.mock('@/actions/importers', () => ({
  importers: { gitbook: { run: mocks.run }, mintlify: { run: vi.fn() }, ghost: { run: vi.fn() } },
  rehearseGitBookImport: mocks.rehearse,
}));
vi.mock('@nibleaf/logger', async (original) => ({
  ...(await original<typeof import('@nibleaf/logger')>()),
  createLogger: () => ({ error: mocks.log, warn: mocks.log }),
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
  mocks.log.mockReset();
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

/** Prisma's own messages: every one of these has the code P2028. */
const transactionError = (message: string) => Object.assign(new Error(`Transaction API error: ${message}`), { code: 'P2028' });
const EXPIRED =
  'A query cannot be executed on an expired transaction. The timeout for this transaction was 5000 ms, however 5012 ms passed since the start of the transaction.';
type Progress = { stage: string; mayHaveChanged: boolean };
/** An importer that fails while it creates pages. */
const failsAt = (error: unknown, progress: Partial<Progress> = { stage: 'pages' }) =>
  mocks.run.mockImplementation(async (context: { progress: Progress }) => {
    Object.assign(context.progress ?? {}, progress);
    throw error;
  });
const answerOf = async (response: Response) => ({ status: response.status, ...((await response.json()) as { error: Record<string, unknown> }).error });

it.each([
  ['a transaction that was already committed', 'Transaction already closed: A query cannot be executed on a committed transaction.'],
  ['a transaction that was rolled back', 'Transaction already closed: A query cannot be executed on a transaction that was rolled back.'],
  ['a transaction nobody knows', 'Transaction not found. Transaction ID is invalid.'],
])('does not answer "busy, try again" for %s, and logs its cause', async (_case, message) => {
  failsAt(transactionError(message));
  expect(await answerOf(await post('gitbook'))).toMatchObject({ status: 500, code: 'import:failed', details: { mayHaveChanged: false } });
  expect(mocks.log).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      projectId: 'p1',
      importer: 'gitbook',
      stage: 'pages',
      answer: 'import:failed',
      cause: expect.objectContaining({ code: 'P2028', message: `Transaction API error: ${message}` }),
    }),
    expect.any(String),
  );
});

it('says that an import timed out while it created pages, and that nothing changed', async () => {
  failsAt(transactionError(EXPIRED));
  expect(await answerOf(await post('gitbook'))).toMatchObject({ status: 503, code: 'import:timed_out', details: { mayHaveChanged: false } });
  expect(mocks.log).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ projectId: 'p1', importer: 'gitbook', stage: 'pages', cause: expect.objectContaining({ code: 'P2028' }) }),
    expect.any(String),
  );
});
