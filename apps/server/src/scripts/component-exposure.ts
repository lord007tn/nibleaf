// From the server container's /app directory with POSTGRES_URL set:
// node --import tsx apps/server/src/scripts/component-exposure.ts
import { pathToFileURL } from 'node:url';
import { type ComponentPattern, componentMarkdown } from '@nibleaf/shared/reader-markdown';
import type { SnapshotPage } from '@nibleaf/shared/site';

type Page = Pick<SnapshotPage, 'kind' | 'content'>;

export async function exposure(sites: AsyncIterable<Page[]>) {
  const counts = () => ({ sites: 0, pages: 0 });
  const result = {
    published: counts(),
    affected: counts(),
    single: counts(),
    multiple: counts(),
    nested: counts(),
    fence: counts(),
    quote: counts(),
    list: counts(),
  };
  for await (const pages of sites) {
    const site = new Set<keyof typeof result>();
    for (const page of pages) {
      if (page.kind !== 'PAGE') continue;
      const found = new Set<ComponentPattern>();
      componentMarkdown(page.content, (_line, _indent, pattern) => found.add(pattern));
      site.add('published');
      result.published.pages++;
      if (!found.size) continue;
      result.affected.pages++;
      site.add('affected');
      for (const pattern of found) {
        result[pattern].pages++;
        site.add(pattern);
      }
    }
    for (const key of site) result[key].sites++;
  }
  return result;
}

async function run() {
  if (!process.env.POSTGRES_URL?.trim()) {
    console.error('POSTGRES_URL is required.');
    process.exitCode = 1;
    return;
  }
  const { prisma } = await import('@nibleaf/database');
  // Match the reader's latest READY snapshot. Load one site at a time.
  async function* livePages() {
    let after: string | undefined;
    while (true) {
      const project = await prisma.project.findFirst({
        where: after ? { id: { gt: after } } : {},
        orderBy: { id: 'asc' },
        select: { id: true },
      });
      if (!project) return;
      after = project.id;
      // Limit the snapshot query itself, independent of Prisma's relation loading strategy.
      const deployment = await prisma.deployment.findFirst({
        where: { projectId: project.id, status: 'READY' },
        orderBy: { version: 'desc' },
        select: { snapshot: true },
      });
      const snapshot = deployment?.snapshot;
      if (snapshot) yield (snapshot as unknown as { pages: Page[] }).pages;
    }
  }
  try {
    console.log(JSON.stringify(await exposure(livePages())));
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch(() => {
    console.error('Could not count published pages.');
    process.exitCode = 1;
  });
}
