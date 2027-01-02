import { MemberRole } from '@nibleaf/shared/constants';
import { roleAtLeast } from '@nibleaf/shared/rbac';
import { gitAuthorizationBody, gitConflictBatchBody, gitConflictResolutionBody, gitConnectionBody, gitOperationBody } from '@nibleaf/validators';
import { Hono } from 'hono';
import {
  authorizeGitHub,
  connectGitHub,
  disconnectGitHub,
  getGitWorkspaceStatus,
  queueGitOperation,
  resolveGitConflict,
  resolveGitConflicts,
  retryGitOperation,
  rotateConnectionWebhookSecret,
} from '@/actions/git/workflow';
import { getContextMembership, getContextUserOrThrow, type HonoEnv } from '@/lib/hono/context';
import { validator } from '@/lib/hono/validate';
import routes from './routes';

const app = new Hono<HonoEnv>()
  .get('/', ...routes.status, async (ctx) => {
    const projectId = ctx.req.param('projectId') ?? '';
    const status = await getGitWorkspaceStatus(projectId);
    if (status && !roleAtLeast(getContextMembership()?.role ?? '', MemberRole.ADMIN)) {
      // Audit records can reveal repository administration details; regular
      // authors still receive file, operation, conflict, PR, and preview state.
      status.auditEvents = [];
    }
    return ctx.json({ data: status }, 200);
  })
  .post('/authorize', ...routes.authorize, validator('json', gitAuthorizationBody), async (ctx) => {
    const identity = await authorizeGitHub(ctx.req.valid('json').token);
    return ctx.json({ data: identity }, 200);
  })
  .put('/connection', ...routes.connect, validator('json', gitConnectionBody), async (ctx) => {
    const user = getContextUserOrThrow();
    const result = await connectGitHub(ctx.req.param('projectId') ?? '', user.id, ctx.req.valid('json'));
    return ctx.json({ data: result }, 200);
  })
  .delete('/connection', ...routes.disconnect, async (ctx) => {
    await disconnectGitHub(ctx.req.param('projectId') ?? '', getContextUserOrThrow().id);
    return ctx.json({ data: { disconnected: true } }, 200);
  })
  .post('/operations', ...routes.operation, validator('json', gitOperationBody), async (ctx) => {
    const operation = await queueGitOperation(ctx.req.param('projectId') ?? '', getContextUserOrThrow().id, ctx.req.valid('json'));
    return ctx.json({ data: operation }, 202);
  })
  .post('/operations/:operationId/retry', ...routes.operation, async (ctx) => {
    const operationId = ctx.req.param('operationId');
    await retryGitOperation(ctx.req.param('projectId') ?? '', getContextUserOrThrow().id, operationId);
    return ctx.json({ data: { operationId } }, 202);
  })
  .post('/conflicts/resolve', ...routes.resolveBatch, validator('json', gitConflictBatchBody), async (ctx) => {
    const result = await resolveGitConflicts(ctx.req.param('projectId') ?? '', getContextUserOrThrow().id, ctx.req.valid('json'));
    return ctx.json({ data: result }, 200);
  })
  .post('/conflicts/:conflictId/resolve', ...routes.resolve, validator('json', gitConflictResolutionBody), async (ctx) => {
    const body = ctx.req.valid('json');
    const conflict = await resolveGitConflict(
      ctx.req.param('projectId') ?? '',
      ctx.req.param('conflictId'),
      getContextUserOrThrow().id,
      body.resolution,
      body.content,
    );
    return ctx.json({ data: conflict }, 200);
  })
  .post('/webhook-secret', ...routes.webhookSecret, async (ctx) => {
    const secret = await rotateConnectionWebhookSecret(ctx.req.param('projectId') ?? '', getContextUserOrThrow().id);
    return ctx.json({ data: { webhookSecret: secret } }, 200);
  });

export default app;
