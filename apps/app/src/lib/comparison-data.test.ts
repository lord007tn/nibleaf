import { 'marketing.release.searchPublishing' as searchPublishing } from '@nibleaf/i18n/messages';
import { describe, expect, it } from 'vitest';
import { ALTERNATIVES_AR, COMPARISONS_AR, PRICING_AR, ROUNDUPS_AR } from '@/components/marketing/copy/comparisons.ar';
import { comparisons, nibleafPricing, nibleafVsGitbook, nibleafVsMintlify, type PricingTable, roundups } from './comparison-data';
import { comparisonsAr, nibleafPricingAr, roundupsAr } from './comparison-data.ar';
import { marketingFaqs } from './marketing-faqs';

const serialized = JSON.stringify([...comparisons, ...roundups]);

describe('competitor facts', () => {
  it('keeps ReadMe claims limited to its published plans', () => {
    expect(serialized).toContain('1 project, unlimited versions');
    expect(serialized).toContain('7-day usage analytics');
    expect(serialized).not.toContain('Unlimited projects');
    expect(serialized).not.toContain('on-premise');
    expect(serialized).toContain('Starter includes Ask AI');
    expect(serialized).toContain('Enterprise adds the Ask AI API');
  });

  it('keeps Mintlify prices and Enterprise requirements attached to the right features', () => {
    const { competitorPricing, features } = nibleafVsMintlify;
    expect(competitorPricing.rows.map(({ plan, price }) => [plan, price])).toEqual([
      ['Free', 'Free'],
      ['Starter', '$150/month billed annually ($180/month billed monthly)'],
      ['Pro', '$450/month billed annually ($540/month billed monthly)'],
      ['Enterprise', 'Custom'],
    ]);
    expect(competitorPricing.rows[1]?.includes).toContain('preview deployments');
    expect(features.find((row) => row.feature === 'Git providers')?.competitor.note).toContain(
      'Bitbucket Cloud and multi-repo projects require Enterprise',
    );
    expect(features.find((row) => row.feature === 'Public self-hosting')?.competitor.note).toContain('static export by request on Enterprise');
  });

  it('distinguishes GitBook free domains from paid AI and authentication features', () => {
    const { rows } = nibleafVsGitbook.competitorPricing;
    expect(rows.map(({ plan, price }) => [plan, price])).toEqual([
      ['Free', '$0 per site/month'],
      ['Premium', '$125 per site/month + $12 per user/month (billed annually)'],
      ['Ultimate', '$250 per site/month + $12 per user/month (billed annually)'],
      ['Enterprise', 'Custom'],
    ]);
    expect(rows[0]?.includes).toContain('custom domain');
    expect(rows[1]?.includes).toContain('AI Assistant');
    expect(rows[2]?.includes).toContain('authenticated access');
    expect(serialized).not.toMatch(/Essential|free Starter|\$65 per site|\$249 per site/i);
  });

  it('states current Nibleaf capabilities with rollout and infrastructure boundaries', () => {
    expect(serialized).not.toMatch(/v0\.2\.0|next self-hosted release|read-only MCP|no tracker|instant publishing/i);
    expect(serialized).toContain('are available on Nibleaf Cloud and in self-hosted v0.2.1.');
    expect(serialized).toContain('Qdrant when self-hosting');
    expect(serialized).toContain('optional ClickHouse when self-hosting');
    expect(serialized).toContain('publish only after a confirmed preview');
  });

  it('distinguishes editor draft sources from reader opt-in in both languages', () => {
    const arabic = JSON.stringify([...comparisonsAr, ...roundupsAr]);
    expect(serialized).toContain('Sites enable Ask AI separately for readers.');
    expect(arabic).toContain('يُفعّل كل موقع «اسأل المساعد» للقرّاء على حدة');
    expect(serialized).not.toContain('The editor writing assistant uses the instance key.');
    expect(arabic).not.toContain('مساعد الكتابة في المحرّر مفتاح الخادم');
    expect(serialized.match(/Editor drafts can use the site connection or the host’s key/g)).toHaveLength(
      serialized.split('Ask AI reader chat').length - 1,
    );
    expect(arabic.match(/يمكن للمحرّر استخدام اتصال الموقع أو مفتاح الخادم لكتابة المسودات/g)).toHaveLength(
      arabic.split('محادثة «اسأل المساعد»').length - 1,
    );
  });

  it('keeps features newer than the latest self-hosted release out of shared copy as shipped', () => {
    expect(JSON.stringify(marketingFaqs)).not.toMatch(/optional Qdrant/);
    expect(serialized).not.toMatch(/hashed identities|New insights are|analytics with consent/);
    for (const locale of ['en', 'ar'] as const) {
      expect(searchPublishing({}, { locale })).not.toMatch(/section links|روابط للأقسام/);
    }
  });
});

/** Every sentence of an object, by its path: `features.3.competitor.note`. */
const sentences = (value: unknown, path = ''): [path: string, text: string][] => {
  if (typeof value === 'string') return [[path, value]];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, child]) => sentences(child, path ? `${path}.${key}` : key));
};

const NUMBER_WORDS: [value: string, words: RegExp][] = [
  ['1', /^(?:one|واحد)$/iu],
  ['2', /^(?:two|شهرين)$/iu],
  ['5', /^(?:five|خمسة)$/iu],
  ['7', /^(?:seven|سبعة)$/iu],
  ['10', /^(?:ten|عشرة)$/iu],
];
const NUMBER = /\$?\d+(?:[.,]\d+)*|(?<!-)\b(?:one|two|ten)\b(?!-)|\b(?:five|seven)\b|واحد|شهرين|خمسة|سبعة|عشرة/giu;

/** The numbers a sentence states, in digits or in words, in its own order: `['$150', '$180']`. */
const numbers = (text: string): string[] =>
  // "i18n" is a word and "day one" an idiom, not amounts.
  (text.replaceAll(/i18n|day one/gu, '').match(NUMBER) ?? []).map((found) => NUMBER_WORDS.find(([, word]) => word.test(found))?.[0] ?? found);

// The feature heading "Free plan" is generic. In "Mintlify also offers a Free plan", Free is a name.
const freeDescriptions = [
  /^Free plan$/u,
  /^Free cloud beta at nibleaf\.com$/u,
  /^Free while in beta$/u,
  /^Free under AGPL-3\.0$/u,
  /\bFree during beta;/u,
  /^Free, MIT-licensed/u,
  /^Free, open-source/u,
];
const plans = (text: string, path = ''): string[] => {
  if (path.endsWith('.price') && text === 'Free') return [];
  const names = freeDescriptions.reduce((sentence, phrase) => sentence.replace(phrase, ''), text);
  return (names.match(/\b(?:Free|Starter|Pro|Business|Premium|Ultimate|Enterprise)\b/gu) ?? []).sort();
};

/** What must be the same in both languages: everything but the sentences, and the dates and paths each has its own of. */
const LOCALIZED_VALUES = /(?:^|\.)(?:path|url|sourceUrl|sourceLabel|asOf)$/;

const monthNames = /December|ديسمبر/gu;

describe('Arabic comparisons', () => {
  it('detects a dropped Free plan name at the start of a sentence', () => {
    expect(plans('Free supports custom domains.')).toEqual(['Free']);
    expect(plans('Compare plans. Free supports custom domains.')).toEqual(['Free']);
  });

  const pairs = [
    ...comparisons.map((english, index) => [english.path, english, comparisonsAr[index]] as const),
    ...roundups.map((english, index) => [english.path, english, roundupsAr[index]] as const),
    ['Nibleaf pricing', nibleafPricing, nibleafPricingAr] as const,
  ];

  it.each(pairs)('%s has the same rows, answers and reasons in Arabic', (_name, english, arabic) => {
    expect(sentences(arabic).map(([path]) => path)).toEqual(sentences(english).map(([path]) => path));
  });

  it.each(pairs)('%s states the same numbers and plans in Arabic', (_name, english, arabic) => {
    const translated = new Map(sentences(arabic));
    for (const [path, text] of sentences(english)) {
      if (LOCALIZED_VALUES.test(path)) continue;
      const translation = translated.get(path) ?? '';
      expect.soft(numbers(translation), `${path}: ${text}\n${translation}`).toEqual(numbers(text));
      expect.soft(plans(translation, path), `${path}: ${text}\n${translation}`).toEqual(plans(text, path));
    }
  });

  it('keeps every value, plan name, product name and vendor source of the English page', () => {
    for (const [index, english] of comparisons.entries()) {
      const arabic = comparisonsAr[index];
      expect(arabic?.path).toBe(`/ar${english.path}`);
      const values = (rows: typeof english.features = []) => rows.map((row) => [row.nibleaf.value, row.competitor.value]);
      expect(values(arabic?.features)).toEqual(values(english.features));
    }
    for (const [index, english] of roundups.entries()) {
      expect(roundupsAr[index]?.path).toBe(`/ar${english.path}`);
      expect(roundupsAr[index]?.alternatives.map(({ name }) => name)).toEqual(english.alternatives.map(({ name }) => name));
    }
    const vendorTable = ({ productName, sourceUrl, rows }: PricingTable) => ({ productName, sourceUrl, plans: rows.map(({ plan }) => plan) });
    for (const [index, english] of [...comparisons, ...roundups].entries()) {
      const arabic = [...comparisonsAr, ...roundupsAr][index];
      expect(arabic && vendorTable(arabic.competitorPricing)).toEqual(vendorTable(english.competitorPricing));
    }
  });

  it('carries the English check date', () => {
    for (const [index, english] of [...comparisons, ...roundups].entries()) {
      const arabic = [...comparisonsAr, ...roundupsAr][index]?.competitorPricing.asOf ?? '';
      expect(english.competitorPricing.asOf).toBe('December 27, 2026');
      expect(arabic).toBe('27 ديسمبر 2026');
      expect(numbers(arabic)).toEqual(numbers(english.competitorPricing.asOf));
      expect(arabic.match(monthNames)).toHaveLength(1);
    }
  });

  it('holds no Arabic wording for a row, plan or tool the English pages dropped', () => {
    for (const { slug, features } of comparisons) {
      expect(Object.keys(COMPARISONS_AR[slug]?.features ?? {}).sort()).toEqual(features.map((row) => row.feature).sort());
    }
    expect(Object.keys(COMPARISONS_AR).sort()).toEqual(comparisons.map(({ slug }) => slug).sort());
    expect(Object.keys(ROUNDUPS_AR).sort()).toEqual(roundups.map(({ slug }) => slug).sort());
    expect(Object.keys(ALTERNATIVES_AR).sort()).toEqual(
      [...new Set(roundups.flatMap(({ alternatives }) => alternatives.map(({ name }) => name)))].sort(),
    );
    const tables = [nibleafPricing, ...[...comparisons, ...roundups].map(({ competitorPricing }) => competitorPricing)];
    expect(Object.keys(PRICING_AR).sort()).toEqual([...new Set(tables.map(({ productName }) => productName))].sort());
    for (const { productName, rows } of tables) {
      expect(Object.keys(PRICING_AR[productName]?.rows ?? {}).sort()).toEqual(rows.map(({ plan }) => plan).sort());
    }
  });
});
