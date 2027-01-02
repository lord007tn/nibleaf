import {
  createPageBody,
  listPagesQuery,
  pageHistoryQuery,
  pageHistorySelection,
  reorderPagesBody,
  restorePageHistoryBody,
  reviewTranslationBody,
  updatePageBody,
} from '@nibleaf/validators';
import { Hono } from 'hono';
import { comparePageHistory, listPageHistory, restorePageHistory } from '@/actions/page-history';
import { getPageInboundLinks } from '@/actions/page-inbound-links';
import { deletePage } from '@/actions/page-trash';
import {
  createPage,
  duplicatePage,
  editorFolderLinks,
  getPage,
  getPageSearchDescription,
  listPages,
  pageStructureRevision,
  reorderPages,
  updatePage,
} from '@/actions/pages';
import { assertProjectInOrg } from '@/actions/projects';
import { getPageTranslation, getTranslationChanges, reviewTranslation } from '@/actions/translation-reviews';
import { getContextLocale, getContextOrganizationIdOrThrow, getContextUserOrThrow, type HonoEnv } from '@/lib/hono/context';
import { validator } from '@/lib/hono/validate';
import pagesRoutes from './routes';

const projectScope = async (ctx: { req: { param: (k: string) => string } }) => {
  const organizationId = getContextOrganizationIdOrThrow();
  const projectId = ctx.req.param('projectId');
  await assertProjectInOrg(organizationId, projectId);
  return projectId;
};

const app = new Hono<HonoEnv>()
  .get('/', ...pagesRoutes.list, validator('query', listPagesQuery), async (ctx) => {
    const projectId = await projectScope(ctx);
    const { languageId, branchId } = ctx.req.valid('query');
    const pages = await listPages(projectId, languageId, branchId);
    if (!languageId) ctx.header('x-page-structure-revision', pageStructureRevision(pages));
    const first = pages[0];
    if (!first) return ctx.json({ data: pages }, 200);
    const flags = await editorFolderLinks(projectId, first.branchId, languageId);
    return ctx.json({ data: pages.map((page) => ({ ...page, ...flags(page) })) }, 200);
  })
  .post('/', ...pagesRoutes.create, validator('json', createPageBody), async (ctx) => {
    const projectId = await projectScope(ctx);
    const page = await createPage(projectId, ctx.req.valid('json'), getContextUserOrThrow().id);
    return ctx.json({ data: page }, 201);
  })
  .post('/reorder', ...pagesRoutes.reorder, validator('json', reorderPagesBody), async (ctx) => {
    const projectId = await projectScope(ctx);
    return ctx.json({ data: await reorderPages(projectId, ctx.req.valid('json')) }, 200);
  })
  .get('/:id', ...pagesRoutes.get, async (ctx) => {
    const projectId = await projectScope(ctx);
    const page = await getPage(projectId, ctx.req.param('id'));
    const flags = await editorFolderLinks(projectId, page.branchId, page.languageId);
    return ctx.json({ data: { ...page, ...flags(page) } }, 200);
  })
  .get('/:id/search-description', ...pagesRoutes.searchDescription, async (ctx) => {
    const projectId = await projectScope(ctx);
    return ctx.json({ data: await getPageSearchDescription(projectId, ctx.req.param('id')) }, 200);
  })
  .get('/:id/inbound-links', ...pagesRoutes.inboundLinks, async (ctx) => {
    const projectId = await projectScope(ctx);
    return ctx.json({ data: await getPageInboundLinks(projectId, ctx.req.param('id'), ctx.req.raw.signal) }, 200);
  })
  .get('/:id/history', ...pagesRoutes.get, validator('query', pageHistoryQuery), async (ctx) => {
    const projectId = await projectScope(ctx);
    return ctx.json({ data: await listPageHistory(projectId, ctx.req.param('id'), ctx.req.valid('query')) }, 200);
  })
  .get('/:id/history/compare', ...pagesRoutes.get, validator('query', pageHistorySelection), async (ctx) => {
    const projectId = await projectScope(ctx);
    return ctx.json({ data: await comparePageHistory(projectId, ctx.req.param('id'), ctx.req.valid('query')) }, 200);
  })
  .get('/:id/translation', ...pagesRoutes.translation, async (ctx) => {
    const projectId = await projectScope(ctx);
    return ctx.json({ data: await getPageTranslation(projectId, ctx.req.param('id')) }, 200);
  })
  .get('/:id/translation/changes', ...pagesRoutes.translationChanges, async (ctx) => {
    const projectId = await projectScope(ctx);
    return ctx.json({ data: await getTranslationChanges(projectId, ctx.req.param('id')) }, 200);
  })
  .post('/:id/translation/review', ...pagesRoutes.reviewTranslation, validator('json', reviewTranslationBody), async (ctx) => {
    const projectId = await projectScope(ctx);
    return ctx.json({ data: await reviewTranslation(projectId, ctx.req.param('id'), ctx.req.valid('json'), getContextUserOrThrow().id) }, 200);
  })
  .post('/:id/duplicate', ...pagesRoutes.duplicate, async (ctx) => {
    const projectId = await projectScope(ctx);
    return ctx.json({ data: await duplicatePage(projectId, ctx.req.param('id'), getContextLocale()) }, 201);
  })
  .post('/:id/history/restore', ...pagesRoutes.update, validator('json', restorePageHistoryBody), async (ctx) => {
    const projectId = await projectScope(ctx);
    return ctx.json({ data: await restorePageHistory(projectId, ctx.req.param('id'), ctx.req.valid('json'), getContextUserOrThrow().id) }, 200);
  })
  .patch('/:id', ...pagesRoutes.update, validator('json', updatePageBody), async (ctx) => {
    const projectId = await projectScope(ctx);
    const page = await updatePage(projectId, ctx.req.param('id'), ctx.req.valid('json'), getContextUserOrThrow().id);
    return ctx.json({ data: page }, 200);
  })
  .delete('/:id', ...pagesRoutes.remove, async (ctx) => {
    const projectId = await projectScope(ctx);
    return ctx.json({ data: await deletePage(projectId, ctx.req.param('id'), getContextUserOrThrow().id) }, 200);
  });

export default app;
