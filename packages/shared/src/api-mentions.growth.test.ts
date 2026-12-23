import { growthMs, growthTestsEnabled, linearGrowthLimit } from '@nibleaf/shared/testing/growth';
import { describe, expect, it } from 'vitest';
import { findApiMentions } from './api-mentions';
import { type StoredApiChanges, updateApiChanges } from './openapi-changes';

const string = { type: 'string' };
const spec = (count: number, prefix: string) => ({
  openapi: '3.1.0',
  paths: Object.fromEntries(
    Array.from({ length: count }, (_, index) => [
      `/${prefix}/${index}/{id}`,
      {
        get: {
          operationId: `${prefix}Get${index}`,
          responses: { 200: { description: 'OK', content: { 'application/json': { schema: { $ref: `#/components/schemas/${prefix}${index}` } } } } },
        },
      },
    ]),
  ),
  components: {
    schemas: Object.fromEntries(
      Array.from({ length: count }, (_, index) => [
        `${prefix}${index}`,
        {
          type: 'object',
          properties: {
            [`${prefix}_field_${index}`]: string,
            [`${prefix}word${index}`]: string,
            next: { $ref: `#/components/schemas/${prefix}${(index + 1) % count}` },
          },
        },
      ]),
    ),
  },
});

const changes = updateApiChanges({ before: spec(200, 'old'), after: spec(200, 'new'), contentHash: 'next' }) as StoredApiChanges;

describe.runIf(growthTestsEnabled)('API change comparison and page search', () => {
  it('compares documents in time linear in their size', () => {
    const pair = (count: number) => ({ before: spec(count, 'old'), after: spec(count, 'new'), contentHash: 'next', length: count });
    const [small, large] = growthMs(updateApiChanges, pair(1000), pair(4000), { budgetMs: 20_000 });
    expect(large).toBeLessThanOrEqual(linearGrowthLimit(small));
  }, 120_000);

  it.each([
    [
      'prose and code',
      'Send old_field_1 to `GET /old/1/42`. See [the guide](/guide_one).\n\n```bash\ncurl -X GET https://x.test/old/2/7 -d oldword2=1\n```\n\n',
    ],
    ['paths on one line', '/old/1/2,'],
    ['unclosed links', '[a](('],
    ['unclosed comments', '<!-- '],
    ['stray backticks', '`a ``b '],
    ['unclosed attributes', 'href="a '],
    ['methods without paths', 'GET GET '],
    ['slashes', '/'],
  ])(
    'reads a page in time linear in its length: %s',
    (_, block) => {
      const page = (size: number) => block.repeat(Math.ceil(size / block.length));
      const [small, large] = growthMs((markdown: string) => findApiMentions(markdown, changes), page(20_000), page(80_000), { budgetMs: 20_000 });
      expect(large).toBeLessThanOrEqual(linearGrowthLimit(small));
    },
    120_000,
  );
});
