import { describe, expect, it } from 'vitest';
import { growthMs, growthTestsEnabled, linearGrowthLimit } from './testing/growth';
import { sourceHighlights } from './translation-freshness';

// Timing bounds, run on their own (pnpm test:growth; see testing/growth). Linear
// work measures about 4x for 4x the input; quadratic work, 16x.
describe.runIf(growthTestsEnabled)('source highlights: growth', () => {
  it.each([
    ['asterisks', (n: number) => '*'.repeat(n)],
    ['bold openers', (n: number) => '** a'.repeat(n)],
    ['underscores', (n: number) => 'a__'.repeat(n)],
    ['backticks', (n: number) => '`'.repeat(n)],
    ['backtick runs', (n: number) => '`a``b'.repeat(n)],
    ['brackets', (n: number) => '['.repeat(n)],
    ['link openers', (n: number) => ']('.repeat(n)],
    ['angle link openers', (n: number) => '](<'.repeat(n)],
    ['open parentheses', (n: number) => `](${'('.repeat(n)}`],
    ['attributes', (n: number) => 'href="'.repeat(n)],
    ['attribute spaces', (n: number) => `href${' '.repeat(n)}`],
    ['reference labels', (n: number) => '[a\n'.repeat(n)],
    ['address punctuation', (n: number) => `https://a${'.'.repeat(n)}x`],
    ['addresses', (n: number) => 'https://'.repeat(n)],
    ['numbers', (n: number) => '1.1,'.repeat(n)],
    ['digits', (n: number) => '1'.repeat(n)],
    ['list indents', (n: number) => `${' \n'.repeat(n)}${' '.repeat(n)}1`],
    ['distinct values', (n: number) => Array.from({ length: n }, (_, index) => `\`c${index}\``).join(' ')],
  ] as const)(
    'stays linear on %s',
    (_label, build) => {
      const [small, large] = growthMs((source: string) => sourceHighlights(source, `${source}!`), build(8000), build(32_000), {
        vary: (input: string, rep: number) => `${input} ${rep}`,
      });
      expect(large).toBeLessThanOrEqual(linearGrowthLimit(small));
    },
    60_000,
  );
});
