import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@nibleaf/database', () => ({
  prisma: {
    user: { findUnique: async () => ({ suspendedAt: new Date(), email: 'person@example.test' }) },
    session: { count: async () => 0 },
    member: { findMany: async () => [] },
  },
  Prisma: {},
  assignDefaultUsagePlan: vi.fn(),
}));
vi.mock('@nibleaf/bullmq', () => ({ createJob: vi.fn(), sendRequiredEmail: vi.fn(), QueueNames: {} }));
vi.mock('@nibleaf/email', () => ({
  createEmailTranslator: vi.fn(),
  renderMemberJoinedEmail: vi.fn(),
  renderNewSignInEmail: vi.fn(),
  renderVerificationCodeEmail: vi.fn(),
  resolveEmailLanguage: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.clearAllMocks();
});

it.each([undefined, 'support@example.test'])('uses the operator contact %s in both session hooks', async (address) => {
  vi.stubEnv('SUPPORT_EMAIL', address);
  const { auth } = await import('./server');
  const { renderNewSignInEmail } = await import('@nibleaf/email');
  const hooks = auth.options.databaseHooks.session.create;
  const session = { id: 'new', userId: 'person' } as Parameters<typeof hooks.before>[0];
  const reason = 'This account has been suspended.';
  await expect(hooks.before(session)).rejects.toMatchObject({
    body: { message: address ? `${reason} Contact ${address} if you believe this is a mistake.` : reason },
  });
  await hooks.after(session, null);
  expect(renderNewSignInEmail).toHaveBeenCalledWith(expect.objectContaining({ supportEmail: address }));
});
