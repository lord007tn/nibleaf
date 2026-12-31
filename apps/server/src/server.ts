import { Hono } from 'hono';
import { contextStorage } from 'hono/context-storage';
import { requestId } from 'hono/request-id';
import { env } from './env';
import { routeNotFound } from './errors';
import { errorMiddleware } from './errors/handler';
import { protectPrivateDeliveryFailureResponse } from './lib/delivery-cache';
import type { HonoEnv } from './lib/hono/context';
import middlewares from './middlewares/app';
import { observabilityMiddleware } from './middlewares/observability';
import { prepareForwardingHeaders } from './middlewares/rate-limit';

const baseApp = new Hono<HonoEnv>({ strict: false });

baseApp.use('*', async (ctx, next) => {
  prepareForwardingHeaders(ctx);
  await next();
});
baseApp.use('*', requestId());
baseApp.use(contextStorage());
baseApp.use('*', observabilityMiddleware());

baseApp.route('/', middlewares);

baseApp.notFound((ctx) => {
  throw routeNotFound(ctx.req.path);
});

baseApp.onError((err, ctx) =>
  protectPrivateDeliveryFailureResponse(ctx.req.path, errorMiddleware({ isDevelopment: env.NODE_ENV !== 'production' })(err, ctx)),
);

export default baseApp;
