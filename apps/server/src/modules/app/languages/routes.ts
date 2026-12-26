import { MemberRole } from '@nibleaf/shared/constants';
import { errorResponses } from '@/errors/utils';
import { createRouteConfig } from '@/lib/hono/route-config';
import { isAuthenticated, requireProjectMember, requireProjectRole } from '@/middlewares/guard';

const ok = { 200: { description: 'ok' }, ...errorResponses };
const editor = [isAuthenticated, requireProjectRole(MemberRole.MEMBER)] as const;

const languagesRoutes = {
  list: createRouteConfig({
    guard: [isAuthenticated, requireProjectMember()],
    tags: ['languages'],
    description: "List a project's languages and default-branch translation coverage.",
    responses: ok,
  }),
  translationStatus: createRouteConfig({
    guard: [isAuthenticated, requireProjectMember()],
    tags: ['languages'],
    description: 'List the default-branch translations that are out of date or not reviewed.',
    responses: ok,
  }),
  startTracking: createRouteConfig({
    guard: [...editor],
    tags: ['languages'],
    description: "Track a language's unreviewed translations against the source pages as they are now, without marking them reviewed.",
    responses: ok,
  }),
  create: createRouteConfig({
    guard: [...editor],
    tags: ['languages'],
    description: 'Create a language.',
    responses: { 201: { description: 'created' }, ...errorResponses },
  }),
  update: createRouteConfig({ guard: [...editor], tags: ['languages'], description: 'Update a language.', responses: ok }),
  remove: createRouteConfig({ guard: [...editor], tags: ['languages'], description: 'Delete a language (and its pages).', responses: ok }),
};

export default languagesRoutes;
