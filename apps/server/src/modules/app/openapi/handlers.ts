import { apiMentionsBody, restoreApiMentionsBody, upsertOpenApiBody } from '@nibleaf/validators';
import { Hono } from 'hono';
import { deleteOpenApiDocument, getOpenApiDocument, syncOpenApiDocument, upsertOpenApiDocument } from '@/actions/openapi';
import { dismissMentions, restoreMentions } from '@/actions/openapi-mentions';
import { getContextOrganizationIdOrThrow, type HonoEnv } from '@/lib/hono/context';
import { validator } from '@/lib/hono/validate';
import openApiRoutes from './routes';

const app = new Hono<HonoEnv>()
  .get('/', ...openApiRoutes.get, async (ctx) => {
    const data = await getOpenApiDocument(getContextOrganizationIdOrThrow(), ctx.req.param('projectId') ?? '');
    return ctx.json({ data }, 200);
  })
  .put('/', ...openApiRoutes.write, validator('json', upsertOpenApiBody), async (ctx) => {
    const data = await upsertOpenApiDocument(getContextOrganizationIdOrThrow(), ctx.req.param('projectId') ?? '', ctx.req.valid('json'));
    return ctx.json({ data }, 200);
  })
  .post('/sync', ...openApiRoutes.sync, async (ctx) => {
    const data = await syncOpenApiDocument(getContextOrganizationIdOrThrow(), ctx.req.param('projectId') ?? '');
    return ctx.json({ data }, 200);
  })
  .post('/mentions/dismiss', ...openApiRoutes.mentions, validator('json', apiMentionsBody), async (ctx) => {
    const data = await dismissMentions(getContextOrganizationIdOrThrow(), ctx.req.param('projectId') ?? '', ctx.req.valid('json').items);
    return ctx.json({ data }, 200);
  })
  .post('/mentions/restore', ...openApiRoutes.mentions, validator('json', restoreApiMentionsBody), async (ctx) => {
    const data = await restoreMentions(getContextOrganizationIdOrThrow(), ctx.req.param('projectId') ?? '', ctx.req.valid('json').items);
    return ctx.json({ data }, 200);
  })
  .delete('/', ...openApiRoutes.remove, async (ctx) => {
    const data = await deleteOpenApiDocument(getContextOrganizationIdOrThrow(), ctx.req.param('projectId') ?? '');
    return ctx.json({ data }, 200);
  });

export default app;
