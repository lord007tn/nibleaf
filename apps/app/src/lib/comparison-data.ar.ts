import { ALTERNATIVES_AR, COMPARISONS_AR, type MigrationText, PRICING_AR, ROUNDUPS_AR } from '@/components/marketing/copy/comparisons.ar';
import {
  type AlternativesRoundup,
  type Comparison,
  comparisons,
  type FeatureCell,
  type Migration,
  nibleafPricing,
  type PricingTable,
  roundups,
} from '@/lib/comparison-data';
import { checkedOn } from '@/lib/comparison-facts';

/**
 * The Arabic comparisons: each English object from comparison-data.ts with its
 * sentences replaced by the Arabic ones. Rows and their order, plan names,
 * source links and yes/no values stay the English page's own, so the two
 * languages can't disagree on them. A row without Arabic wording throws, and
 * comparison-data.test.ts loads every page.
 */

const wording = <Text>(texts: Record<string, Text>, key: string): Text => {
  const text = texts[key];
  if (!text) throw new Error(`"${key}" has no Arabic wording in copy/comparisons.ar.ts`);
  return text;
};

const arabicPath = (path: string) => `/ar${path}`;

const arabicPricing = (table: PricingTable): PricingTable => {
  const text = wording(PRICING_AR, table.productName);
  return {
    ...table,
    sourceUrl: text.sourceUrl ?? table.sourceUrl,
    sourceLabel: text.sourceLabel ?? table.sourceLabel,
    asOf: checkedOn('ar'),
    rows: table.rows.map((row) => ({ plan: row.plan, ...wording(text.rows, row.plan) })),
    note: text.note,
  };
};

const arabicCell = (cell: FeatureCell, note: string | undefined): FeatureCell => ({ value: cell.value, note });

const arabicComparison = (english: Comparison): Comparison => {
  const { features, ...text } = wording(COMPARISONS_AR, english.slug);
  return {
    ...english,
    ...text,
    path: arabicPath(english.path),
    breadcrumbName: text.heading,
    competitorPricing: arabicPricing(english.competitorPricing),
    features: english.features.map((row) => {
      const { feature, nibleaf, competitor } = wording(features, row.feature);
      return { feature, nibleaf: arabicCell(row.nibleaf, nibleaf), competitor: arabicCell(row.competitor, competitor) };
    }),
  };
};

const arabicMigration = (english: Migration | undefined, text: MigrationText | undefined): Migration | undefined => {
  if (!english) return undefined;
  if (!text) throw new Error('An import has no Arabic wording in copy/comparisons.ar.ts');
  return {
    source: text.source,
    rows: english.rows.map((row) => ({ ...row, text: wording(text.rows, row.item) })),
    ...(english.redirect ? { redirect: { ...english.redirect, text: wording({ redirect: text.redirect ?? '' }, 'redirect') } } : {}),
  };
};

const arabicRoundup = (english: AlternativesRoundup): AlternativesRoundup => {
  const text = wording(ROUNDUPS_AR, english.slug);
  return {
    ...english,
    ...text,
    path: arabicPath(english.path),
    breadcrumbName: text.heading,
    migration: arabicMigration(english.migration, text.migration),
    competitorPricing: arabicPricing(english.competitorPricing),
    alternatives: english.alternatives.map((entry) => ({
      ...entry,
      url: entry.isNibleaf ? '/ar' : entry.url,
      ...wording(ALTERNATIVES_AR, entry.name),
    })),
  };
};

export const comparisonsAr = comparisons.map(arabicComparison);
export const roundupsAr = roundups.map(arabicRoundup);
export const nibleafPricingAr = arabicPricing(nibleafPricing);
