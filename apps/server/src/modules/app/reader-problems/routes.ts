import { MemberRole } from '@nibleaf/shared/constants';
import { errorResponses } from '@/errors/utils';
import { createRouteConfig } from '@/lib/hono/route-config';
import { isAuthenticated, requireProjectMember, requireProjectRole } from '@/middlewares/guard';

const responses = { 200: { description: 'ok' }, ...errorResponses };

export default {
  list: createRouteConfig({
    guard: [isAuthenticated, requireProjectMember()],
    tags: ['analytics'],
    description: 'Reader problems that need attention, from the last 30 days.',
    responses,
  }),
  dismiss: createRouteConfig({
    guard: [isAuthenticated, requireProjectRole(MemberRole.MEMBER)],
    tags: ['analytics'],
    description: 'Dismiss a reader problem for the whole team for 30 days.',
    responses,
  }),
  restore: createRouteConfig({
    guard: [isAuthenticated, requireProjectRole(MemberRole.MEMBER)],
    tags: ['analytics'],
    description: 'Undo the dismissal of a reader problem.',
    responses,
  }),
};
