import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { 'marketing.release.searchPublishing' as searchPublishing } from '@nibleaf/i18n/messages';
import { describe, expect, it } from 'vitest';
import { ALTERNATIVES_AR, COMPARISONS_AR, PRICING_AR, ROUNDUPS_AR } from '@/components/marketing/copy/comparisons.ar';
import { landingAr } from '@/components/marketing/copy/landing.ar';
import { landingEn } from '@/components/marketing/copy/landing.en';
import { pricingAr } from '@/components/marketing/copy/pricing.ar';
import { pricingEn } from '@/components/marketing/copy/pricing.en';
import { comparisons, nibleafPricing, nibleafVsGitbook, nibleafVsMintlify, type PricingTable, roundups } from './comparison-data';
import { comparisonsAr, nibleafPricingAr, roundupsAr } from './comparison-data.ar';
import { marketingFaqs } from './marketing-faqs';
import { marketingLlmsFull } from './marketing-llms';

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
      ['Premium', '$125 per site/month + $12 per team member/month (billed annually)'],
      ['Ultimate', '$250 per site/month + $12 per team member/month (billed annually)'],
      ['Enterprise', 'Custom'],
    ]);
    expect(rows[0]?.includes).toContain('custom domain');
    expect(rows[1]?.includes).toContain('AI Assistant');
    expect(rows[2]?.includes).toContain('authenticated access');
    for (const copy of [serialized, JSON.stringify([...comparisonsAr, ...roundupsAr])]) {
      expect(copy).not.toMatch(/Essential|free Starter|Mintlify Starter is free|Starter في Mintlify مجانية|\$65\b|\$249 per site/i);
    }
  });

  it('says that restrictions set only in Mintlify’s dashboard do not carry over', () => {
    const lost = (pages: typeof roundups) =>
      pages.find(({ slug }) => slug === 'mintlify')?.migration?.rows.find(({ item }) => item === 'dashboardAccess');
    expect(lost(roundups)).toMatchObject({ outcome: 'lost', text: expect.stringMatching(/only in Mintlify’s dashboard.*before you publish/) });
    expect(lost(roundupsAr)).toMatchObject({ outcome: 'lost', text: expect.stringMatching(/لوحة تحكم Mintlify فقط.*قبل النشر/) });
  });

  it('names the omissions reported by the import in both languages', () => {
    for (const [pages, preview, hidden, count] of [
      [roundups, /preview/i, /conditional text.*left out.*hidden/i, /result.*how many/i],
      [roundupsAr, /المعاينة/, /يُستبعد النص المشروط.*مخفية/, /نتيجة الاستيراد عددها/],
    ] as const) {
      const row = (provider: string, item: string) =>
        pages.find(({ slug }) => slug === provider)?.migration?.rows.find((entry) => entry.item === item)?.text;
      expect(row('gitbook', 'covers')).toMatch(preview);
      expect(row('gitbook', 'conditions')).toMatch(hidden);
      expect(row('mintlify', 'redirects')).toMatch(count);
    }
  });

  it.each([
    { lang: 'en', pages: roundups },
    { lang: 'ar', pages: roundupsAr },
  ])('shows checked Scalar and Starlight facts and manual migration steps in $lang', ({ pages, lang }) => {
    const english = lang === 'en';
    for (const { alternatives, slug } of pages) {
      if (slug !== 'wikijs') {
        expect(alternatives.find(({ name }) => name === 'Scalar')?.facts).toMatchObject({
          editor: english ? 'Web editor, or Markdown and MDX files' : 'محرّر ويب أو ملفات Markdown وMDX',
          hosting: english ? 'Hosted, with self-hosting for the API reference' : 'مستضاف، ويمكنك استضافة مرجع API ذاتيًا',
          license: english ? 'MIT for the API reference and client' : 'ترخيص MIT لمرجع API وعميله',
          domains: english ? 'Included from Pro' : 'متاحة بدءًا من خطة Pro',
          price: english ? '$150/month, or $125/month billed yearly (Pro)' : '$150 شهريًا أو $125 شهريًا عند الدفع سنويًا (Pro)',
        });
      }
      expect(alternatives.find(({ name }) => name === 'Starlight')?.facts).toMatchObject({
        editor: english ? 'Any code editor' : 'أي محرّر شيفرة',
        git: english ? 'Files in your Git repository' : 'ملفات في مستودع Git الخاص بك',
        license: 'MIT',
      });
    }
    const readme = pages.find(({ slug }) => slug === 'readme')?.migration.source;
    expect(readme).toContain(lang === 'en' ? 'no ReadMe importer' : 'لا يوجد في Nibleaf مستورد خاص بـ ReadMe');
    expect(readme).toMatch(/Markdown.*GitBook.*GitHub/);
    expect(readme).toContain(english ? 'private repository' : 'مستودع خاص');
    expect(pages.find(({ slug }) => slug === 'readme')?.migration.rows).toContainEqual(
      expect.objectContaining({ outcome: 'lost', text: expect.stringMatching(/Markdown.*doc:limits/) }),
    );
    const redirects = pages.find(({ slug }) => slug === 'mintlify')?.migration.rows.find(({ item }) => item === 'redirects');
    expect(redirects?.outcome).toBe('lost');
    expect(redirects?.text).toContain(lang === 'en' ? 'Settings → Redirects' : 'الإعدادات ← إعادة التوجيه');
    expect(redirects?.text).toMatch(/old-guide.*guides\/setup/);
  });

  it.each([
    { lang: 'en', pages: roundups },
    { lang: 'ar', pages: roundupsAr },
  ])('checks Wiki.js metadata, sources and migration limits in $lang', ({ pages, lang }) => {
    const wiki = pages.find(({ slug }) => slug === 'wikijs');
    if (!wiki) throw new Error('Missing Wiki.js roundup');
    expect(wiki.metaTitle).toContain('2027');
    expect(wiki.metaTitle.length).toBeLessThanOrEqual(60);
    expect(wiki.metaDescription.length).toBeLessThanOrEqual(160);
    expect(wiki.alternatives.map(({ name }) => name)).toEqual(['Nibleaf', 'BookStack', 'MediaWiki', 'Docusaurus', 'Starlight']);
    for (const entry of wiki.alternatives) {
      for (const [field, value] of Object.entries(entry.facts)) {
        const source = entry.sources?.[field as keyof typeof entry.facts];
        expect(value).toBeTruthy();
        expect(source).toMatch(/^https:\/\//u);
      }
    }
    expect(wiki.alternatives[0]?.facts.license).toBe('AGPL-3.0');
    expect(wiki.alternatives[2]?.facts.license).toBe('GPL-2.0-or-later');
    expect(wiki.alternatives[2]?.facts.editor).toContain('VisualEditor');
    const { source, rows } = wiki.migration;
    expect(source).toContain(lang === 'en' ? 'copy of the repository' : 'نسخة من المستودع');
    expect(source).toContain('webhook');
    expect(wiki.faqs[0]?.a).toMatch(/SAML.*Git.*BookStack/u);
    expect(rows.find(({ item }) => item === 'pages')?.text).toContain(lang === 'en' ? 'Content path' : 'مسار المحتوى');
    expect(source).toContain(lang === 'en' ? 'no Wiki.js importer' : 'لا يوجد في Nibleaf مستورد خاص بـ Wiki.js');
    expect(source).toContain(lang === 'en' ? 'private repository' : 'مستودع خاص');
    expect(source).toMatch(/Git.*Markdown.*GitHub/u);
    expect(rows.find(({ item }) => item === 'pages')?.text).toMatch(/GitHub.*\.md.*\.mdx/u);
    const lost = rows.find(({ item }) => item === 'access');
    expect(lost?.outcome).toBe('lost');
    expect(lost?.text).toContain(lang === 'en' ? 'Images and attachments' : 'الصور والمرفقات');
    expect(lost?.text).toContain(lang === 'en' ? 'page history, tags, permissions and comments' : 'سجلّ الصفحات والوسوم والصلاحيات والتعليقات');
  });

  it('says any failed Mintlify import preserves the draft', () => {
    const answer = (pages: typeof comparisons) => pages.find(({ slug }) => slug === 'nibleaf-vs-mintlify')?.faqs[3]?.a;
    expect(answer(comparisons)).toContain('A larger import stops. If any Mintlify import fails, your draft stays as it was.');
    expect(answer(comparisonsAr)).toContain('يتوقف الاستيراد إذا تجاوز هذا الحدّ. وإذا فشل الاستيراد من Mintlify لأي سبب، تبقى مسودتك كما كانت.');
    expect(answer(comparisons)).not.toContain('skipped');
    expect(answer(comparisonsAr)).not.toContain('يُتجاوز');
  });

  it('states current Nibleaf capabilities with rollout and infrastructure boundaries', () => {
    expect(serialized).not.toMatch(/v0\.2\.0|next self-hosted release|read-only MCP|no tracker|instant publishing/i);
    expect(serialized).toContain('are available on Nibleaf Cloud and in self-hosted releases since v0.2.1.');
    expect(serialized).toContain('Qdrant for answers and selecting a connection');
    expect(serialized).toContain('optional ClickHouse when self-hosting');
    expect(serialized).toContain('publish only after a confirmed preview');
  });

  const englishDraft = 'AI assist can draft with the site’s AI connection or the server key.';
  const arabicDraft = 'يكتب مساعد الذكاء الاصطناعي المسودات عبر اتصال الموقع أو مفتاح الخادم.';
  it.each([
    ['English comparisons', serialized, englishDraft],
    ['Arabic comparisons', JSON.stringify([...comparisonsAr, ...roundupsAr]), arabicDraft],
    ['English pricing', JSON.stringify(pricingEn.included), englishDraft],
    ['Arabic pricing', JSON.stringify(pricingAr.included), arabicDraft],
    ['English FAQ', JSON.stringify(marketingFaqs), englishDraft],
    ['Arabic FAQ', JSON.stringify(pricingAr.faq), arabicDraft],
    ['English landing', JSON.stringify(landingEn.faq), englishDraft],
    ['Arabic landing', JSON.stringify(landingAr.faq), arabicDraft],
    ['AI discovery', marketingLlmsFull('https://nibleaf.com'), englishDraft],
  ])('states both draft sources in %s', (_, text, wording) => {
    expect(text).toContain(wording);
  });

  it('keeps obsolete key claims out of marketing copy and articles', () => {
    const sources = import.meta.glob<string>(
      ['../components/marketing/copy/*.ts', '../content/blog/*.mdx', './marketing-faqs.ts', './marketing-llms.ts', './comparison-data.ts'],
      { eager: true, query: '?raw', import: 'default' },
    );
    const directory = join(import.meta.dirname, '../../../../packages/i18n/messages');
    for (const file of readdirSync(directory).filter((name) => name.endsWith('.json'))) {
      const messages: Record<string, string> = JSON.parse(readFileSync(join(directory, file), 'utf8'));
      for (const [key, value] of Object.entries(messages)) {
        if (key.startsWith('marketing_')) sources[`${file}:${key}`] = value;
      }
    }
    for (const [file, text] of Object.entries(sources)) {
      expect(text, file).not.toMatch(
        /instance key|workspace(?:’s own)? (?:OpenAI|key)|مساعد الكتابة في المحرر المفتاح|مفتاح مساحة عملك|OpenRouter لمساحة العمل|المثيل|OpenRouter الخاصة بمساحة العمل/i,
      );
    }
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

const monthNames = /December|ديسمبر|January|يناير/gu;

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
      const wiki = english.slug === 'wikijs';
      expect(english.competitorPricing.asOf).toBe(wiki ? 'January 1, 2027' : 'December 29, 2026');
      expect(arabic).toBe(wiki ? '1 يناير 2027' : '29 ديسمبر 2026');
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
    for (const { slug, migration } of roundups) {
      const arabic = ROUNDUPS_AR[slug]?.migration;
      expect(Object.keys(arabic?.rows ?? {}).sort()).toEqual((migration?.rows.map(({ item }) => item) ?? []).sort());
      expect(Boolean(arabic?.redirect)).toBe(Boolean(migration?.redirect));
    }
    const tables = [nibleafPricing, ...[...comparisons, ...roundups].map(({ competitorPricing }) => competitorPricing)];
    expect(Object.keys(PRICING_AR).sort()).toEqual([...new Set(tables.map(({ productName }) => productName))].sort());
    for (const { productName, rows } of tables) {
      expect(Object.keys(PRICING_AR[productName]?.rows ?? {}).sort()).toEqual(rows.map(({ plan }) => plan).sort());
    }
  });
});
