import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { marketingHtmlToMarkdown } from '@/lib/marketing-markdown';
import { DeveloperResourcesPage } from '../developer-resources-page';
import { load } from './developers';

vi.mock('@/functions/marketing', () => ({ getGithubStarsFn: vi.fn(async () => 7) }));

it('names the MCP server and links to client setup in the developer Markdown alias', async () => {
  const { head } = await load();
  expect(head.meta).toContainEqual({ title: expect.stringMatching(/MCP/) });
  expect(head.meta).toContainEqual({ name: 'description', content: expect.stringMatching(/MCP/) });
  const markdown = marketingHtmlToMarkdown(renderToStaticMarkup(<DeveloperResourcesPage />), 'https://nibleaf.com/developers');
  expect(markdown).toContain('[Connect an MCP client](https://docs.nibleaf.com/self-hosting/mcp#configure-a-client)');
});
