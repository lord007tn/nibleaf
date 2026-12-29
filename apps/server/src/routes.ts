import { createHash } from 'node:crypto';
import { auth, handleRateLimitedOtp, mcpOAuth, otpRateLimit } from '@nibleaf/auth/server';
import { prisma } from '@nibleaf/database';
import { Hono, type MiddlewareHandler } from 'hono';
import { z } from 'zod';
import { env } from './env';
import { restoreNavigationFetchMetadata } from './lib/fetch-metadata';
import type { HonoEnv } from './lib/hono/context';
import { rateLimit, resolveClientKey } from './middlewares/rate-limit';
import modules from './modules';
import mcp from './modules/mcp';
import { oauthDiscovery } from './modules/mcp/oauth-discovery';
import baseApp from './server';

const adminOrigin = new URL(env.ADMIN_URL);

/** Customer OTP sign-in may create an account, but the isolated admin origin
 * is account-only. Check the browser Origin first and proxy
 * forwarding headers as a backstop; the internal API is not publicly exposed. */
const isAdminOriginRequest = (request: Request): boolean => {
  const candidates = [request.headers.get('origin'), request.headers.get('referer'), request.headers.get('x-forwarded-host')]
    .filter((value): value is string => Boolean(value))
    .map((value) => {
      try {
        return value.includes('://') ? new URL(value).host : value.split(',')[0]?.trim();
      } catch {
        return null;
      }
    });
  return candidates.includes(adminOrigin.host);
};

const readOtpBody: MiddlewareHandler<HonoEnv> = async (ctx, next) => {
  try {
    const body = (await ctx.req.raw.clone().json()) as { email?: unknown; type?: unknown };
    ctx.set('otp', { email: typeof body.email === 'string' ? body.email.trim().toLowerCase() : null, type: body.type });
  } catch {
    // Malformed JSON shares the missing-recipient allowance.
  }
  await next();
};

const isPlatformAdminEmail = async (email: string | null): Promise<boolean> => {
  if (!email) {
    return false;
  }
  const user = await prisma.user.findUnique({ where: { email }, select: { role: true } });
  return user?.role === 'admin';
};

/** OAuth endpoints MCP clients call from servers (ChatGPT, claude.ai) share a
 *  few egress addresses across many people, so they get their own, larger
 *  per-IP bucket; Better Auth still applies its per-endpoint limits. */
const oauthMachinePath = /\/auth\/(?:oauth2\/(?:token|register|revoke|introspect|userinfo)|jwks)$/;
const browserAuthLimit = rateLimit({ windowMs: 60_000, max: 30 });
const oauthMachineLimit = rateLimit({ windowMs: 60_000, max: 300 });

const recipient = z.email().max(320);
const otpLimit = (operation: 'send' | 'check'): MiddlewareHandler<HonoEnv> => {
  const checking = operation === 'check';
  const windowMs = otpRateLimit.window * 1000;
  const missing = rateLimit({ windowMs, max: otpRateLimit.max });
  const limits = rateLimit(
    { windowMs: 3_600_000, max: checking ? 120 : 60 },
    { windowMs, max: checking ? 40 : 20 },
    {
      windowMs,
      max: otpRateLimit.max,
      resetAfterLast: checking,
      key: (ctx) => {
        const digest = createHash('sha256')
          .update(ctx.var.otp?.email ?? '')
          .digest('hex');
        return checking ? `${resolveClientKey(ctx)}/${digest}` : digest;
      },
    },
  );
  return (ctx, next) => {
    if (env.NODE_ENV !== 'production') return browserAuthLimit(ctx, next);
    if (recipient.safeParse(ctx.var.otp?.email).success) return limits(ctx, next);
    return missing(ctx, async () => {
      ctx.res = ctx.json({ code: 'INVALID_EMAIL', message: 'Invalid email' }, 400);
    });
  };
};

const apiApp = new Hono<HonoEnv>()
  .post('/auth/email-otp/send-verification-otp', readOtpBody, otpLimit('send'), async (ctx) => {
    if (isAdminOriginRequest(ctx.req.raw) && !(await isPlatformAdminEmail(ctx.var.otp?.email ?? null))) {
      // Match a successful request so the admin console cannot enumerate users.
      return ctx.json({ success: true });
    }
    return ctx.var.otp?.type === 'sign-in' ? handleRateLimitedOtp(ctx.req.raw) : auth.handler(ctx.req.raw);
  })
  .post('/auth/sign-in/email-otp', readOtpBody, otpLimit('check'), async (ctx) => {
    if (isAdminOriginRequest(ctx.req.raw) && !(await isPlatformAdminEmail(ctx.var.otp?.email ?? null))) {
      return ctx.json({ code: 'INVALID_OTP', message: 'Invalid OTP' }, 400);
    }
    return handleRateLimitedOtp(ctx.req.raw);
  })
  .use('/auth/*', (ctx, next) => (mcpOAuth && oauthMachinePath.test(ctx.req.path) ? oauthMachineLimit : browserAuthLimit)(ctx, next))
  // Historical reset emails pointed at Better Auth's API token route. Password
  // auth is disabled now, so take those recipients to the passwordless flow.
  .get('/auth/reset-password/:token', (ctx) => ctx.redirect(new URL('/sign-in', env.APP_URL).toString(), 302))
  .on(['POST', 'GET'], '/auth/*', (ctx) => auth.handler(restoreNavigationFetchMetadata(ctx.req.raw)))
  .route('/mcp', mcp)
  .route('/', modules);

const app = baseApp.route('/.well-known', oauthDiscovery).route('/api', apiApp);

export default app;
