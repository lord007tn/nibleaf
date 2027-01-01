import { describe, expect, it } from 'vitest';
import { publishedDocs } from './marketing-docs.test-utils';
import { marketingLlms, marketingLlmsFull, marketingPricingMarkdown } from './marketing-llms';
import { marketingMarkdownSourceUrls } from './marketing-sitemap';

const origin = 'https://nibleaf.example';

describe('machine-readable marketing copy', () => {
  it.each([marketingLlms, marketingLlmsFull, marketingPricingMarkdown])('%s keeps product claims current and qualified', (render) => {
    const text = render(origin);
    expect(text).not.toMatch(
      /v0\.2\.0|next self-hosted release|read-only|atomic|public read access only|round-trips? losslessly|queues a new publish/i,
    );
    expect(text).toContain('preview_publish');
    expect(text).toContain('up to 50 changed pages');
    expect(text).toContain('full list in the dashboard');
    expect(text).toContain('confirm: true');
    expect(text).toContain('Read only / Support writer / Full admin');
    expect(text).toContain('OAuth sign-in or expiring personal keys');
    expect(text).toContain('off by default for self-hosters');
    expect(text).toContain('are available on Nibleaf Cloud and in self-hosted releases since v0.2.1.');
    expect(text).toContain('Enable Ask AI separately for readers');
    expect(text).toContain('Qdrant for answers and for selecting a connection');
    expect(text).toContain('optional ClickHouse');
    expect(text).toContain('AI assist can draft with the site’s AI connection or the server key');
    expect(text).toContain('Rollback restores an earlier published snapshot through a new deployment');
    expect(text).toContain('server operator must enable answers from the server key');
    expect(text).toContain(
      'A guided dashboard home with a start-here checklist is available on Nibleaf Cloud and in self-hosted releases since v0.2.1',
    );
    expect(text).toContain('No paid cloud plan is offered today');
    expect(text).toContain('no card at sign-up');
  });

  it('retains the complete generated public Markdown inventory and correct root alias', () => {
    const full = marketingLlmsFull(origin);
    expect(full).toContain('## Public Markdown source inventory');
    for (const url of marketingMarkdownSourceUrls(origin)) expect(full).toContain(`- ${url}\n`);
    expect(marketingLlms(origin)).toContain(`${origin}/ar/tools/rtl-documentation-readiness.md`);
    expect(marketingLlms(origin)).toContain(`${origin}/_index.md`);
    expect(marketingLlms(origin)).not.toContain(`${origin}/index.md`);
  });

  it('lists the comparison, alternatives and company pages, each with a Markdown alias in the inventory', () => {
    const text = marketingLlms(origin);
    const inventory = new Set(marketingMarkdownSourceUrls(origin));
    const aliases = [...text.matchAll(/\]\((https:\/\/nibleaf\.example\/[^)]+\.md)\)/g)].flatMap((match) => (match[1] ? [match[1]] : []));
    expect(aliases.length).toBeGreaterThanOrEqual(20);
    for (const alias of aliases) expect(inventory.has(alias), alias).toBe(true);
    for (const path of [
      '/compare/nibleaf-vs-mintlify.md',
      '/ar/compare/nibleaf-vs-mintlify.md',
      '/compare/nibleaf-vs-gitbook.md',
      '/ar/compare/nibleaf-vs-gitbook.md',
      '/alternatives/readme.md',
      '/alternatives/wikijs.md',
      '/ar/alternatives/readme.md',
      '/ar/alternatives/wikijs.md',
      '/use-cases/support-teams.md',
      '/ar/use-cases/support-teams.md',
      '/use-cases/api-docs.md',
      '/ar/use-cases/api-docs.md',
      '/cloud.md',
      '/ar/cloud.md',
      '/about.md',
      '/ar/about.md',
      '/contact.md',
      '/ar/contact.md',
      '/blog.md',
      '/ar/blog.md',
    ]) {
      expect(text).toContain(`${origin}${path}`);
    }
    expect(text).toContain(`${origin}/.well-known/security.txt`);
  });

  it('links only to product documentation slugs present in the repository', () => {
    const text = [marketingLlms(origin), marketingLlmsFull(origin)].join('\n');
    for (const match of text.matchAll(/https:\/\/docs\.nibleaf\.com\/([^\s)]+)/g)) {
      expect(publishedDocs.has(match[0]), match[0]).toBe(true);
    }
  });
});
