import { MarketingShell } from '@/components/cloud-marketing';
import { AlternativesView, type AlternativesViewProps, ComparisonView, type ComparisonViewProps } from './comparison-view';
import { comparisonPageEn } from './copy/comparison-page.en';

type PageProps<View> = Omit<View, 'copy' | 'lang'> & { stars?: number };

/** `/compare/*`: the comparison view with the English copy. */
export function ComparePage({ stars = 0, ...view }: PageProps<ComparisonViewProps>) {
  return (
    <MarketingShell stars={stars}>
      <ComparisonView {...view} copy={comparisonPageEn} lang="en" />
    </MarketingShell>
  );
}

/** `/alternatives/*`: the alternatives view with the English copy. */
export function AlternativesPage({ stars = 0, ...view }: PageProps<AlternativesViewProps>) {
  return (
    <MarketingShell stars={stars}>
      <AlternativesView {...view} copy={comparisonPageEn} lang="en" />
    </MarketingShell>
  );
}
