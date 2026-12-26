import { Button } from '@nibleaf/design-system/components/ui/button';
import { useT } from '@nibleaf/i18n/react';
import type { PageTranslationStatus } from '@nibleaf/shared/translation-freshness';
import { TriangleAlert } from 'lucide-react';
import { isolate } from '@/lib/bidi';

/**
 * The line under a translated page that needs a review: its source page
 * changed, or it was never reviewed. The second is not a problem, so it is
 * quiet, and only people who can review the page see it. Nothing shows while
 * the status loads or if it fails: a failed check must not interrupt writing.
 * It belongs below the scrolling text, where its late arrival moves nothing.
 */
export function TranslationStatusBar({
  translation,
  canReview,
  onReview,
}: {
  translation: PageTranslationStatus | undefined;
  canReview: boolean;
  onReview: () => void;
}) {
  const t = useT();
  if (!translation?.source) return null;
  const language = isolate(translation.source.label);
  if (translation.state === 'outdated') {
    return (
      <div
        className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-warning/30 border-t bg-warning/10 px-4 py-2 text-sm"
        data-testid="translation-status-bar"
        role="status"
      >
        <TriangleAlert aria-hidden className="size-4 shrink-0 text-warning" />
        <span className="min-w-0 flex-1 basis-48">{t('editor.translation.outdatedBar', { language })}</span>
        <Button className="min-h-11 sm:min-h-0" onClick={onReview} size="sm" variant="outline">
          {t('editor.translation.seeChanges')}
        </Button>
      </div>
    );
  }
  if (translation.state === 'unreviewed' && canReview) {
    return (
      <div
        className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-border border-t px-4 py-2 text-muted-foreground text-sm"
        data-testid="translation-status-bar"
      >
        <span className="min-w-0 flex-1 basis-48">{t('editor.translation.unreviewedBar', { language })}</span>
        <Button className="min-h-11 sm:min-h-0" onClick={onReview} size="sm" variant="ghost">
          {t('editor.translation.review')}
        </Button>
      </div>
    );
  }
  return null;
}
