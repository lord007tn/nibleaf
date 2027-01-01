import { MemberRole } from '@nibleaf/shared/constants';
import { Hono } from 'hono';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ role: 'admin', rehearse: vi.fn(), run: vi.fn(), log: vi.fn(), track: vi.fn(), notify: vi.fn() }));
vi.mock('@/actions/importers', () => ({
  importers: { gitbook: { run: mocks.run }, mintlify: { run: mocks.run }, ghost: { run: mocks.run } },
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
    ctx.set('locale', 'ar');
    ctx.set('user', { id: 'user' });
    await next();
  },
}));

import { importFailure } from '@/actions/importers/import-failure';
import { AppError, conflict } from '@/errors';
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

it.each(['mintlify', 'gitbook'])('passes the interface language to %s', async (path) => {
  expect((await post(path)).status).toBe(200);
  expect(mocks.run).toHaveBeenCalledWith(expect.objectContaining({ locale: 'ar' }));
});

it('keeps the Mintlify slot until completion even if the connection drops', async () => {
  const connection = new AbortController();
  let finish: (value: unknown) => void = () => undefined;
  mocks.run.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const first = app.request('/projects/p1/import/mintlify', {
    method: 'POST',
    signal: connection.signal,
    body: JSON.stringify({ repo: 'acme/handbook' }),
    headers: { 'Content-Type': 'application/json' },
  });
  await vi.waitFor(() => expect(mocks.run).toHaveBeenCalled());
  connection.abort();
  const second = await post('mintlify');
  finish({ imported: 1, updated: 0, skipped: 0, warnings: [] });
  expect((await first).status).toBe(200);
  expect(second.status).toBe(409);
  expect(mocks.run.mock.calls[0]?.[0].signal).toBeUndefined();
  expect((await post('mintlify')).status).toBe(200);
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
const answerOf = async (response: Response): Promise<Record<string, unknown>> => ({
  status: response.status,
  ...((await response.json()) as { error: Record<string, unknown> }).error,
});

it.each([
  [
    'a transaction that was already committed',
    'Transaction already closed: A query cannot be executed on a committed transaction.',
    'a transaction was used after it had closed',
  ],
  [
    'a transaction that was rolled back',
    'Transaction already closed: A query cannot be executed on a transaction that was rolled back.',
    'a transaction was used after it had closed',
  ],
  ['a transaction nobody knows', 'Transaction not found. Transaction ID is invalid.', 'a transaction was not found'],
])('does not answer "busy, try again" for %s, and logs its cause', async (_case, message, description) => {
  failsAt(transactionError(message));
  expect(await answerOf(await post('gitbook'))).toMatchObject({ status: 500, code: 'import:failed', details: { mayHaveChanged: false } });
  expect(mocks.log).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      projectId: 'p1',
      importer: 'gitbook',
      stage: 'pages',
      answer: 'import:failed',
      cause: expect.objectContaining({ code: 'P2028', description }),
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

it.each([
  ['a timeout', transactionError(EXPIRED), 'import:timed_out', true],
  ['a mistake', transactionError('Transaction not found.'), 'import:failed', true],
])('says that the site may have changed after %s, when it may', async (_case, error, code, mayHaveChanged) => {
  failsAt(error, { stage: 'pages', mayHaveChanged });
  expect(await answerOf(await post('gitbook'))).toMatchObject({ code, details: { mayHaveChanged } });
});

it('does not promise that nothing changed when the last step fails for an unknown reason', async () => {
  failsAt(Object.assign(new Error('Server has closed the connection.'), { code: 'P1017' }), { stage: 'promote' });
  expect(await answerOf(await post('gitbook'))).toMatchObject({ code: 'import:failed', details: { mayHaveChanged: true } });
});

/** A raw query's error, as Prisma and its PostgreSQL adapter nest it. */
const rawQueryError = (originalCode: string, originalMessage: string) =>
  Object.assign(new Error(`Raw query failed. Code: \`${originalCode}\`. Message: \`${originalMessage}\``), {
    name: 'PrismaClientKnownRequestError',
    code: 'P2010',
    meta: { driverAdapterError: { name: 'DriverAdapterError', cause: { originalCode, originalMessage, detail: originalMessage } } },
  });
const withStack = (error: Error, stack: string) => Object.assign(error, { stack });
const SOURCE_ROOT = process.cwd().replaceAll('\\', '/');

it.each([
  [
    'a unique value in PostgreSQL',
    Object.assign(new Error('Key (title)=(SECRET roadmap) already exists.'), {
      name: 'DatabaseError',
      code: '23505',
      detail: 'Key (title)=(SECRET)',
    }),
    { code: '23505', description: 'a value that must be unique already exists' },
  ],
  [
    'the parameters of a raw query',
    rawQueryError('22P02', "invalid input syntax, parameters: 'SECRET', 'SECRET-2'"),
    { code: 'P2010', description: 'a raw query failed', cause: { cause: { code: '22P02', description: 'a value has the wrong format' } } },
  ],
  ['an unquoted token', new TypeError('Bad credentials ghp_SECRET for sk_live_SECRET'), { name: 'TypeError', description: 'unrecognised' }],
  [
    'a local file path',
    Object.assign(new Error("ENOENT: no such file or directory, open '/srv/SECRET/export.json'"), {
      code: 'ENOENT',
      path: '/srv/SECRET/export.json',
    }),
    { code: 'ENOENT', description: 'a file was not found' },
  ],
  [
    'a storage key',
    Object.assign(new Error('The key "sites/SECRET/image.png" does not exist'), {
      name: 'NoSuchKey',
      code: 'NoSuchKey',
      Key: 'sites/SECRET/image.png',
    }),
    { name: 'NoSuchKey', description: 'unrecognised' },
  ],
  [
    'a recognised cause below another error',
    new Error('Outer SECRET', { cause: Object.assign(new Error('read ECONNRESET SECRET'), { code: 'ECONNRESET' }) }),
    { name: 'Error', cause: { code: 'ECONNRESET', description: 'the connection was closed' } },
  ],
  [
    'a stack frame named after the imported files',
    withStack(new Error('Bad page'), `Error: Bad page\n    at SECRET (${SOURCE_ROOT}/src/SECRET.ts:1:2)\n    at /srv/export/SECRET.md:3:4`),
    { name: 'Error', description: 'unrecognised' },
  ],
  ['a message that looks like a stack', new Error(`Bad page:\n    at SECRET (${SOURCE_ROOT}/src/SECRET.ts:1:2)`), { name: 'Error' }],
  ['a parser error that quotes the page', new SyntaxError('Unexpected token S, "SECRET page text" is not valid JSON'), { name: 'SyntaxError' }],
  [
    'a Prisma error that lists its values',
    Object.assign(new Error('Invalid value: content: SECRET'), { name: 'PrismaClientValidationError' }),
    { name: 'PrismaClientValidationError' },
  ],
  ['a code made of data', Object.assign(new Error('x'), { name: 'SECRET name', code: 'SECRET code' }), { description: 'unrecognised' }],
  [
    'the values next to a model and its fields',
    Object.assign(new Error('Unique constraint failed'), {
      name: 'PrismaClientKnownRequestError',
      code: 'P2002',
      meta: { modelName: 'Page', target: ['projectId', 'slug', 'SECRET value'], value: 'SECRET' },
    }),
    { code: 'P2002', model: 'Page', fields: ['projectId', 'slug'], description: 'a value that must be unique already exists' },
  ],
])('keeps data out of the answer and the log, and still says what failed: %s', async (_case, error, cause) => {
  failsAt(error);
  const response = await post('gitbook');
  expect(await response.text()).not.toContain('SECRET');
  expect(mocks.log).toHaveBeenCalledOnce();
  expect(JSON.stringify(mocks.log.mock.calls)).not.toContain('SECRET');
  expect(mocks.log.mock.calls[0]?.[0]).toMatchObject({ projectId: 'p1', importer: 'gitbook', stage: 'pages', cause });
});

it('logs where in our own source an error was thrown, and nothing else about the stack', async () => {
  failsAt(new Error('Bad page'));
  await post('gitbook');
  const at: string[] = mocks.log.mock.calls[0]?.[0]?.cause?.at ?? [];
  expect(at[0]).toMatch(/^apps\/server\/src\/modules\/app\/imports\/handlers\.test\.ts:\d+$/);
  expect(at.every((line) => /^(?:apps|packages)\/[\w-]+\/src\/[\w./-]+:\d+$/.test(line))).toBe(true);
});

it('answers and logs a preview that fails like an import', async () => {
  mocks.rehearse.mockRejectedValue(new RangeError('Invalid code point 1114112'));
  expect(await answerOf(await post('gitbook/rehearsal'))).toMatchObject({ status: 500, code: 'import:failed', details: { mayHaveChanged: false } });
  expect(mocks.log).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ stage: 'preview', cause: expect.objectContaining({ name: 'RangeError' }) }),
    expect.any(String),
  );
});

it('leaves an answer that already says why as it is, and out of the log', async () => {
  failsAt(new AppError({ code: 'import:limit', message: 'Too large.' }));
  expect(await answerOf(await post('gitbook'))).toMatchObject({ status: 422, code: 'import:limit' });
  expect(mocks.log).not.toHaveBeenCalled();
});

it.each([
  ['a class name', Object.assign(new Error('x'), { name: 'CustomerSecret' }), { name: 'Error', description: 'unrecognised' }],
  [
    'a constraint field',
    Object.assign(new Error('x'), {
      name: 'PrismaClientKnownRequestError',
      code: 'P2002',
      meta: { modelName: 'Page', target: ['ghp_SECRET', 'slug'] },
    }),
    { name: 'PrismaClientKnownRequestError', code: 'P2002', model: 'Page', fields: ['slug'] },
  ],
  [
    'a constraint field without a model',
    Object.assign(new Error('x'), { code: 'P2002', meta: { target: ['ghp_SECRET', 'CustomerSecret'] } }),
    { code: 'P2002' },
  ],
  ['a model', Object.assign(new Error('x'), { code: 'P2025', meta: { modelName: 'CustomerSecret' } }), { code: 'P2025' }],
  ['a code that looks like a system error', Object.assign(new Error('x'), { code: 'ESECRET' }), { description: 'unrecognised' }],
  ['a code that looks like our own', Object.assign(new Error('x'), { code: 'customer:secret' }), { description: 'unrecognised' }],
])('logs only names it knows, also below another error: %s', async (_case, error, cause) => {
  for (const thrown of [error, new Error('Outer', { cause: error })]) {
    mocks.log.mockReset();
    failsAt(thrown);
    await post('gitbook');
    expect(JSON.stringify(mocks.log.mock.calls)).not.toMatch(/secret/i);
    const logged = mocks.log.mock.calls[0]?.[0]?.cause;
    expect(thrown === error ? logged : logged.cause).toMatchObject(cause);
  }
});

it.each([
  [
    'a path',
    new AppError({ code: 'import:incomplete', message: 'Missing.', details: { path: 'private?token=SECRET.md', sourceFile: 'a.md' } }),
    { sourceFile: 'a.md' },
  ],
  ['a language code', conflict('A language with that code already exists.', { code: 'SECRET' }), undefined],
  [
    'the pages of a refused promote',
    new AppError({
      code: 'branch:promote_blocked',
      message: 'Move SECRET first.',
      details: { reason: 'cycle', changedOnMainSinceFork: [{ title: 'SECRET' }] },
    }),
    { reason: 'cycle' },
  ],
  [
    'the addresses of pages that are too large',
    new AppError({
      code: 'page:too_large',
      message: 'These pages are too large: guides/SECRET.',
      details: { bytes: 3, limit: 2, pages: [{ path: 'SECRET' }] },
    }),
    { limit: 2 },
  ],
  [
    'a Ghost tag that is not a language',
    new AppError({ code: 'http:bad_request', message: 'Add these.', details: { reason: 'languages_missing', tags: ['ar', 'pt-br', 'SECRET'] } }),
    { reason: 'languages_missing', tags: ['ar', 'pt-br'] },
  ],
])('checks what an answer from anywhere in an import carries: %s', async (_case, error, details) => {
  failsAt(error);
  const answer = await answerOf(await post('gitbook'));
  expect(JSON.stringify(answer)).not.toContain('SECRET');
  expect(answer).toMatchObject({ status: error.status, code: error.code });
  expect(answer.details).toEqual(details);
});

it('keeps what the dashboard needs from a GitHub refusal', async () => {
  const details = { provider: 'github', providerStatus: 403, reason: 'github_rate_limited', retryMinutes: 12 };
  failsAt(new AppError({ code: 'http:bad_request', message: 'Limit.', details }));
  expect((await answerOf(await post('gitbook'))).details).toEqual(details);
});

it('does not repeat the values of a request that is not valid', async () => {
  const response = await post('gitbook', { repo: 'https://user:SECRET@host/x?token=SECRET', branch: 5, sourceUrl: 'SECRET' });
  expect(response.status).toBe(422);
  expect(await response.text()).not.toContain('SECRET');
});

it.each(['mintlify', 'gitbook', 'ghost', 'gitbook/rehearsal'])('keeps signed source URLs out of failed %s responses', async (route) => {
  const url = 'https://example.invalid/nav.json?token=fixture';
  const failure = new AppError({ code: 'page:too_large', message: `Could not save ${url}`, details: { path: url, sourceFile: 'guide.md' } });
  (route === 'gitbook/rehearsal' ? mocks.rehearse : mocks.run).mockRejectedValue(failure);
  const answer = await answerOf(await post(route));
  expect(answer).toMatchObject({ code: failure.code, details: { sourceFile: 'guide.md' } });
  expect(JSON.stringify(answer)).not.toMatch(/example\.invalid|\?|fixture/);
});

it('does not pass a raw cause to the global 5xx logger after describing the import failure', () => {
  const error = importFailure(new Error('https://example.invalid/nav.json?token=fixture#private'), {
    projectId: 'p1',
    importer: 'gitbook',
    progress: { stage: 'source', mayHaveChanged: false },
  });
  expect(error.code).toBe('import:failed');
  expect(error.cause).toBeUndefined();
  expect(JSON.stringify(mocks.log.mock.calls)).not.toContain('fixture');
});
