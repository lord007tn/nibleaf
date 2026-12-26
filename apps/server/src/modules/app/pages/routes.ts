import { MemberRole } from '@nibleaf/shared/constants';
import { errorResponses } from '@/errors/utils';
import { createRouteConfig } from '@/lib/hono/route-config';
import { isAuthenticated, requireProjectMember, requireProjectRole } from '@/middlewares/guard';
import { rateLimit } from '@/middlewares/rate-limit';

const ok = { 200: { description: 'ok' }, ...errorResponses };
const member = [isAuthenticated, requireProjectMember()] as const;
const editor = [isAuthenticated, requireProjectRole(MemberRole.MEMBER)] as const;
// The settings dialog reads this once per open; the limit stops a client from
// using it to make the server re-render page bodies in a loop.
const searchDescriptionLimit = rateLimit({ windowMs: 60_000, max: 60 });

// Each comparison diffs up to 512 KB of text.
const translationChangesLimit = rateLimit({ windowMs: 60_000, max: 60 });

const pagesRoutes = {
  list: createRouteConfig({ guard: [...member], tags: ['pages'], description: "List a project's page tree.", responses: ok }),
  create: createRouteConfig({
    guard: [...editor],
    tags: ['pages'],
    description: 'Create a page or group.',
    responses: { 201: { description: 'created' }, ...errorResponses },
  }),
  get: createRouteConfig({ guard: [...member], tags: ['pages'], description: 'Retrieve a page (with content).', responses: ok }),
  inboundLinks: createRouteConfig({
    guard: [searchDescriptionLimit, ...member],
    tags: ['pages'],
    description: 'Other draft pages on the same branch linking into this page or its descendants (first 20 and total).',
    responses: ok,
  }),
  searchDescription: createRouteConfig({
    guard: [searchDescriptionLimit, ...member],
    tags: ['pages'],
    description: "The description generated from a page's saved content when it has none of its own.",
    responses: ok,
  }),
  translation: createRouteConfig({
    guard: [...member],
    tags: ['pages'],
    description: 'Whether a translated page still matches its source page.',
    responses: ok,
  }),
  translationChanges: createRouteConfig({
    guard: [translationChangesLimit, ...member],
    tags: ['pages'],
    description: 'What changed in the source page since this translation was last checked.',
    responses: ok,
  }),
  reviewTranslation: createRouteConfig({
    guard: [...editor],
    tags: ['pages'],
    description: 'Mark a translation as reviewed, or as different on purpose, against the source text shown.',
    responses: ok,
  }),
  update: createRouteConfig({ guard: [...editor], tags: ['pages'], description: 'Update a page.', responses: ok }),
  remove: createRouteConfig({
    guard: [...editor],
    tags: ['pages'],
    description: 'Move a page (and its children) to Trash for 30 days.',
    responses: ok,
  }),
  duplicate: createRouteConfig({
    guard: [...editor],
    tags: ['pages'],
    description: 'Copy a page (or a group without its pages) right after itself: content and settings, not comments or history.',
    responses: { 201: { description: 'created' }, ...errorResponses },
  }),
  reorder: createRouteConfig({ guard: [...editor], tags: ['pages'], description: 'Reorder / re-parent pages.', responses: ok }),
};

export default pagesRoutes;
