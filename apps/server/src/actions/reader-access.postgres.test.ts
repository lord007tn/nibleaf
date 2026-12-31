import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '@nibleaf/database';
import { Hono } from 'hono';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppError } from '@/errors';
import type { HonoEnv } from '@/lib/hono/context';

vi.mock('@nibleaf/auth/server', () => ({ auth: { api: { getSession: vi.fn(async () => null) } } }));
vi.mock('@nibleaf/bullmq', () => ({ createJob: vi.fn(async () => undefined), QueueNames: { EMAIL: 'email', SEARCH: 'search' } }));
vi.mock('@nibleaf/email', () => ({ renderReaderInvitationEmail: vi.fn() }));
vi.mock('@/env', () => ({ env: { APP_URL: 'https://docs.example.invalid' } }));

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

// Opt in only against a migrated test database. Every fixture is synthetic and
// cleanup is restricted to the exact organizations created by this suite.
describe.skipIf(process.env.READER_ACCESS_POSTGRES !== '1')('reader access revocation in PostgreSQL', () => {
  let db: typeof import('@nibleaf/database');
  let readerAccess: typeof import('./reader-access');
  const organizationIds: string[] = [];

  beforeAll(async () => {
    db = await import('@nibleaf/database');
    readerAccess = await import('./reader-access');
  });
  afterAll(async () => {
    if (!db) return;
    try {
      await db.prisma.project.deleteMany({ where: { organizationId: { in: organizationIds } } });
      await db.prisma.organization.deleteMany({ where: { id: { in: organizationIds } } });
    } finally {
      await db.prisma.$disconnect();
    }
  });

  const fixture = async () => {
    const id = `reader-access-${randomUUID()}`;
    const organization = await db.prisma.organization.create({ data: { name: id } });
    organizationIds.push(organization.id);
    const project = await db.prisma.project.create({ data: { organizationId: organization.id, name: id, slug: id } });
    const audience = await db.prisma.audience.create({ data: { projectId: project.id, name: 'Staff' } });
    return { project, audience };
  };

  /** Backends in this database that are waiting on a lock held by another backend. */
  const blockedBackends = async () => {
    const [row] = await db.prisma.$queryRaw<Array<{ count: number }>>`
      SELECT count(*)::int AS count FROM pg_stat_activity
      WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0`;
    return row?.count ?? 0;
  };
  /** The same, but only those waiting for `holder`, or for another that waits for it. */
  const waitingFor = async (holder: number) => {
    const [row] = await db.prisma.$queryRaw<Array<{ count: number }>>`
      WITH RECURSIVE "waiting" AS (
        SELECT pid FROM pg_stat_activity WHERE ${holder}::int = ANY(pg_blocking_pids(pid))
        UNION
        SELECT "next".pid FROM pg_stat_activity AS "next" JOIN "waiting" ON "waiting".pid = ANY(pg_blocking_pids("next".pid))
      ) SELECT count(*)::int AS count FROM "waiting"`;
    return row?.count ?? 0;
  };
  const waitForBlocked = async (count: number, holder?: number) => {
    let blocked = 0;
    for (let attempt = 0; attempt < 150 && blocked < count; attempt++) {
      blocked = await (holder === undefined ? blockedBackends() : waitingFor(holder));
      if (blocked < count) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(blocked).toBeGreaterThanOrEqual(count);
  };

  /** Hold `lock` in an open transaction until the returned release() is called. */
  const hold = async (lock: (tx: Prisma.TransactionClient) => Promise<unknown>) => {
    let release: () => void = () => undefined;
    let held: () => void = () => undefined;
    let pid = 0;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const acquired = new Promise<void>((resolve) => {
      held = resolve;
    });
    const holder = db.prisma.$transaction(
      async (tx) => {
        await lock(tx);
        const [self] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        pid = self?.pid ?? 0;
        held();
        await gate;
      },
      { timeout: 15_000 },
    );
    await Promise.race([
      acquired,
      holder.then(() => {
        throw new Error('Lock holder exited early');
      }),
    ]);
    return {
      /** The backend that holds the lock. */
      pid,
      release: async () => {
        release();
        await holder;
      },
    };
  };

  const jwtFixture = async ({ groups = ['staff'] }: { groups?: string[] } = {}) => {
    const { project, audience } = await fixture();
    const identity = { subject: `subject-${randomUUID()}`, email: `reader-${randomUUID()}@example.invalid` };
    const issuer = 'https://idp.example.invalid';
    const { publicKey, privateKey } = await generateKeyPair('ES256', { extractable: true });
    const jwk = { ...(await exportJWK(publicKey)), kid: 'synthetic', alg: 'ES256' };
    const provider = await db.prisma.jwtAccessProvider.create({
      data: {
        projectId: project.id,
        enabled: true,
        issuer,
        audience: 'docs',
        publicJwks: { keys: [jwk] } as Prisma.InputJsonValue,
        claimMapping: { staff: audience.id },
      },
    });
    const sign = (includeEmail = true) =>
      new SignJWT({ groups, ...(includeEmail ? { email: identity.email } : {}) })
        .setProtectedHeader({ alg: 'ES256', kid: 'synthetic' })
        .setIssuer(issuer)
        .setAudience('docs')
        .setSubject(identity.subject)
        .setIssuedAt()
        .setExpirationTime('2m')
        .setJti(randomUUID())
        .sign(privateKey);

    const assertion = await sign();
    const app = new Hono<HonoEnv>();
    app.onError((error, ctx) => (error instanceof AppError ? ctx.json(error.toJSON(), error.status) : ctx.json({ error: error.message }, 500)));
    app.post('/jwt', async (ctx) => ctx.json(await readerAccess.jwtReaderHandoff(ctx, project.id, await ctx.req.text())));
    app.post('/activate', async (ctx) => ctx.json(await readerAccess.activateReaderInvitation(ctx, await ctx.req.text())));
    return {
      project,
      provider,
      assertion,
      identity,
      sign,
      activate: (body: string) => app.request('/activate', { method: 'POST', body }),
      exchange: (body = assertion) => app.request('/jwt', { method: 'POST', body }),
    };
  };

  it('signs in both first arrivals for the same reader', async () => {
    const { project, exchange, sign } = await jwtFixture();
    const second = await sign();
    // Both reads can finish, but neither insert can start until release.
    const held = await hold((tx) => tx.$executeRaw`LOCK TABLE "reader" IN SHARE MODE`);
    const responses = Promise.all([exchange(), exchange(second)]);
    try {
      await waitForBlocked(2, held.pid);
    } finally {
      await held.release();
    }
    expect((await responses).map((r) => r.status)).toEqual([200, 200]);
    const where = { projectId: project.id };
    expect(await db.prisma.reader.count({ where })).toBe(1);
    expect(await db.prisma.readerSession.count({ where: { ...where, revokedAt: null } })).toBe(2);
  });

  it.each(['subject', 'replacement', 'email', 'unchanged'])('checks previous links and sessions on portal sign-in (%s)', async (change) => {
    const { project, provider, identity, exchange, activate } = await jwtFixture();
    const projectId = project.id;
    const reader = await db.prisma.reader.create({
      data: {
        projectId,
        email: change === 'email' ? 'previous@example.invalid' : identity.email,
        externalSubject:
          change === 'subject' ? null : readerAccess.jwtReaderIdentity(provider.issuer, change === 'replacement' ? 'previous' : identity.subject),
      },
    });
    const link = async () => {
      const token = randomUUID();
      await db.prisma.readerInvitation.create({
        data: { projectId, readerId: reader.id, tokenHash: sha256(token), createdById: 'admin', expiresAt: new Date(Date.now() + 60_000) },
      });
      return token;
    };
    const viewer = (r: Response) =>
      readerAccess.resolveViewerAccess(projectId, 'READERS', new Headers({ cookie: r.headers.get('set-cookie')?.split(';')[0] ?? '' }));
    const previous = await activate(await link());
    expect(await viewer(previous)).toMatchObject({ kind: 'reader' });
    const spare = await link();
    const current = await exchange();
    expect(await viewer(current)).toMatchObject({ kind: 'reader' });
    expect(await db.prisma.reader.count({ where: { projectId } })).toBe(1);
    expect(Boolean(await viewer(previous))).toBe(change === 'unchanged');
    expect((await activate(spare)).status).toBe(change === 'unchanged' ? 200 : 404);
  });

  it.each(['subject', 'email'])('accepts concurrent portal updates to the same %s', async (change) => {
    const { project, provider, identity, exchange, sign } = await jwtFixture();
    const projectId = project.id;
    const { id } = await db.prisma.reader.create({
      data: {
        projectId,
        email: change === 'email' ? 'old@example.invalid' : identity.email,
        externalSubject: change === 'subject' ? null : readerAccess.jwtReaderIdentity(provider.issuer, identity.subject),
      },
    });
    const second = await sign();
    const held = await hold((tx) => tx.$queryRaw`SELECT "id" FROM "reader" WHERE "id"=${id} FOR UPDATE`);
    const responses = Promise.all([exchange(), exchange(second)]);
    try {
      await waitForBlocked(2, held.pid);
    } finally {
      await held.release();
    }
    expect((await responses).map((r) => r.status)).toEqual([200, 200]);
    expect(await db.prisma.readerSession.count({ where: { readerId: id, revokedAt: null } })).toBe(2);
  });

  it.each(['subject', 'email'])('preserves revocation of the %s holder', async (field) => {
    const { project, provider, identity, exchange, assertion } = await jwtFixture();
    const projectId = project.id;
    const revoked = { revokedAt: new Date(), status: 'REVOKED' };
    const subject = await db.prisma.reader.create({
      data: {
        projectId,
        externalSubject: readerAccess.jwtReaderIdentity(provider.issuer, identity.subject),
        ...(field === 'subject' ? revoked : {}),
      },
    });
    const email = await db.prisma.reader.create({ data: { projectId, email: identity.email, ...(field === 'email' ? revoked : {}) } });
    await expect(readerAccess.testJwtAccess(projectId, assertion)).rejects.toMatchObject({
      details: { revokedReader: field === 'subject' ? subject.id : identity.email },
    });
    await expect(readerAccess.unlinkPortalSubject(projectId, subject.id, 'admin', assertion)).rejects.toMatchObject({ status: 409 });
    expect(await db.prisma.reader.findUnique({ where: { id: subject.id } })).toEqual(subject);
    expect(await db.prisma.reader.findUnique({ where: { id: email.id } })).toEqual(email);
    expect((await exchange()).status).toBe(400);
  });

  it('uses the locked portal identity for session changes', async () => {
    const { project, provider, identity, exchange } = await jwtFixture();
    const projectId = project.id;
    const externalSubject = readerAccess.jwtReaderIdentity(provider.issuer, identity.subject);
    let scanned = false;
    let resume!: () => void;
    const paused = new Promise<void>((resolve) => {
      resume = resolve;
    });
    // Pause only the first exchange after its real PostgreSQL lock query.
    const transaction = db.prisma.$transaction.bind(db.prisma);
    const gate = vi.spyOn(db.prisma, '$transaction').mockImplementationOnce((write, options) =>
      transaction(
        (tx) =>
          write(
            new Proxy(tx, {
              get(target, key) {
                if (key !== '$queryRaw') return Reflect.get(target, key);
                return async (sql: TemplateStringsArray, ...args: unknown[]) => {
                  const rows = await tx.$queryRaw(sql, ...args);
                  if (sql.join('?').includes('FROM "reader"')) {
                    scanned = true;
                    await paused;
                  }
                  return rows;
                };
              },
            }),
          ),
        options,
      ),
    );
    const pending = exchange();
    try {
      await vi.waitFor(() => expect(scanned).toBe(true));
      const { id } = await db.prisma.reader.create({ data: { projectId, email: identity.email, externalSubject } });
      const held = await hold(async (tx) => {
        await tx.reader.update({ where: { id }, data: { email: 'changed@example.invalid' } });
        await tx.readerSession.create({
          data: { projectId, readerId: id, tokenHash: sha256(randomUUID()), expiresAt: new Date(Date.now() + 60_000) },
        });
      });
      try {
        resume();
        await waitForBlocked(1, held.pid);
      } finally {
        await held.release();
      }
      const response = await pending;
      expect(response.status).toBe(200);
      const headers = new Headers({ cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' });
      expect(await readerAccess.resolveViewerAccess(projectId, 'READERS', headers)).toMatchObject({ readerId: id });
      expect(await db.prisma.readerSession.count({ where: { readerId: id, revokedAt: null } })).toBe(1);
    } finally {
      resume();
      gate.mockRestore();
      await pending;
    }
  });

  it('keeps the email and sessions when the portal omits email', async () => {
    const { project, identity, exchange, sign } = await jwtFixture();
    expect((await exchange()).status).toBe(200);
    expect((await exchange(await sign(false))).status).toBe(200);
    const where = { projectId: project.id };
    expect(await db.prisma.reader.findFirst({ where })).toMatchObject({ email: identity.email });
    expect(await db.prisma.readerSession.count({ where: { ...where, revokedAt: null } })).toBe(2);
  });

  it('respects a committed revocation when unlinking', async () => {
    const { project, provider, identity, assertion } = await jwtFixture();
    const projectId = project.id;
    const externalSubject = readerAccess.jwtReaderIdentity(provider.issuer, identity.subject);
    const subject = await db.prisma.reader.create({ data: { projectId, externalSubject } });
    const target = await db.prisma.reader.create({ data: { projectId, email: identity.email } });
    const revokedAt = new Date();
    const held = await hold((tx) => tx.reader.update({ where: { id: subject.id }, data: { revokedAt, status: 'REVOKED' } }));
    const unlink = readerAccess.unlinkPortalSubject(projectId, subject.id, 'admin', assertion).catch((error: unknown) => error);
    try {
      await waitForBlocked(1, held.pid);
    } finally {
      await held.release();
    }
    expect(await unlink).toMatchObject({ status: 409 });
    expect(await db.prisma.reader.findUnique({ where: { id: subject.id } })).toMatchObject({ externalSubject, revokedAt, status: 'REVOKED' });
    expect(await db.prisma.reader.findUnique({ where: { id: target.id } })).toEqual(target);
    expect(await db.prisma.readerAuditLog.count({ where: { projectId } })).toBe(0);
  });

  it('lets an Admin unlink the conflicting portal subject and records the change', async () => {
    const { project, provider, identity, exchange, sign } = await jwtFixture();
    const projectId = project.id;
    const externalSubject = readerAccess.jwtReaderIdentity(provider.issuer, identity.subject);
    const original = await db.prisma.reader.create({ data: { projectId, externalSubject } });
    const target = await db.prisma.reader.create({ data: { projectId, email: identity.email } });
    expect((await exchange()).status).toBe(400);
    const sample = await sign();
    await expect(readerAccess.testJwtAccess(projectId, sample)).rejects.toMatchObject({
      details: { reason: 'jwt_two_readers', readerId: original.id },
    });
    const other = await fixture();
    const outside = await db.prisma.reader.create({ data: { projectId: other.project.id, externalSubject } });
    await expect(readerAccess.unlinkPortalSubject(projectId, outside.id, 'admin', sample)).rejects.toMatchObject({ status: 409 });
    expect(await db.prisma.reader.findUnique({ where: { id: outside.id } })).toEqual(outside);
    await expect(readerAccess.unlinkPortalSubject(projectId, target.id, 'admin', sample)).rejects.toMatchObject({ status: 409 });
    await readerAccess.unlinkPortalSubject(projectId, original.id, 'admin', sample);
    await expect(readerAccess.unlinkPortalSubject(projectId, original.id, 'admin', sample)).rejects.toMatchObject({ status: 409 });
    expect(await db.prisma.reader.findUnique({ where: { id: original.id } })).toMatchObject({ externalSubject: null });
    expect(await db.prisma.readerAuditLog.findFirst({ where: { projectId, readerId: original.id } })).toMatchObject({
      actorUserId: 'admin',
      action: 'PORTAL_SUBJECT_UNLINKED',
      metadata: { field: 'subject' },
    });
    expect(await (await exchange(sample)).json()).toMatchObject({ readerId: target.id });
  });

  it('completes a valid JWT exchange with exactly one session', async () => {
    // The exchange compares the locked row's updatedAt with the Prisma read of
    // the same row, so this also proves the two agree on the real driver.
    const { project, exchange } = await jwtFixture();
    const response = await exchange();

    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toContain(`nibleaf_reader_${project.id}=`);
    const sessions = await db.prisma.readerSession.findMany({ where: { projectId: project.id } });
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ source: 'JWT', revokedAt: null });
  });

  it('refuses a group named like a built-in object property, in the exchange and in Test JWT', async () => {
    const { project, assertion, exchange } = await jwtFixture({ groups: ['constructor'] });
    await expect(readerAccess.testJwtAccess(project.id, assertion)).rejects.toMatchObject({ status: 400, details: { reason: 'jwt_no_audience' } });
    const response = await exchange();
    expect(response.status).toBe(400);
    expect(await response.text()).toContain('The JWT claims do not map to an authorized audience.');
    expect(await db.prisma.reader.count({ where: { projectId: project.id } })).toBe(0);
  });

  it('refuses a token that points at two readers, in the exchange and in Test JWT, and writes nothing to either', async () => {
    const { project, provider, assertion, identity, exchange } = await jwtFixture();
    const externalSubject = readerAccess.jwtReaderIdentity(provider.issuer, identity.subject);
    await db.prisma.reader.create({ data: { projectId: project.id, email: 'old@example.invalid', externalSubject, status: 'ACTIVE' } });
    await db.prisma.reader.create({ data: { projectId: project.id, email: identity.email, status: 'ACTIVE' } });
    const readers = () => db.prisma.reader.findMany({ where: { projectId: project.id }, orderBy: { id: 'asc' }, include: { audiences: true } });
    const before = await readers();

    await expect(readerAccess.testJwtAccess(project.id, assertion)).rejects.toMatchObject({ status: 400, details: { reason: 'jwt_two_readers' } });
    const response = await exchange();
    expect(response.status).toBe(400);
    expect(await response.text()).toContain('The JWT assertion is invalid or expired.');
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(await readers()).toEqual(before);
    expect(await db.prisma.readerSession.count({ where: { projectId: project.id } })).toBe(0);
    const log = await db.prisma.readerAuditLog.findMany({ where: { projectId: project.id } });
    expect(log).toEqual([expect.objectContaining({ action: 'JWT_REJECTED', readerId: null, metadata: { reason: 'two_readers' } })]);
    // The token is used up, as any other refused one is.
    expect((await exchange()).status).toBe(409);
  });

  it('keeps the JWT provider disabled when the emergency sweep fails', async () => {
    const { project, provider } = await jwtFixture();
    const reader = await db.prisma.reader.create({ data: { projectId: project.id, email: `reader-${randomUUID()}@example.invalid` } });
    const session = await db.prisma.readerSession.create({
      data: { projectId: project.id, readerId: reader.id, tokenHash: sha256(randomUUID()), expiresAt: new Date(Date.now() + 60_000) },
    });
    const sessionLock = await hold((tx) => tx.$queryRaw`SELECT "id" FROM "reader_session" WHERE "id" = ${session.id} FOR UPDATE`);
    const revocation = readerAccess.emergencyRevoke(project.id, 'admin').then(
      () => null,
      (error: unknown) => error,
    );
    try {
      await waitForBlocked(1, sessionLock.pid);
      // Fail the sweep while it waits on the held session row.
      await db.prisma.$queryRaw`
        SELECT pg_cancel_backend(pid) FROM pg_stat_activity
        WHERE ${sessionLock.pid}::int = ANY(pg_blocking_pids(pid))`;
      expect(await revocation).not.toBeNull();
    } finally {
      await sessionLock.release();
    }

    expect(await db.prisma.jwtAccessProvider.findUniqueOrThrow({ where: { id: provider.id } })).toMatchObject({ enabled: false });
    expect(await db.prisma.readerSession.findUniqueOrThrow({ where: { id: session.id } })).toMatchObject({ revokedAt: null });
  });

  /** What an Admin reviews before restoring: the newest emergency, and how many readers it revoked. */
  const latestEmergency = async (projectId: string) => {
    const entry = await db.prisma.readerAuditLog.findFirstOrThrow({
      where: { projectId, action: 'EMERGENCY_REVOKE' },
      orderBy: { createdAt: 'desc' },
    });
    return { emergencyId: entry.id, readers: (entry.metadata as { readers: number }).readers };
  };
  const addReader = (projectId: string) => db.prisma.reader.create({ data: { projectId, email: `r-${randomUUID()}@example.invalid` } });
  const revokedIds = async (projectId: string) =>
    (await db.prisma.reader.findMany({ where: { projectId, revokedAt: { not: null } }, select: { id: true } })).map(({ id }) => id).sort();

  it('never restores together a reader revoked one by one, even in the same millisecond', async () => {
    const { project } = await fixture();
    const reader = await addReader(project.id);
    const [before, after] = [await addReader(project.id), await addReader(project.id)];
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    try {
      await readerAccess.revokeReader(project.id, before.id, 'admin');
      await readerAccess.emergencyRevoke(project.id, 'admin');
      await readerAccess.revokeReader(project.id, after.id, 'admin');
    } finally {
      vi.useRealTimers();
    }
    const { emergencyId } = await latestEmergency(project.id);
    expect(await readerAccess.restoreEmergencyRevokedReaders(project.id, 'admin', { emergencyId, readers: 1 })).toEqual({ readers: 1 });
    expect(await revokedIds(project.id)).toEqual([before.id, after.id].sort());
    expect(await revokedIds(project.id)).not.toContain(reader.id);
  });

  it('restores only the emergency that was reviewed, latest first, and refuses a request that is out of date', async () => {
    const { project } = await fixture();
    const reader = await addReader(project.id);
    await readerAccess.emergencyRevoke(project.id, 'admin');
    const first = await latestEmergency(project.id);
    const [second, third] = [await addReader(project.id), await addReader(project.id)];
    await readerAccess.emergencyRevoke(project.id, 'admin');
    const all = [reader.id, second.id, third.id].sort();

    // Confirmed from a dialog opened before the second emergency.
    await expect(readerAccess.restoreEmergencyRevokedReaders(project.id, 'admin', first)).rejects.toMatchObject({ status: 409 });
    expect(await revokedIds(project.id)).toEqual(all);
    // Reviewed, but one of its readers was restored since.
    const latest = await latestEmergency(project.id);
    expect(latest.readers).toBe(2);
    await readerAccess.restoreReader(project.id, second.id, 'admin');
    await expect(readerAccess.restoreEmergencyRevokedReaders(project.id, 'admin', latest)).rejects.toMatchObject({ status: 409 });
    expect(await revokedIds(project.id)).toEqual([reader.id, third.id].sort());

    expect(await readerAccess.restoreEmergencyRevokedReaders(project.id, 'admin', { ...latest, readers: 1 })).toEqual({ readers: 1 });
    expect(await revokedIds(project.id)).toEqual([reader.id]);
    // The earlier emergency is next.
    expect(await readerAccess.restoreEmergencyRevokedReaders(project.id, 'admin', first)).toEqual({ readers: 1 });
    expect(await revokedIds(project.id)).toEqual([]);
    // Pressed twice: nothing is left to restore, and only what happened is in the log.
    await expect(readerAccess.restoreEmergencyRevokedReaders(project.id, 'admin', first)).rejects.toMatchObject({ status: 409 });
    const log = await db.prisma.readerAuditLog.findMany({
      where: { projectId: project.id, action: 'READERS_RESTORED' },
      orderBy: { createdAt: 'asc' },
    });
    expect(log.map((entry) => entry.metadata)).toEqual([
      { readers: 1, emergencyId: latest.emergencyId },
      { readers: 1, emergencyId: first.emergencyId },
    ]);
  });

  it('lists emergencies saved in the same millisecond in the order they were saved', async () => {
    const { project } = await fixture();
    const readerIds: string[] = [];
    // Enough of them that an order taken from random ids can't match by luck.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    try {
      for (let index = 0; index < 8; index++) {
        readerIds.push((await addReader(project.id)).id);
        await readerAccess.emergencyRevoke(project.id, 'admin');
      }
    } finally {
      vi.useRealTimers();
    }
    const saved = await Promise.all(
      readerIds.map(async (id) => (await db.prisma.reader.findUniqueOrThrow({ where: { id } })).status.slice('REVOKED:'.length)),
    );
    const listed = await readerAccess.listReaderAccess(project.id);
    expect(listed.audit.filter((entry) => entry.action === 'EMERGENCY_REVOKE').map((entry) => entry.id)).toEqual([...saved].reverse());
    expect(listed.restorableEmergency?.id).toBe(saved.at(-1));
  });

  /** A signed-in reader who also has an unused invitation link. */
  const readerWithLink = async () => {
    const { project } = await fixture();
    const reader = await addReader(project.id);
    const expiresAt = new Date(Date.now() + 60_000);
    const owned = { projectId: project.id, readerId: reader.id, expiresAt };
    const link = await db.prisma.readerInvitation.create({ data: { ...owned, tokenHash: sha256(randomUUID()), createdById: 'admin' } });
    await db.prisma.readerSession.create({ data: { ...owned, tokenHash: sha256(randomUUID()) } });
    return { projectId: project.id, readerId: reader.id, email: reader.email as string, link };
  };
  it('lists failed delivery only for the current invitation', async () => {
    const { projectId, readerId, link } = await readerWithLink();
    await db.prisma.readerInvitation.update({ where: { id: link.id }, data: { deliveryFailedAt: new Date() } });
    const listed = async () => (await readerAccess.listReaderAccess(projectId)).readers[0];
    expect(await listed()).toMatchObject({ invitationDeliveryFailed: true });
    const resent = await readerAccess.resendReaderInvitation(projectId, readerId, 'admin');
    const { createJob } = await import('@nibleaf/bullmq');
    expect(createJob).toHaveBeenLastCalledWith(
      'email',
      expect.objectContaining({ data: expect.objectContaining({ readerInvitationId: resent.invitation.id }) }),
    );
    expect(await listed()).toMatchObject({ invitationDeliveryFailed: false });
  });

  const usableLinks = (readerId: string) => db.prisma.readerInvitation.findMany({ where: { readerId, acceptedAt: null, revokedAt: null } });
  const liveSessions = (readerId: string) => db.prisma.readerSession.count({ where: { readerId, revokedAt: null } });
  /** Hold the reader's unused link, so whatever cancels it waits here. */
  const holdLink = (id: string) => hold((tx) => tx.$queryRaw`SELECT "id" FROM "reader_invitation" WHERE "id" = ${id} FOR UPDATE`);

  it.each([
    ['resend', 'resend', ''],
    ['invite', 'resend', ''],
    // Behaviour check only: usually passes without the single transaction too.
    ['invite', 'invite', ' (not a regression test)'],
  ] as const)('leaves exactly one working link when %s and %s run at the same moment%s', async (first, second, _note) => {
    const { projectId, readerId, email, link } = await readerWithLink();
    const send = {
      resend: () => readerAccess.resendReaderInvitation(projectId, readerId, 'admin'),
      invite: () => readerAccess.inviteReader(projectId, 'admin', { email }),
    };
    // Both are under way before either can cancel the link they start from.
    const held = await holdLink(link.id);
    let sends: Array<Promise<{ activationUrl: string }>> = [];
    try {
      sends = [send[first]()];
      await waitForBlocked(1, held.pid);
      sends.push(send[second]());
      await waitForBlocked(2, held.pid);
    } finally {
      await held.release();
    }
    const urls = (await Promise.all(sends)).map(({ activationUrl }) => sha256(new URL(activationUrl).searchParams.get('token') as string));
    const usable = await usableLinks(readerId);
    expect(usable).toHaveLength(1);
    // The one that finished last.
    expect(usable[0]?.tokenHash).toBe(urls[1]);
  });

  // Behaviour check only: the old code could pass this too, depending on which statement ran first.
  it('leaves no usable link when a reader is revoked while their invitation is sent again (not a regression test)', async () => {
    const { projectId, readerId, link } = await readerWithLink();
    const held = await holdLink(link.id);
    let work: Promise<unknown>[] = [];
    try {
      work = [readerAccess.resendReaderInvitation(projectId, readerId, 'admin')];
      await waitForBlocked(1, held.pid);
      work.push(readerAccess.revokeReader(projectId, readerId, 'admin'));
      await waitForBlocked(2, held.pid);
    } finally {
      await held.release();
    }
    await Promise.all(work);
    expect(await usableLinks(readerId)).toEqual([]);
  });

  it('leaves no usable link after Restore readers when the emergency ran while an invitation was sent again', async () => {
    const { projectId, readerId, link } = await readerWithLink();
    const held = await holdLink(link.id);
    let work: Promise<unknown>[] = [];
    try {
      work = [readerAccess.resendReaderInvitation(projectId, readerId, 'admin')];
      await waitForBlocked(1, held.pid);
      work.push(readerAccess.emergencyRevoke(projectId, 'admin'));
      await waitForBlocked(2, held.pid);
    } finally {
      await held.release();
    }
    await Promise.all(work);
    await readerAccess.restoreEmergencyRevokedReaders(projectId, 'admin', await latestEmergency(projectId));
    expect(await usableLinks(readerId)).toEqual([]);
  });

  it('refuses to send again to a reader revoked after the request was checked', async () => {
    const { projectId, readerId } = await readerWithLink();
    const site = await hold((tx) => tx.$queryRaw`SELECT "id" FROM "project" WHERE "id" = ${projectId} FOR NO KEY UPDATE`);
    const resend = readerAccess.resendReaderInvitation(projectId, readerId, 'admin').then(
      () => null,
      (error: unknown) => error,
    );
    try {
      await waitForBlocked(1, site.pid);
      await readerAccess.revokeReader(projectId, readerId, 'admin');
    } finally {
      await site.release();
    }
    expect(await resend).toMatchObject({ status: 400, details: { reason: 'reader_revoked' } });
    expect(await usableLinks(readerId)).toEqual([]);
  });

  it('ends the unused links and sessions of the readers it restores together, and of nobody else', async () => {
    const { projectId, readerId } = await readerWithLink();
    await readerAccess.emergencyRevoke(projectId, 'admin');
    const other = await addReader(projectId);
    // Left over from work that finished after the revocation.
    for (const id of [readerId, other.id]) {
      const owned = { projectId, readerId: id, expiresAt: new Date(Date.now() + 60_000) };
      await db.prisma.readerInvitation.create({ data: { ...owned, tokenHash: sha256(randomUUID()), createdById: 'admin' } });
      await db.prisma.readerSession.create({ data: { ...owned, tokenHash: sha256(randomUUID()) } });
    }
    await readerAccess.restoreEmergencyRevokedReaders(projectId, 'admin', await latestEmergency(projectId));
    expect([await usableLinks(readerId), await liveSessions(readerId)]).toEqual([[], 0]);
    expect([(await usableLinks(other.id)).length, await liveSessions(other.id)]).toEqual([1, 1]);
  });

  it.each(['resend', 'invite'])('changes nothing when the new link cannot be created (%s)', async (action) => {
    const { projectId, readerId, email, link } = await readerWithLink();
    const before = await db.prisma.reader.findUniqueOrThrow({ where: { id: readerId }, include: { audiences: true } });
    // PostgreSQL text can't hold a NUL, and only the link stores who created it, so the insert fails.
    const actor = 'admin\u0000';
    const attempt =
      action === 'resend'
        ? readerAccess.resendReaderInvitation(projectId, readerId, actor)
        : readerAccess.inviteReader(projectId, actor, { email, name: 'New name' });
    await expect(attempt).rejects.toThrow();
    expect((await usableLinks(readerId)).map(({ id }) => id)).toEqual([link.id]);
    expect(await liveSessions(readerId)).toBe(1);
    expect(await db.prisma.reader.findUniqueOrThrow({ where: { id: readerId }, include: { audiences: true } })).toEqual(before);
  });

  it('says when the email could not be queued, keeps the link, and can send again', async () => {
    const { projectId, readerId, email } = await readerWithLink();
    const { createJob } = await import('@nibleaf/bullmq');
    vi.mocked(createJob).mockRejectedValueOnce(new Error('queue unavailable'));
    expect(await readerAccess.resendReaderInvitation(projectId, readerId, 'admin')).toMatchObject({ delivery: 'failed' });
    expect(await usableLinks(readerId)).toHaveLength(1);
    expect(await readerAccess.resendReaderInvitation(projectId, readerId, 'admin')).toMatchObject({ delivery: 'queued' });

    vi.mocked(createJob).mockRejectedValueOnce(new Error('queue unavailable'));
    const invited = await readerAccess.inviteReaders(projectId, 'admin', { emails: [email, 'second@example.invalid'] });
    expect(invited).toMatchObject({ invited: 2, notQueued: [email] });
    expect(await usableLinks(readerId)).toHaveLength(1);
  });

  it('says who was invited and who was not when inviting several people stops part way', async () => {
    const { project } = await fixture();
    const { renderReaderInvitationEmail } = await import('@nibleaf/email');
    const { createJob } = await import('@nibleaf/bullmq');
    const message = { html: '', subject: '', text: '' };
    vi.mocked(renderReaderInvitationEmail).mockResolvedValueOnce(message).mockRejectedValueOnce(new Error('render failed'));
    vi.mocked(createJob).mockRejectedValueOnce(new Error('queue unavailable'));
    const emails = ['one@example.invalid', 'two@example.invalid', 'three@example.invalid'];
    expect(await readerAccess.inviteReaders(project.id, 'admin', { emails })).toMatchObject({
      invited: 1,
      notQueued: ['one@example.invalid'],
      notInvited: ['two@example.invalid', 'three@example.invalid'],
    });
    expect((await db.prisma.reader.findMany({ where: { projectId: project.id } })).map(({ email }) => email)).toEqual(['one@example.invalid']);

    // Nobody invited is a plain failure.
    vi.mocked(renderReaderInvitationEmail).mockRejectedValueOnce(new Error('render failed'));
    await expect(readerAccess.inviteReaders(project.id, 'admin', { emails })).rejects.toThrow('render failed');
  });

  it('leaves the JWT handoff off when a save turned it on between the disable and the sweep', async () => {
    const { project, provider, exchange } = await jwtFixture();
    let saved: () => void = () => undefined;
    const save = new Promise<void>((resolve) => {
      saved = resolve;
    });
    let holding: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      holding = resolve;
    });
    // A save that holds the project while the emergency has already disabled the provider and waits.
    const saving = db.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "project" WHERE "id" = ${project.id} FOR NO KEY UPDATE`;
        holding();
        await save;
        await tx.jwtAccessProvider.update({ where: { id: provider.id }, data: { enabled: true } });
      },
      { timeout: 15_000 },
    );
    await held;
    const revocation = readerAccess.emergencyRevoke(project.id, 'admin');
    try {
      await waitForBlocked(1);
      expect(await db.prisma.jwtAccessProvider.findUniqueOrThrow({ where: { id: provider.id } })).toMatchObject({ enabled: false });
    } finally {
      saved();
      await saving;
    }
    expect(await revocation).toMatchObject({ jwtDisabled: true });
    expect(await db.prisma.jwtAccessProvider.findUniqueOrThrow({ where: { id: provider.id } })).toMatchObject({ enabled: false });
    // A portal identity the site has never seen can't sign in.
    expect((await exchange()).status).toBe(404);
  });

  it.each(['JWT handoff', 'allowed domains', 'access requests'])('saves %s only while no emergency revocation holds the site', async (setting) => {
    const { project, provider } = await jwtFixture();
    const { setReaderAccessRequests } = await import('./reader-access-requests');
    const saves: Record<string, () => Promise<unknown>> = {
      'JWT handoff': () =>
        readerAccess.configureJwtAccess(project.id, 'admin', {
          enabled: true,
          issuer: provider.issuer,
          audience: provider.audience,
          jwksUrl: null,
          publicJwks: provider.publicJwks as { keys: { kty: string }[] },
          subjectClaim: 'sub',
          emailClaim: 'email',
          nameClaim: 'name',
          groupsClaim: 'groups',
          claimMapping: provider.claimMapping as Record<string, string>,
          sessionTtlMinutes: 60,
          maxTokenAgeSeconds: 300,
          clockToleranceSecs: 30,
        }),
      'allowed domains': () => readerAccess.setReaderEmailDomains(project.id, 'admin', { domains: ['partner.example'] }),
      'access requests': () => setReaderAccessRequests(project.id, 'admin', { enabled: true }),
    };
    const sweep = await hold((tx) => tx.$queryRaw`SELECT "id" FROM "project" WHERE "id" = ${project.id} FOR NO KEY UPDATE`);
    const save = saves[setting]?.();
    try {
      await waitForBlocked(1);
    } finally {
      await sweep.release();
      await save;
    }
  });

  it('reports a real deadlock in the shape the revocation retry matches', async () => {
    const { project } = await fixture();
    const reader = await db.prisma.reader.create({ data: { projectId: project.id, email: `reader-${randomUUID()}@example.invalid` } });
    const [first, second] = await Promise.all(
      [0, 1].map(() =>
        db.prisma.readerSession.create({
          data: { projectId: project.id, readerId: reader.id, tokenHash: sha256(randomUUID()), expiresAt: new Date(Date.now() + 60_000) },
        }),
      ),
    );
    if (!(first && second)) throw new Error('Missing session fixture');
    let firstLocked: () => void = () => undefined;
    let secondLocked: () => void = () => undefined;
    const firstHeld = new Promise<void>((resolve) => {
      firstLocked = resolve;
    });
    const secondHeld = new Promise<void>((resolve) => {
      secondLocked = resolve;
    });
    // Opposite lock orders: a raw row lock in one transaction, an update in the other.
    const left = db.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT count(*)::int FROM (SELECT 1 FROM "reader_session" WHERE "id" = ${first.id} FOR UPDATE) AS "locked_rows"`;
        firstLocked();
        await secondHeld;
        await tx.readerSession.updateMany({ where: { id: second.id }, data: { lastUsedAt: new Date() } });
      },
      { timeout: 15_000 },
    );
    const right = db.prisma.$transaction(
      async (tx) => {
        await firstHeld;
        await tx.readerSession.updateMany({ where: { id: second.id }, data: { lastUsedAt: new Date() } });
        secondLocked();
        await waitForBlocked(1);
        await tx.$queryRaw`SELECT count(*)::int FROM (SELECT 1 FROM "reader_session" WHERE "id" = ${first.id} FOR UPDATE) AS "locked_rows"`;
      },
      { timeout: 15_000 },
    );
    const outcomes = await Promise.allSettled([left, right]);
    const victims = outcomes.flatMap((outcome) => (outcome.status === 'rejected' ? [outcome.reason as unknown] : []));

    expect(victims).toHaveLength(1);
    expect(victims[0]).toMatchObject({ code: 'P2034' });
    expect(readerAccess.isRetryableConflict(victims[0])).toBe(true);
  });

  it('fails a JWT exchange whose provider is disabled while the exchange is in flight', async () => {
    const { project, provider, exchange } = await jwtFixture();
    // The first statement of an emergency revocation, held uncommitted.
    const revocation = await hold((tx) => tx.$executeRaw`UPDATE "jwt_access_provider" SET "enabled" = false WHERE "id" = ${provider.id}`);
    const pending = exchange();
    try {
      await waitForBlocked(1);
    } finally {
      await revocation.release();
    }
    const response = await pending;

    expect(response.status).toBe(404);
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(await db.prisma.readerSession.count({ where: { projectId: project.id } })).toBe(0);
  });

  it('fails a JWT exchange with 409 when the provider configuration changes while it is in flight', async () => {
    const { project, provider, exchange } = await jwtFixture();
    // A key rotation that keeps the provider enabled, held uncommitted.
    const rotation = await hold(
      (tx) =>
        tx.$executeRaw`UPDATE "jwt_access_provider" SET "publicJwks" = ${JSON.stringify({ keys: [] })}::jsonb, "updatedAt" = now() WHERE "id" = ${provider.id}`,
    );
    const pending = exchange();
    try {
      await waitForBlocked(1);
    } finally {
      await rotation.release();
    }
    const response = await pending;

    expect(response.status).toBe(409);
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(await db.prisma.readerSession.count({ where: { projectId: project.id } })).toBe(0);
  });

  /** Count interactive transactions, so a retried revocation cannot hide a deadlock. */
  const countTransactions = () => {
    const spy = vi.spyOn(db.prisma, '$transaction');
    return { count: () => spy.mock.calls.length, restore: () => spy.mockRestore() };
  };

  const invitedReader = async () => {
    const { project } = await fixture();
    const token = randomUUID();
    const reader = await db.prisma.reader.create({ data: { projectId: project.id, email: `reader-${randomUUID()}@example.invalid` } });
    await db.prisma.readerInvitation.create({
      data: { projectId: project.id, readerId: reader.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 60_000), createdById: 'admin' },
    });
    const app = new Hono<HonoEnv>();
    app.onError((error, ctx) => (error instanceof AppError ? ctx.json(error.toJSON(), error.status) : ctx.json({ error: error.message }, 500)));
    app.get('/activate', async (ctx) => ctx.json({ projectId: await readerAccess.activateReaderInvitation(ctx, token) }));
    return { project, reader, activate: () => app.request('/activate') };
  };

  it.each([
    { first: 'activation', activationStatus: 200 },
    { first: 'revocation', activationStatus: 404 },
  ])('serializes activation and reader revocation on the reader row ($first queued first)', async ({ first, activationStatus }) => {
    const { project, reader, activate } = await invitedReader();
    const transactions = countTransactions();
    const readerLock = await hold((tx) => tx.$queryRaw`SELECT "id" FROM "reader" WHERE "id" = ${reader.id} FOR UPDATE`);
    let activation: Response | Promise<Response> | undefined;
    let revocation: Promise<unknown> | undefined;
    try {
      if (first === 'activation') {
        activation = activate();
        await waitForBlocked(1);
        revocation = readerAccess.revokeReader(project.id, reader.id, 'admin');
      } else {
        revocation = readerAccess.revokeReader(project.id, reader.id, 'admin');
        await waitForBlocked(1);
        activation = activate();
      }
      await waitForBlocked(2);
    } finally {
      await readerLock.release();
    }
    const [activated, revoked] = await Promise.allSettled([activation, revocation]);

    expect(activated.status === 'fulfilled' && activated.value?.status).toBe(activationStatus);
    expect(revoked.status).toBe('fulfilled');
    // The lock holder, the activation and one revocation: no retry ran.
    expect(transactions.count()).toBe(3);
    transactions.restore();
    expect(await db.prisma.reader.findUniqueOrThrow({ where: { id: reader.id } })).toMatchObject({ status: 'REVOKED' });
    expect(await db.prisma.readerSession.count({ where: { projectId: project.id, revokedAt: null } })).toBe(0);
  });

  it('locks several sessions in id order in both revocation paths', async () => {
    const { project } = await fixture();
    const reader = await db.prisma.reader.create({ data: { projectId: project.id, email: `reader-${randomUUID()}@example.invalid` } });
    // Insert the higher id first, so physical (scan) order is the reverse of id order.
    const higher = `zz-${randomUUID()}`;
    const lower = `aa-${randomUUID()}`;
    for (const id of [higher, lower]) {
      await db.prisma.readerSession.create({
        data: { id, projectId: project.id, readerId: reader.id, tokenHash: sha256(randomUUID()), expiresAt: new Date(Date.now() + 60_000) },
      });
    }
    /** True when no other transaction holds a lock on the row. */
    const unlocked = (id: string) =>
      db.prisma
        .$transaction((tx) => tx.$queryRaw`SELECT "id" FROM "reader_session" WHERE "id" = ${id} FOR UPDATE NOWAIT`)
        .then(() => true)
        .catch(() => false);

    const transactions = countTransactions();
    const lowerLock = await hold((tx) => tx.$queryRaw`SELECT "id" FROM "reader_session" WHERE "id" = ${lower} FOR UPDATE`);
    let outcomes: PromiseSettledResult<unknown>[];
    try {
      const revoke = readerAccess.revokeReader(project.id, reader.id, 'admin');
      await waitForBlocked(1);
      // Waiting on the lower id, the revocation must not hold the higher one yet.
      expect(await unlocked(higher)).toBe(true);
      const emergency = readerAccess.emergencyRevoke(project.id, 'admin');
      await waitForBlocked(2);
      expect(await unlocked(higher)).toBe(true);
      outcomes = await Promise.allSettled([revoke, emergency, lowerLock.release().then(() => undefined)]);
    } catch (error) {
      await lowerLock.release();
      throw error;
    }

    expect(outcomes.map((outcome) => outcome.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
    // The lock holder, two probes, and one transaction per revocation: no retry ran.
    expect(transactions.count()).toBe(5);
    transactions.restore();
    expect(await db.prisma.readerSession.count({ where: { projectId: project.id, revokedAt: null } })).toBe(0);
  });

  it('runs a reader revocation and an emergency revocation concurrently without deadlocking', async () => {
    const { project } = await fixture();
    const reader = await db.prisma.reader.create({ data: { projectId: project.id, email: `reader-${randomUUID()}@example.invalid` } });
    await db.prisma.readerInvitation.create({
      data: {
        projectId: project.id,
        readerId: reader.id,
        tokenHash: sha256(randomUUID()),
        expiresAt: new Date(Date.now() + 60_000),
        createdById: 'admin',
      },
    });
    const session = await db.prisma.readerSession.create({
      data: { projectId: project.id, readerId: reader.id, tokenHash: sha256(randomUUID()), expiresAt: new Date(Date.now() + 60_000) },
    });

    // Hold the session row so both revocations queue on it in a known order.
    const transactions = countTransactions();
    const sessionLock = await hold((tx) => tx.$queryRaw`SELECT "id" FROM "reader_session" WHERE "id" = ${session.id} FOR UPDATE`);
    let outcomes: PromiseSettledResult<unknown>[];
    try {
      const revoke = readerAccess.revokeReader(project.id, reader.id, 'admin');
      await waitForBlocked(1);
      const emergency = readerAccess.emergencyRevoke(project.id, 'admin');
      await waitForBlocked(2);
      outcomes = await Promise.allSettled([revoke, emergency, sessionLock.release().then(() => undefined)]);
    } catch (error) {
      await sessionLock.release();
      throw error;
    }

    expect(outcomes.map((outcome) => outcome.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
    // The lock holder and one transaction per revocation: no retry ran.
    expect(transactions.count()).toBe(3);
    transactions.restore();
    expect(await db.prisma.readerSession.count({ where: { projectId: project.id, revokedAt: null } })).toBe(0);
    expect(await db.prisma.readerInvitation.count({ where: { projectId: project.id, revokedAt: null } })).toBe(0);
  });
});
