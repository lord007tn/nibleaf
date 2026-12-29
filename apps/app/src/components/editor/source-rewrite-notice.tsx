import { Button } from '@nibleaf/design-system/components/ui/button';
import { useT } from '@nibleaf/i18n/react';
import { X } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import type { RewrittenPart } from './source-splice';

const SourceRewriteDialog = lazy(() => import('./source-rewrite-dialog'));

/**
 * Says that a save changed Markdown the writer did not edit, when its source could not be
 * kept (source-splice.ts). It floats over the end of the canvas, so the page never moves
 * when it comes and goes, and nothing waits for it: the save has already happened. Render it
 * right after the canvas: it is placed from there, so a bar under the text stays visible.
 * Key it by page: closing it, or "Keep changes", hides it until the page is opened again.
 */
export function SourceRewriteNotice({
  parts,
  onOpenHistory,
  onEditSource,
  onDismiss,
}: {
  parts: readonly RewrittenPart[];
  /** Without it, the review does not offer the page's history. */
  onOpenHistory?: () => void;
  onEditSource: () => void;
  /** The writer closed the notice, or kept the changes. */
  onDismiss?: () => void;
}) {
  const t = useT();
  const [dismissed, setDismissed] = useState(false);
  // What was changed when the review was opened: a save while it is open must not swap it.
  const [reviewed, setReviewed] = useState<readonly RewrittenPart[] | null>(null);
  const close = () => setReviewed(null);
  const dismiss = () => {
    setDismissed(true);
    onDismiss?.();
  };
  return (
    <>
      {/* In the page from the start, so screen readers announce the notice when it fills. */}
      <div className="relative">
        <div className="pointer-events-none absolute inset-x-0 bottom-12 z-20 flex justify-center px-4" role="status">
          {parts.length > 0 && !dismissed ? (
            <div className="pointer-events-auto flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border bg-popover px-4 py-2 text-popover-foreground text-sm shadow-md">
              <p className="min-w-0">{t('editor.sourceRewrite.banner')}</p>
              <div className="flex items-center gap-1">
                <Button onClick={() => setReviewed(parts)} size="sm" variant="outline">
                  {t('editor.conflict.review')}
                </Button>
                <Button aria-label={t('editor.fix.dismiss')} onClick={dismiss} size="icon-sm" title={t('editor.fix.dismiss')} variant="ghost">
                  <X aria-hidden className="size-4" />
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </div>
      {reviewed ? (
        <Suspense fallback={null}>
          <SourceRewriteDialog
            onClose={close}
            onEditSource={() => {
              close();
              onEditSource();
            }}
            onKeep={() => {
              close();
              dismiss();
            }}
            onOpenHistory={
              onOpenHistory &&
              (() => {
                close();
                onOpenHistory();
              })
            }
            parts={reviewed}
          />
        </Suspense>
      ) : null}
    </>
  );
}
