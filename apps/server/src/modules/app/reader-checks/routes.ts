import { MemberRole } from '@nibleaf/shared/constants';
import { errorResponses } from '@/errors/utils';
import { getContextUserOrThrow } from '@/lib/hono/context';
import { createRouteConfig } from '@/lib/hono/route-config';
import { isAuthenticated, requireProjectMember, requireProjectRole } from '@/middlewares/guard';
import { rateLimit } from '@/middlewares/rate-limit';

const ok = { 200: { description: 'ok' }, ...errorResponses };
const editor = [isAuthenticated, requireProjectRole(MemberRole.MEMBER)] as const;
// A run can build search indexes, so one person can't start them in a loop.
const resultsLimit = rateLimit({ windowMs: 60_000, max: 20, key: () => getContextUserOrThrow().id });

export default {
  list: createRouteConfig({
    guard: [isAuthenticated, requireProjectMember()],
    tags: ['reader-checks'],
    description: 'List the saved search questions of a project.',
    responses: ok,
  }),
  results: createRouteConfig({
    guard: [isAuthenticated, requireProjectMember(), resultsLimit],
    tags: ['reader-checks'],
    description: 'Compare where each saved question lands in search, live and in the draft.',
    responses: ok,
  }),
  create: createRouteConfig({
    guard: [...editor],
    tags: ['reader-checks'],
    description: 'Save a search question.',
    responses: { 201: { description: 'created' }, ...errorResponses },
  }),
  update: createRouteConfig({ guard: [...editor], tags: ['reader-checks'], description: 'Change a saved search question.', responses: ok }),
  remove: createRouteConfig({ guard: [...editor], tags: ['reader-checks'], description: 'Delete a saved search question.', responses: ok }),
};
