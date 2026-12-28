import { ArabicShell } from './arabic-shell';
import { AlternativesView, type AlternativesViewProps, ComparisonView, type ComparisonViewProps } from './comparison-view';
import { comparisonPageAr } from './copy/comparison-page.ar';

type PageProps<View> = Omit<View, 'copy' | 'lang'> & { stars?: number };

/** `/ar/compare/*`: the comparison view with the Arabic copy, in the Arabic shell. The language switch opens the English page. */
export function ArabicComparePage({ stars = 0, ...view }: PageProps<ComparisonViewProps>) {
  return (
    <ArabicShell englishHref={`/compare/${view.data.slug}`} stars={stars}>
      <ComparisonView {...view} copy={comparisonPageAr} lang="ar" />
    </ArabicShell>
  );
}

/** `/ar/alternatives/*`: the alternatives view with the Arabic copy, in the Arabic shell. */
export function ArabicAlternativesPage({ stars = 0, ...view }: PageProps<AlternativesViewProps>) {
  return (
    <ArabicShell englishHref={`/alternatives/${view.data.slug}`} stars={stars}>
      <AlternativesView {...view} copy={comparisonPageAr} lang="ar" />
    </ArabicShell>
  );
}
