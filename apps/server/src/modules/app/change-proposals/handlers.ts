import {
  approveChangeProposalBody,
  commentChangeProposalBody,
  createChangeProposalBody,
  returnChangeProposalBody,
  updateChangeProposalBody,
} from '@nibleaf/validators';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  approveChangeProposal,
  commentOnChangeProposal,
  createChangeProposal,
  getChangeProposal,
  getProposalBase,
  listChangeProposals,
  type ProposalActor,
  returnChangeProposal,
  updateChangeProposal,
  withdrawChangeProposal,
} from '@/actions/change-proposals';
import { assertProjectInOrg } from '@/actions/projects';
import {
  getContextLocale,
  getContextMembershipOrThrow,
  getContextOrganizationIdOrThrow,
  getContextUserOrThrow,
  type HonoEnv,
} from '@/lib/hono/context';
import { validator } from '@/lib/hono/validate';
import routes from './routes';

/** The site in the URL, once it is known to belong to the caller's organization, and the caller on it. */
const scope = async (value: string | undefined): Promise<{ projectId: string; actor: ProposalActor }> => {
  const projectId = z.string().parse(value);
  await assertProjectInOrg(getContextOrganizationIdOrThrow(), projectId);
  const { id, name } = getContextUserOrThrow();
  return { projectId, actor: { id, name, role: getContextMembershipOrThrow().role } };
};

const listQuery = z.object({ status: z.enum(['open', 'closed']).default('open'), cursor: z.string().min(1).max(200).optional() });
const baseQuery = z.object({ pageId: z.string().min(1).max(200) });

const app = new Hono<HonoEnv>()
  .get('/', ...routes.list, validator('query', listQuery), async (ctx) => {
    const { projectId } = await scope(ctx.req.param('projectId'));
    return ctx.json({ data: await listChangeProposals(projectId, ctx.req.valid('query')) }, 200);
  })
  .get('/base', ...routes.base, validator('query', baseQuery), async (ctx) => {
    const { projectId } = await scope(ctx.req.param('projectId'));
    return ctx.json({ data: await getProposalBase(projectId, ctx.req.valid('query').pageId) }, 200);
  })
  .get('/:id', ...routes.get, async (ctx) => {
    const { projectId, actor } = await scope(ctx.req.param('projectId'));
    return ctx.json({ data: await getChangeProposal(projectId, ctx.req.param('id'), actor) }, 200);
  })
  .post('/', ...routes.create, validator('json', createChangeProposalBody), async (ctx) => {
    const { projectId, actor } = await scope(ctx.req.param('projectId'));
    return ctx.json({ data: await createChangeProposal(projectId, actor, ctx.req.valid('json')) }, 201);
  })
  .patch('/:id', ...routes.update, validator('json', updateChangeProposalBody), async (ctx) => {
    const { projectId, actor } = await scope(ctx.req.param('projectId'));
    return ctx.json({ data: await updateChangeProposal(projectId, ctx.req.param('id'), actor, ctx.req.valid('json')) }, 200);
  })
  .post('/:id/comments', ...routes.comment, validator('json', commentChangeProposalBody), async (ctx) => {
    const { projectId, actor } = await scope(ctx.req.param('projectId'));
    return ctx.json({ data: await commentOnChangeProposal(projectId, ctx.req.param('id'), actor, ctx.req.valid('json').body) }, 201);
  })
  .post('/:id/withdraw', ...routes.withdraw, async (ctx) => {
    const { projectId, actor } = await scope(ctx.req.param('projectId'));
    return ctx.json({ data: await withdrawChangeProposal(projectId, ctx.req.param('id'), actor) }, 200);
  })
  .post('/:id/return', ...routes.return, validator('json', returnChangeProposalBody), async (ctx) => {
    const { projectId, actor } = await scope(ctx.req.param('projectId'));
    return ctx.json({ data: await returnChangeProposal(projectId, ctx.req.param('id'), actor, ctx.req.valid('json')) }, 200);
  })
  .post('/:id/approve', ...routes.approve, validator('json', approveChangeProposalBody), async (ctx) => {
    const { projectId, actor } = await scope(ctx.req.param('projectId'));
    const data = await approveChangeProposal(
      getContextOrganizationIdOrThrow(),
      projectId,
      ctx.req.param('id'),
      actor,
      ctx.req.valid('json'),
      getContextLocale(),
    );
    return ctx.json({ data }, 201);
  });

export default app;
