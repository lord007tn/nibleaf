import { type Deployment, prisma } from '@nibleaf/database';

export const STARTER_PUBLISH_MESSAGE = 'Publish starter site';
export const starterDeploymentSelect = { id: true, version: true, commitMessage: true, createdAt: true, pagesCount: true } as const;
export type StarterDeployment = Pick<Deployment, keyof typeof starterDeploymentSelect>;

// A customer can type the same commit message. Require the automatic receipt for this deployment
// and check the current drafts outside both snapshot and live-chrome caches.
export async function untouchedStarter(projectId: string, deployment: StarterDeployment) {
  if (deployment.version !== 1 || deployment.commitMessage !== STARTER_PUBLISH_MESSAGE) return false;
  const original = await prisma.project.findFirst({
    where: {
      id: projectId,
      domains: { none: { verified: true } },
      deployments: { every: { id: deployment.id } },
      pages: { none: { updatedAt: { gt: deployment.createdAt } } },
      pageTrash: { none: {} },
      pageRevisions: { none: {} },
    },
    select: { _count: { select: { pages: { where: { kind: 'PAGE' } } } } },
  });
  if (!original || original._count.pages !== deployment.pagesCount) return false;
  const auto = await prisma.platformEvent.findFirst({
    where: { id: `publish-ready:${deployment.id}`, projectId, type: 'publish_ready', metadata: { path: ['auto'], equals: true } },
    select: { id: true },
  });
  return Boolean(auto);
}
