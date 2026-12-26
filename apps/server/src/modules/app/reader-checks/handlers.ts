import { createReaderCheckBody, readerCheckResultsQuery, updateReaderCheckBody } from '@nibleaf/validators';
import { Hono } from 'hono';
import { z } from 'zod';
import { assertProjectInOrg } from '@/actions/projects';
import { createReaderCheck, deleteReaderCheck, getReaderCheckResults, listReaderChecks, updateReaderCheck } from '@/actions/reader-checks';
import { getContextOrganizationIdOrThrow, type HonoEnv } from '@/lib/hono/context';
import { validator } from '@/lib/hono/validate';
import routes from './routes';

/** The site in the URL, once it is known to belong to the caller's organization. */
const siteId = async (value: string | undefined): Promise<string> => {
  const projectId = z.string().parse(value);
  await assertProjectInOrg(getContextOrganizationIdOrThrow(), projectId);
  return projectId;
};

const app = new Hono<HonoEnv>()
  .get('/', ...routes.list, async (ctx) => ctx.json({ data: await listReaderChecks(await siteId(ctx.req.param('projectId'))) }, 200))
  .get('/results', ...routes.results, validator('query', readerCheckResultsQuery), async (ctx) => {
    ctx.header('Cache-Control', 'private, no-store');
    return ctx.json({ data: await getReaderCheckResults(await siteId(ctx.req.param('projectId')), ctx.req.valid('query').draft) }, 200);
  })
  .post('/', ...routes.create, validator('json', createReaderCheckBody), async (ctx) =>
    ctx.json({ data: await createReaderCheck(await siteId(ctx.req.param('projectId')), ctx.req.valid('json')) }, 201),
  )
  .patch('/:id', ...routes.update, validator('json', updateReaderCheckBody), async (ctx) =>
    ctx.json(
      { data: await updateReaderCheck(await siteId(ctx.req.param('projectId')), z.string().parse(ctx.req.param('id')), ctx.req.valid('json')) },
      200,
    ),
  )
  .delete('/:id', ...routes.remove, async (ctx) => {
    const id = z.string().parse(ctx.req.param('id'));
    await deleteReaderCheck(await siteId(ctx.req.param('projectId')), id);
    return ctx.json({ data: { id } }, 200);
  });

export default app;
