import { constantGrowthLimit, growthMs, growthTestsEnabled, linearGrowthLimit } from '@nibleaf/shared/testing/growth';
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

const named = (codes: number[]) =>
  codes.map((code) => [`U+${code.toString(16).padStart(4, '0').toUpperCase()}`, String.fromCodePoint(code)] as const);
/** May stand between a method and its path, and inside a chunk of text. */
const JOINERS = named([0x00_ad, 0x20_0b, 0x20_0c, 0x20_0d, 0x20_0e, 0x20_0f, 0x06_1c, 0x20_60, 0xfe_ff]);
/** May stand between a method and its path, and end a chunk. */
const DIRECTION_MARKS = named([0x20_2a, 0x20_2b, 0x20_2c, 0x20_2d, 0x20_2e, 0x20_66, 0x20_67, 0x20_68, 0x20_69]);

const compared = updateApiChanges({ before: spec(200, 'old'), after: spec(200, 'new'), contentHash: 'next' }) as StoredApiChanges;
const changes: StoredApiChanges = {
  ...compared,
  changes: [
    ...compared.changes,
    { key: 'header', change: 'removed', kind: 'name', name: 'X-Old-Key', header: true },
    { key: 'value', change: 'removed', kind: 'name', name: 'oldvalue', plain: true, value: true, anchors: ['/old/1/{id}'] },
  ],
};

/** Many removed names that share a start, and a page of that start. */
const SHARED: Array<[string, (index: number) => Partial<StoredApiChanges['changes'][number]> & { name: string }, string]> = [
  ['header names with one first word', (index) => ({ name: `X-Key-${index}`, header: true }), 'X-'],
  ['names with one first word', (index) => ({ name: `old.Name_${index}` }), 'old.'],
  ['names that differ only at the end', (index) => ({ name: `${'a_.'.repeat(60)}${index}` }), 'a_.'],
  ['names that differ only before the word', (index) => ({ name: `${String.fromCodePoint(0x4e_00 + index)}charge_id` }), 'charge_id '],
];
const sharing = (count: number, change: (typeof SHARED)[number][1]): StoredApiChanges => ({
  version: 1,
  contentHash: String(count),
  changes: Array.from({ length: count }, (_, index) => ({ key: String(index), change: 'removed', kind: 'name', ...change(index) })),
  livePaths: [],
  basePaths: [],
  hosts: [],
});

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
    ['methods joined by invisible characters', 'GET\u200b/'],
    ['methods joined by left-to-right marks', 'GET\u200e/'],
    ...JOINERS.map(([name, char]) => [`methods and paths joined by ${name}`, `GET${char}/old/1${char}`]),
    ...DIRECTION_MARKS.map(([name, char]) => [`methods and paths joined by ${name}`, `GET${char}/old/1${char}`]),
    ['methods joined by several invisible characters', `GET${'\u200b\u200e'.repeat(4)}/`],
    ['addresses joined by invisible characters', 'GET\u200bhttps://x.test/old/1\u200b'],
    ['accented letters in joined paths', 'GET\u200b/é/e\u0301'],
    ['another script in joined paths', 'GET\u200b/طلب/订单'],
    ['Markdown escapes in joined paths', 'GET\u200b/old\\_1/\\{id\\}'],
    ['parameters in joined paths', 'GET\u200b/{معرف}/<id>/[id]'],
    ['non-Latin punctuation between joined paths', 'GET\u200b/old،؛؟。、「」।۔'],
    ['non-Latin punctuation between segments', '/old،/1؛/2。/3、/4।/5۔'],
    ['accented letters', 'é/e\u0301'],
    ['Markdown escapes', '\\_\\{\\/'],
    ['invisible characters', '\u200b\u200e'],
    ['names joined by invisible characters', 'old_field_1\u200b'],
    ['header names joined by hyphens', 'X-Old-Key-'],
    ['values in code', '`oldvalue` `"oldvalue"` `=oldvalue:` '],
  ])(
    'reads a page in time linear in its length: %s',
    (_, block) => {
      const page = (size: number) => block.repeat(Math.ceil(size / block.length));
      const [small, large] = growthMs((markdown: string) => findApiMentions(markdown, changes), page(20_000), page(80_000), { budgetMs: 20_000 });
      expect(large).toBeLessThanOrEqual(linearGrowthLimit(small));
    },
    120_000,
  );

  it.each(SHARED)(
    'takes no longer for more of them: %s',
    (_, change, block) => {
      const page = block.repeat(Math.ceil(80_000 / block.length));
      const list = (count: number) => ({ stored: sharing(count, change), length: count });
      const [few, many] = growthMs(({ stored }: { stored: StoredApiChanges }) => findApiMentions(page, stored), list(125), list(500), {
        budgetMs: 20_000,
        minMs: 12,
      });
      expect(many).toBeLessThanOrEqual(constantGrowthLimit(few));
    },
    120_000,
  );

  it.each(SHARED)(
    'reads a page in time linear in its length: %s',
    (_, change, block) => {
      const stored = sharing(500, change);
      const page = (size: number) => block.repeat(Math.ceil(size / block.length));
      const [small, large] = growthMs((markdown: string) => findApiMentions(markdown, stored), page(20_000), page(80_000), { budgetMs: 20_000 });
      expect(large).toBeLessThanOrEqual(linearGrowthLimit(small));
    },
    120_000,
  );

  it('reads code with invisible characters in time linear in its length', () => {
    const page = (size: number) => `\`\`\`\n${'GET\u200b/old\\_1\u200e"oldvalue"=oldvalue:é'.repeat(Math.ceil(size / 35))}\n\`\`\``;
    const [small, large] = growthMs((markdown: string) => findApiMentions(markdown, changes), page(20_000), page(80_000), { budgetMs: 20_000 });
    expect(large).toBeLessThanOrEqual(linearGrowthLimit(small));
  }, 120_000);
});
