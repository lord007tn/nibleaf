import { prisma } from '@nibleaf/database';
import { readApiChanges } from '@nibleaf/shared/openapi-changes';
import type { ApiMentionsBody } from '@nibleaf/validators';
import { badRequest } from '@/errors';
import { mentionKey } from '@/lib/api-mention-checks';
import { assertProjectInOrg } from './projects';

type MentionItems = ApiMentionsBody['items'];

/** The site's mentions marked as intentional, as `mentionKey`s. */
export const getDismissedMentions = async (projectId: string): Promise<ReadonlySet<string>> => {
  const rows = await prisma.openApiMentionDismissal.findMany({ where: { projectId }, select: { pageId: true, changeKey: true } });
  return new Set(rows.map(({ pageId, changeKey }) => mentionKey(pageId, changeKey)));
};

/** Hide mentions for everyone on the site. Only this site's pages, and only
 *  changes its current API reference still has. */
export const dismissMentions = async (organizationId: string, projectId: string, items: MentionItems) => {
  await assertProjectInOrg(organizationId, projectId);
  const pageIds = [...new Set(items.map(({ pageId }) => pageId))];
  const [pages, spec] = await Promise.all([
    prisma.page.findMany({ where: { projectId, id: { in: pageIds }, branch: { importStagingAt: null } }, select: { id: true } }),
    prisma.openApiDocument.findUnique({ where: { projectId }, select: { changes: true, contentHash: true } }),
  ]);
  const known = new Set(spec ? readApiChanges(spec.changes, spec.contentHash)?.changes.map(({ key }) => key) : []);
  if (pages.length !== pageIds.length || items.some(({ changeKey }) => !known.has(changeKey))) {
    throw badRequest('Those mentions are out of date. Reload and try again.');
  }
  const { count } = await prisma.openApiMentionDismissal.createMany({
    data: items.map(({ pageId, changeKey }) => ({ projectId, pageId, changeKey })),
    skipDuplicates: true,
  });
  return { count };
};

/** Remove the mark from these mentions, so everyone sees them again. */
export const restoreMentions = async (organizationId: string, projectId: string, items: MentionItems) => {
  await assertProjectInOrg(organizationId, projectId);
  const { count } = await prisma.openApiMentionDismissal.deleteMany({
    where: { projectId, OR: items.map(({ pageId, changeKey }) => ({ pageId, changeKey })) },
  });
  return { count };
};
