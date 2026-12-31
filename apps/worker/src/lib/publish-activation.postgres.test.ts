import { randomUUID } from 'node:crypto';
import { prisma } from '@nibleaf/database';
import type { SiteSnapshot } from '@nibleaf/shared/site';
import { unzipSync } from 'fflate';
import { expect, it, vi } from 'vitest';

vi.mock('@nibleaf/bullmq', () => ({ QueueNames: { EMAIL: 'email', SEARCH: 'search' }, createJob: vi.fn(async () => undefined) }));
vi.mock('@nibleaf/email', () => ({
  renderDeploymentEmail: vi.fn(async () => ({ subject: 'Synthetic', html: '', text: '' })),
  resolveEmailLanguage: () => 'en',
}));

import { renderMarkdownZip, renderStaticHtml, selectPublishedAssets, selectStaticHtmlAssets } from '../exports/render';
import { handlePublishJobs } from '../processors/publish';
import { notifyDeployment } from './notify';
import { recordPublishReady } from './publish-activation';
import { buildDeploymentAssetReferences } from './publish-asset-references';

// Explicit opt-in: CI supplies its disposable migrated PostgreSQL service.
it.skipIf(process.env.ACTIVATION_INTEGRATION !== '1')(
  'deduplicates concurrent READY retries and isolates authors/projects in PostgreSQL',
  async () => {
    const run = randomUUID();
    const userId = `activation-qa-${run}`;
    const completedAt = new Date();
    const ready = { createdById: userId, version: 2, completedAt };
    const job = {
      deploymentId: `deployment-${run}`,
      projectId: `project-${run}`,
      auto: false,
      firstPublishAttribution: { entry_point: 'free_tool', intent: 'first_publish', source: 'rtl_readiness_grader' },
    } as const;
    try {
      await Promise.all(Array.from({ length: 12 }, () => recordPublishReady(job, ready)));
      expect(await prisma.platformEvent.count({ where: { userId, type: 'publish_ready' } })).toBe(1);
      expect(await prisma.platformEvent.count({ where: { userId, type: 'first_manual_publish_ready' } })).toBe(1);
      const sourceCount = () => prisma.platformEvent.count({ where: { type: 'publish_ready', userId: null, createdAt: completedAt } });
      expect(await sourceCount()).toBe(1);
      await recordPublishReady({ ...job, deploymentId: `later-${run}` }, ready);
      expect(await sourceCount()).toBe(1);
      await recordPublishReady({ ...job, deploymentId: `other-${run}`, projectId: `other-${run}` }, ready);
      expect(await sourceCount()).toBe(2);
      await recordPublishReady({ ...job, deploymentId: `auto-${run}`, projectId: `auto-${run}`, auto: true }, ready);
      expect(await sourceCount()).toBe(2);
      expect(await prisma.platformEvent.count({ where: { userId, type: 'first_manual_publish_ready' } })).toBe(2);
    } finally {
      await prisma.platformEvent.deleteMany({ where: { OR: [{ userId }, { type: 'publish_ready', userId: null, createdAt: completedAt }] } });
      await prisma.$disconnect();
    }
  },
  30_000,
);

it.skipIf(process.env.ACTIVATION_INTEGRATION !== '1')(
  'deduplicates concurrent in-app notifications in PostgreSQL with email enqueue mocked',
  async () => {
    const run = randomUUID();
    const userId = `notification-qa-${run}`;
    const fixture = await prisma.organization.create({
      data: { name: 'Synthetic notification QA', projects: { create: { id: run, name: 'Synthetic', slug: run } } },
    });
    const project = vi.spyOn(prisma.project, 'findUnique').mockResolvedValue({ organizationId: fixture.id } as never);
    const org = vi.spyOn(prisma.organization, 'findUnique').mockResolvedValue({ metadata: null } as never);
    const members = vi.spyOn(prisma.member, 'findMany').mockResolvedValue([{ userId, user: { email: 'synthetic@example.invalid' } }] as never);
    const opts = { deploymentId: run, projectId: run, projectName: 'Synthetic', version: 1, outcome: 'ready' } as const;
    const count = (type?: 'deploy_ready' | 'deploy_failed') => prisma.notification.count({ where: { userId, ...(type ? { type } : {}) } });
    try {
      // Exactly one bell entry per (deployment, outcome), however many retries race.
      await Promise.all(Array.from({ length: 12 }, () => notifyDeployment(opts)));
      expect(await count('deploy_ready')).toBe(1);
      await Promise.all(Array.from({ length: 12 }, () => notifyDeployment({ ...opts, outcome: 'failed' })));
      expect(await count('deploy_failed')).toBe(1);
      expect(await count()).toBe(2);

      // A publish that fails and is then retried to success announces each outcome once.
      const retried = { ...opts, deploymentId: `retried-${run}` };
      await Promise.all(Array.from({ length: 12 }, () => notifyDeployment({ ...retried, outcome: 'failed' })));
      await Promise.all(Array.from({ length: 12 }, () => notifyDeployment(retried)));
      expect(await count('deploy_failed')).toBe(2);
      expect(await count('deploy_ready')).toBe(2);

      // Another deployment is never swallowed by an earlier one's identity.
      await notifyDeployment({ ...opts, deploymentId: `other-${run}` });
      expect(await count()).toBe(5);

      // The guard must find a real newer READY row, rather than pass because
      // all deployment ids in the concurrency checks are synthetic/unmatched.
      await prisma.deployment.create({ data: { projectId: run, version: 2, status: 'READY', completedAt: new Date() } });
      const { createJob } = await import('@nibleaf/bullmq');
      vi.mocked(createJob).mockClear();
      await notifyDeployment({ ...opts, deploymentId: `superseded-${run}` });
      expect(await count()).toBe(5);
      expect(createJob).not.toHaveBeenCalled();
      expect(await prisma.platformEvent.findUnique({ where: { id: `publish-announced:superseded-${run}` } })).toBeNull();
    } finally {
      project.mockRestore();
      org.mockRestore();
      members.mockRestore();
      await prisma.notification.deleteMany({ where: { userId } });
      await prisma.platformEvent.deleteMany({ where: { projectId: run, type: 'publish_announced' } });
      await prisma.project.deleteMany({ where: { organizationId: fixture.id } });
      await prisma.organization.delete({ where: { id: fixture.id } });
      await prisma.$disconnect();
    }
  },
  30_000,
);

it.skipIf(process.env.ACTIVATION_INTEGRATION !== '1')('lists a stored file with an unusual name among the files readers can reach', async () => {
  const run = randomUUID();
  const key = (name: string) => `projects/${run}/assets/${name}`;
  const organization = await prisma.organization.create({
    data: { name: 'Synthetic files QA', projects: { create: { id: run, name: 'Synthetic', slug: run } } },
  });
  try {
    const stored = [key('imports/gitbook-0123456789abcdef01234567-screenshot-10-30.45 pm'), key('plain.png')];
    await prisma.asset.createMany({ data: stored.map((name) => ({ projectId: run, key: name, url: name, contentType: 'image/png', size: 1 })) });
    const references = await buildDeploymentAssetReferences({
      project: { id: run, name: '', slug: '', description: null, icon: null, config: null, languages: [], versions: [] },
      pages: [
        {
          id: 'one',
          parentId: null,
          versionId: 'v',
          updatedAt: '',
          languageCode: 'en',
          kind: 'PAGE',
          title: '',
          slug: '',
          path: '',
          icon: null,
          description: null,
          content: stored.map((name) => `![](</api/public/assets/${name}>)`).join(' '),
          config: null,
          translationKey: null,
          position: 0,
          hidden: false,
        },
      ],
      generatedAt: '',
    });
    expect(references.readerKeys).toEqual(expect.arrayContaining(stored));
  } finally {
    await prisma.project.deleteMany({ where: { organizationId: organization.id } });
    await prisma.organization.delete({ where: { id: organization.id } });
    await prisma.$disconnect();
  }
});

it.skipIf(process.env.ACTIVATION_INTEGRATION !== '1')('keeps the files of Trash and of an unfinished import out of every export', async () => {
  const run = randomUUID();
  const key = (name: string) => `projects/${run}/assets/${name}`;
  const image = (name: string) => `![](/api/public/assets/${key(name)})`;
  const organization = await prisma.organization.create({
    data: { name: 'Synthetic export QA', projects: { create: { id: run, name: 'Synthetic', slug: run } } },
  });
  try {
    const language = await prisma.language.create({ data: { projectId: run, code: 'en', label: 'English', isDefault: true } });
    const main = await prisma.branch.create({ data: { projectId: run, name: 'main', isDefault: true } });
    const staging = await prisma.branch.create({ data: { projectId: run, name: 'import', importStagingAt: new Date() } });
    const page = (branchId: string, name: string, hidden = false) => ({
      projectId: run,
      languageId: language.id,
      branchId,
      title: name,
      slug: name,
      path: name,
      hidden,
      content: image(`${name}.png`),
    });
    await prisma.page.createMany({ data: [page(main.id, 'visible'), page(main.id, 'hidden', true), page(staging.id, 'staging')] });
    await prisma.pageTrash.create({
      data: {
        projectId: run,
        branchId: main.id,
        languageId: language.id,
        rootPageId: 'trash',
        position: 0,
        title: 'trash',
        expiresAt: new Date(Date.now() + 86_400_000),
        payload: { pages: [page(main.id, 'trash')] },
      },
    });
    const names = ['visible', 'hidden', 'staging', 'trash'].map((name) => key(`${name}.png`));
    await prisma.asset.createMany({
      data: names.map((name) => ({ projectId: run, key: name, url: `/api/public/assets/${name}`, contentType: 'image/png', size: 1 })),
    });
    const deployment = await prisma.deployment.create({ data: { projectId: run, version: 1 } });
    await handlePublishJobs({ id: run, data: { deploymentId: deployment.id, projectId: run, auto: true } } as Parameters<
      typeof handlePublishJobs
    >[0]);

    const { snapshot } = await prisma.deployment.findUniqueOrThrow({ where: { id: deployment.id } });
    const published = snapshot as unknown as SiteSnapshot;
    const manifest = await prisma.asset.findMany({ where: { projectId: run }, select: { key: true, url: true, contentType: true, size: true } });
    const files = (bytes: Uint8Array) =>
      Object.keys(unzipSync(bytes))
        .filter((name) => name.startsWith('assets/'))
        .sort();
    const load = (selected: typeof manifest) => selected.map((asset) => ({ ...asset, bytes: new Uint8Array([1]) }));
    expect(files(renderStaticHtml(published, load(selectStaticHtmlAssets(published, manifest))).bytes)).toEqual(['assets/visible.png']);
    expect(files(renderMarkdownZip(published, load(selectPublishedAssets(published, manifest, 1024))).bytes)).toEqual([
      'assets/hidden.png',
      'assets/visible.png',
    ]);
  } finally {
    await prisma.platformEvent.deleteMany({ where: { projectId: run } });
    await prisma.project.deleteMany({ where: { organizationId: organization.id } });
    await prisma.organization.delete({ where: { id: organization.id } });
    await prisma.$disconnect();
  }
});
