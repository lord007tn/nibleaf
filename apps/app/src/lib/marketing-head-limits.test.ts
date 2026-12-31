import { beforeAll, describe, expect, it, vi } from 'vitest';
import { articleHead } from './blog-seo';

vi.mock('@/functions/marketing', () => ({ getGithubStarsFn: vi.fn(async () => 7) }));
// Article bodies are not needed for their heads.
vi.mock('@/lib/blog-components', () => ({ blogComponent: () => null }));

/** Search results cut longer titles and descriptions short. */
const TITLE_LIMIT = 60;
const DESCRIPTION_LIMIT = 160;

const heads = new Map<string, { title: string; description: string }>();
const record = (path: string, meta: readonly unknown[] = []) => {
  const tags = meta as { title?: string; name?: string; content?: string }[];
  heads.set(path, {
    title: tags.find((tag) => tag.title)?.title ?? '',
    description: tags.find((tag) => tag.name === 'description')?.content ?? '',
  });
};

describe('marketing titles and descriptions', () => {
  beforeAll(async () => {
    const [{ loadMarketingPage }, { MARKETING_SITEMAP }, { BLOG_ENTRIES }] = await Promise.all([
      import('@/components/marketing/routes'),
      import('./marketing-sitemap'),
      import('./blog'),
    ]);
    const pages = [...MARKETING_SITEMAP.map(({ path }) => path), '/blog', '/ar/blog'];
    await Promise.all(pages.map(async (path) => record(path, (await loadMarketingPage(path)).head?.meta)));
    for (const entry of BLOG_ENTRIES) record(`/blog/${entry.slug}`, articleHead(entry).meta);
  }, 60_000);

  it('gives every page a title and a description', () => {
    expect(heads.size).toBeGreaterThan(70);
    for (const [path, { title, description }] of heads) {
      expect(title, path).not.toBe('');
      expect(description, path).not.toBe('');
    }
  });

  it(`keeps every title within ${TITLE_LIMIT} characters`, () => {
    expect([...heads].filter(([, { title }]) => title.length > TITLE_LIMIT).map(([path, { title }]) => `${path} (${title.length})`)).toEqual([]);
  });

  it(`keeps every description within ${DESCRIPTION_LIMIT} characters`, () => {
    expect(
      [...heads]
        .filter(([, { description }]) => description.length > DESCRIPTION_LIMIT)
        .map(([path, { description }]) => `${path} (${description.length})`),
    ).toEqual([]);
  });
});
