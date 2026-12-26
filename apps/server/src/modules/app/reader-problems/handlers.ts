import { readerProblemDismissBody } from '@nibleaf/validators';
import { Hono } from 'hono';
import { dismissReaderProblem, listReaderProblems, restoreReaderProblem } from '@/actions/reader-problems';
import { getContextOrganizationIdOrThrow, type HonoEnv } from '@/lib/hono/context';
import { validator } from '@/lib/hono/validate';
import routes from './routes';

const app = new Hono<HonoEnv>()
  .use('*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store');
    await next();
  })
  .get('/', ...routes.list, async (c) =>
    c.json({ data: await listReaderProblems(getContextOrganizationIdOrThrow(), c.req.param('projectId') ?? '') }),
  )
  .post('/dismissals', ...routes.dismiss, validator('json', readerProblemDismissBody), async (c) =>
    c.json({ data: await dismissReaderProblem(getContextOrganizationIdOrThrow(), c.req.param('projectId') ?? '', c.req.valid('json').signals) }),
  )
  .post('/dismissals/undo', ...routes.restore, validator('json', readerProblemDismissBody), async (c) =>
    c.json({ data: await restoreReaderProblem(getContextOrganizationIdOrThrow(), c.req.param('projectId') ?? '', c.req.valid('json').signals) }),
  );

export default app;
