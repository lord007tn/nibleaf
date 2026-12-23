import { MemberRole } from '@nibleaf/shared/constants';
import { errorResponses } from '@/errors/utils';
import { getContextUserOrThrow } from '@/lib/hono/context';
import { createRouteConfig } from '@/lib/hono/route-config';
import { isAuthenticated, requireProjectMember, requireProjectRole } from '@/middlewares/guard';
import { rateLimit } from '@/middlewares/rate-limit';

const ok = { 200: { description: 'ok' }, ...errorResponses };
const created = { 201: { description: 'created' }, ...errorResponses };
const tags = ['change-proposals'];
const key = () => getContextUserOrThrow().id;
// Viewers write here, and a read can load the live version: both are bounded per person.
const writes = rateLimit({ windowMs: 60_000, max: 20, key });
const reads = rateLimit({ windowMs: 60_000, max: 60, key });
const member = [isAuthenticated, requireProjectMember()] as const;
const editor = [isAuthenticated, requireProjectRole(MemberRole.MEMBER)] as const;

/** Everyone on the site may propose and comment. Editing and withdrawing are
 *  further limited to the author, and deciding to the named approver, in
 *  `@/actions/change-proposals`. */
export default {
  list: createRouteConfig({ guard: [...member, reads], tags, description: 'List change proposals, newest first.', responses: ok }),
  base: createRouteConfig({ guard: [...member, reads], tags, description: 'The published text a new proposal starts from.', responses: ok }),
  get: createRouteConfig({ guard: [...member, reads], tags, description: 'One proposal, its diff and what blocks it.', responses: ok }),
  create: createRouteConfig({ guard: [...member, writes], tags, description: 'Propose a change to a published page.', responses: created }),
  update: createRouteConfig({ guard: [...member, writes], tags, description: 'Send new text (author only).', responses: ok }),
  comment: createRouteConfig({ guard: [...member, writes], tags, description: 'Comment on a proposal.', responses: created }),
  withdraw: createRouteConfig({ guard: [...member, writes], tags, description: 'Withdraw a proposal (author or Admin).', responses: ok }),
  return: createRouteConfig({ guard: [...editor, writes], tags, description: 'Ask for changes (named approver only).', responses: ok }),
  approve: createRouteConfig({
    guard: [...editor, writes],
    tags,
    description: 'Approve one revision and publish only its page (named approver only).',
    responses: created,
  }),
};
