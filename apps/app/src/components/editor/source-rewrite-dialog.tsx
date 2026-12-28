import { Button } from '@nibleaf/design-system/components/ui/button';
import { CopyButton } from '@nibleaf/design-system/components/ui/copy-button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@nibleaf/design-system/components/ui/dialog';
import { useT } from '@nibleaf/i18n/react';
import { diffPageLines } from '@nibleaf/shared/page-history';
import { useState } from 'react';
import type { RewrittenPart } from './source-splice';

/** Parts shown before "Show more". */
const FIRST_PARTS = 5;

/** The original and saved Markdown of the blocks a save changed without an edit to them. */
export default function SourceRewriteDialog({
  parts,
  onClose,
  onKeep,
  onOpenHistory,
  onEditSource,
}: {
  parts: readonly RewrittenPart[];
  onClose: () => void;
  onKeep: () => void;
  onOpenHistory?: () => void;
  onEditSource: () => void;
}) {
  const t = useT();
  const [all, setAll] = useState(false);
  const shown = all ? parts : parts.slice(0, FIRST_PARTS);
  return (
    <Dialog onOpenChange={(open) => (open ? undefined : onClose())} open>
      <DialogContent className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t('editor.sourceRewrite.title')}</DialogTitle>
        </DialogHeader>
        <section
          aria-label={t('editor.sourceRewrite.title')}
          className="-mx-6 min-h-0 space-y-6 overflow-y-auto px-6 outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable by keyboard (WCAG 2.1.1, axe scrollable-region-focusable).
          tabIndex={0}
        >
          {shown.map((part, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the parts are fixed while the dialog is open, in page order
            <div className="space-y-1" key={index}>
              <PartDiff part={part} />
              <CopyButton
                copiedLabel={t('editor.sourceRewrite.copied')}
                failedLabel={t('settings.apiKeys.copyFailed')}
                label={t('editor.sourceRewrite.copy')}
                value={part.before}
              >
                {t('editor.sourceRewrite.copy')}
              </CopyButton>
            </div>
          ))}
          {shown.length < parts.length ? (
            <Button onClick={() => setAll(true)} variant="outline">
              {t('editor.sourceRewrite.more')}
            </Button>
          ) : null}
        </section>
        <DialogFooter>
          {onOpenHistory ? (
            <Button onClick={onOpenHistory} variant="ghost">
              {t('editor.history.title')}
            </Button>
          ) : null}
          <Button onClick={onEditSource} variant="outline">
            {t('editor.editSource')}
          </Button>
          <Button onClick={onKeep}>{t('editor.sourceRewrite.keep')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Markdown source reads left to right in every language; each line keeps its own direction, as in History.
 *  A part too large to compare shows nothing: its original can still be copied. */
function PartDiff({ part: { before, after } }: { part: RewrittenPart }) {
  const t = useT();
  const diff = diffPageLines(before, after);
  if (diff.status === 'too-large') return null;
  // A part the save left out has no saved lines, not an empty one.
  const lines = after === '' ? diff.lines.filter(({ kind }) => kind !== 'added') : diff.lines;
  return (
    <div className="overflow-x-auto whitespace-pre rounded-lg bg-muted/40 py-2 font-mono text-xs leading-6" dir="ltr">
      {lines.map((line, index) => (
        // biome-ignore lint/a11y/useSemanticElements: diff text groups are not form fieldsets
        <div
          aria-label={line.kind === 'same' ? undefined : t(line.kind === 'added' ? 'editor.history.added' : 'editor.history.removed')}
          className={line.kind === 'added' ? 'bg-emerald-500/10 px-3' : line.kind === 'removed' ? 'bg-red-500/10 px-3' : 'px-3 text-muted-foreground'}
          // biome-ignore lint/suspicious/noArrayIndexKey: diff lines have positional identity
          key={index}
          role="group"
        >
          {/* An Arabic page sets its font on every element (globals.css), so the font is on these too. */}
          <span aria-hidden className="font-mono">
            {line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '− ' : '  '}
          </span>
          <bdi className="font-mono">{line.text || ' '}</bdi>
        </div>
      ))}
    </div>
  );
}
