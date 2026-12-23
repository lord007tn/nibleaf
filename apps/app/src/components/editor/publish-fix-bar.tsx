import { Button } from '@nibleaf/design-system/components/ui/button';
import { useLocale, useT } from '@nibleaf/i18n/react';
import { type MarkdownParseOverflow, markdownParseBudget } from '@nibleaf/shared/page-limits';
import { isLocatablePublishCheck, type PublishCheckCode } from '@nibleaf/shared/publish-check-codes';
import type { Editor } from '@tiptap/core';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import { ChevronLeft, ChevronRight, TriangleAlert, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { markdownLimitMessage } from '@/lib/markdown-limit-message';
import { editorIn, prefersReducedMotion } from './editor-sections';
import { setFixHighlight } from './extensions/fix-highlight';
import { requestLinkField } from './extensions/selection-shortcuts';
import { FIX_EXPLANATIONS, FIX_LABELS, type FixMatch, findFixMatches, loadFixCounter, pageLevelFixTarget } from './publish-fix';

/** A publish check's Fix the editor arrived with (`?fix=<code>&fixTarget=<evidence>`). */
export interface PublishFixArrival {
  code: PublishCheckCode;
  /** The evidence as written in the page; null for a page-level check or a shortened one. */
  target: string | null;
  /** The page (or group) the check is about. */
  pageId: string;
}

/** How long (in frames) arrival waits for the page's content to reach the editor. */
const ARRIVAL_WAIT_FRAMES = 120;

type BarState =
  /** Looking for the page's content: nothing is announced yet. */
  | { phase: 'pending' }
  /** On place `index` of the `placed` ones the editor found, of the check's `total`; `inside` when it is in a block kept as written. */
  | { phase: 'found'; index: number; total: number; placed: number; inside: boolean }
  /** The check finds `total`, none of which the editor can show. */
  | { phase: 'unplaced'; total: number }
  /** The evidence isn't on the page (any more): most likely already fixed. */
  | { phase: 'notFound' }
  /** A page-level check, or one whose evidence couldn't be sent: the bar explains. */
  | { phase: 'page' }
  /** The page's first Markdown parse-limit overflow, read from its current Markdown. */
  | { phase: 'limit'; overflow: MarkdownParseOverflow };

/**
 * Go to match `index`: mark every match, scroll it into view, and select it
 * and focus the editor. A finding inside a block kept as written is only marked
 * and scrolled to: selecting the block would take its other content with it
 * (Delete would remove the whole component), so the writer's own selection and
 * focus stay where they were. Selection and decorations only, never an edit.
 */
function goToMatch(editor: Editor, matches: FixMatch[], index: number, openLink: boolean, reveal: (element: Element | null) => void): void {
  const match = matches[index];
  if (!match) return;
  const { view } = editor;
  const { doc } = view.state;
  if (match.inside) {
    view.dispatch(setFixHighlight(view.state.tr, matches, index));
    const block = view.nodeDOM(match.from);
    reveal(block instanceof Element ? block : null);
    return;
  }
  const node = match.node ? doc.nodeAt(match.from) : null;
  const selection =
    node && NodeSelection.isSelectable(node)
      ? NodeSelection.create(doc, match.from)
      : TextSelection.between(doc.resolve(match.from), doc.resolve(match.to));
  view.focus();
  let tr = setFixHighlight(view.state.tr.setSelection(selection), matches, index);
  // A link opens the link field, ready to pick the page it should lead to.
  if (openLink && !match.node && editor.isEditable) tr = requestLinkField(tr);
  view.dispatch(tr);
  const at = match.node ? view.nodeDOM(match.from) : view.domAtPos(match.from).node;
  const element = at instanceof Element ? at : (at?.parentElement ?? null);
  reveal(element);
  // A component's link (a Card's `href`) is edited in its own address field.
  const address = openLink && match.node && editor.isEditable ? element?.querySelector<HTMLInputElement>('input[data-attribute="href"]') : null;
  if (address) {
    address.focus({ preventScroll: true });
    address.select();
  }
}

/** Room left above a landed place, between it and the top of the scrolling area (just under the bar), so it never sits against the bar's edge. */
const REVEAL_GAP = 16;

/**
 * Scroll `element` near the top of the page's scrolling area, `offset` below
 * its top edge: the place is fully visible, clear of the bar, with the space
 * below it for the link field that opens under a link. The editor's DOM is
 * never touched (ProseMirror watches it), only the scroller's position.
 */
function revealIn(scroller: HTMLElement | null, element: Element | null, offset: number): void {
  if (!(scroller && element)) return;
  const top = element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - offset;
  scroller.scrollTo?.({ top: Math.max(0, Math.round(top)), behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
}

/** The page's Markdown source in the canvas (Edit as Markdown), once it is open. */
const sourceIn = (container: HTMLElement | null) => container?.querySelector<HTMLTextAreaElement>('textarea:not([data-page-title])') ?? null;

/** Select line `line` (from 1) of the Markdown source, caret at its start, and scroll it a third of the way down. Selection only, never an edit. */
function revealSourceLine(source: HTMLTextAreaElement, line: number): void {
  const { value } = source;
  let start = 0;
  for (let at = 1; at < line && start < value.length; at++) {
    const next = value.indexOf('\n', start);
    start = next === -1 ? value.length : next + 1;
  }
  const end = value.indexOf('\n', start);
  source.focus({ preventScroll: true });
  source.setSelectionRange(start, end === -1 ? value.length : end, 'backward');
  const height = Number.parseFloat(getComputedStyle(source).lineHeight) || 24;
  source.scrollTop = Math.max(0, Math.round((line - 1) * height - source.clientHeight / 3));
  source.scrollLeft = 0;
}

const clearHighlight = (editor: Editor | null) => {
  if (editor && !editor.isDestroyed) editor.view.dispatch(setFixHighlight(editor.state.tr, [], -1));
};

/**
 * The check's count for the page as it is now, and where the editor places
 * those findings (never more places than the check counts). Without the check's
 * reading (it failed to load), the places found are the count.
 */
async function locate(editor: Editor, code: PublishCheckCode, target: string, markdown: string): Promise<{ total: number; matches: FixMatch[] }> {
  const counter = await loadFixCounter(code, target);
  const placed = findFixMatches(editor.state.doc, code, target, counter ?? undefined);
  const total = counter ? counter(markdown) : placed.length;
  return { total, matches: placed.slice(0, total) };
}

/**
 * The bar above the canvas after a publish check's Fix (P1-ED-002): it names
 * the problem and its evidence, counts the places it was found ("1 of 3"),
 * moves between them (Previous, Next), and leads back to the publish sheet.
 *
 * On arrival a problem found by its evidence is selected, marked and scrolled
 * to (a link also opens its link field); one inside a block kept as written
 * is marked and scrolled to, with Edit as Markdown offered to fix it; a
 * page-level one focuses its field:
 * the title, the body, or the address in Page settings. Nothing found is said
 * plainly, never as an error. Arriving changes no content and saves nothing:
 * selection, focus and decorations only. `onHandled` runs once arrival is
 * done, so the route can drop the Fix from its address.
 *
 * Keyboard: the bar comes before the canvas in the tab order; Escape closes
 * it. Its text is announced politely as it changes.
 */
export function PublishFixBar({
  arrival,
  group,
  canvas,
  markdown,
  onEditSource,
  onFocusTitle,
  onOpenSettings,
  onHandled,
  onBackToPublish,
  onDismiss,
}: {
  arrival: PublishFixArrival;
  /** The check is about a group (no title field or body in the canvas). */
  group: boolean;
  /** The element holding the page's editor. */
  canvas: () => HTMLElement | null;
  /** The page's current Markdown (what is saved and published), for the check's count. */
  markdown: () => string;
  /** Open the page's Markdown source, where a block the visual editor keeps as written can be changed. Absent for Viewers. */
  onEditSource?: () => void;
  onFocusTitle: () => void;
  /** Open Page settings with `field` focused. */
  onOpenSettings: (field: 'title' | 'slug') => void;
  onHandled: () => void;
  onBackToPublish: () => void;
  onDismiss: () => void;
}) {
  const t = useT();
  const { locale } = useLocale();
  const { code, target } = arrival;
  const [state, setState] = useState<BarState>({ phase: 'pending' });
  const barRef = useRef<HTMLElement>(null);
  const indexRef = useRef(0);
  // The latest callbacks, so arrival runs once per bar, whatever the route re-renders.
  const callbacks = useRef({ canvas, markdown, onEditSource, onFocusTitle, onOpenSettings, onHandled, onDismiss });
  useEffect(() => {
    callbacks.current = { canvas, markdown, onEditSource, onFocusTitle, onOpenSettings, onHandled, onDismiss };
  });
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // A landed place scrolls into the page's scrolling area (the rich text document, or the canvas), a gap below its top.
  // The bar sits above that area, never over it, so its own height is not part of the offset (#668).
  const reveal = useCallback((element: Element | null) => {
    const root = callbacks.current.canvas();
    const scroller = root?.querySelector<HTMLElement>('.pl-document-scroll') ?? root;
    revealIn(scroller, element, REVEAL_GAP);
  }, []);

  /** Show place `index` of `matches`, of the check's `total`; or say none is on the page, or none can be shown. */
  const show = useCallback(
    (editor: Editor, total: number, matches: FixMatch[], index: number, openLink: boolean) => {
      if (total === 0 || matches.length === 0) {
        clearHighlight(editor);
        setState(total === 0 ? { phase: 'notFound' } : { phase: 'unplaced', total });
        return;
      }
      indexRef.current = index;
      goToMatch(editor, matches, index, openLink, reveal);
      setState({ phase: 'found', index, total, placed: matches.length, inside: matches[index]?.inside === true });
    },
    [reveal],
  );
  // On arrival at a finding inside a block kept as written, focus goes to the way to fix it (Edit as Markdown), not into the page.
  const focusEditSource = useRef(false);
  const editSourceRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!focusEditSource.current || state.phase === 'pending') return;
    focusEditSource.current = false;
    // Without the button (the place is in the page's own text) there is nothing to focus here.
    if (state.phase === 'unplaced' || (state.phase === 'found' && state.inside)) editSourceRef.current?.focus();
  }, [state]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: arrival runs once, when the bar mounts for its page.
  useEffect(() => {
    const { onHandled: handled } = callbacks.current;
    let frame = 0;
    let frames = 0;
    const whenEditor = (then: (editor: Editor | null) => void) => {
      const look = () => {
        const editor = editorIn(callbacks.current.canvas());
        if (editor || frames++ >= ARRIVAL_WAIT_FRAMES) then(editor);
        else frame = requestAnimationFrame(look);
      };
      look();
    };
    let cancelled = false;
    if (isLocatablePublishCheck(code) && target) {
      whenEditor((editor) => {
        if (!editor) {
          setState({ phase: 'notFound' });
          handled();
          return;
        }
        void locate(editor, code, target, callbacks.current.markdown()).then(({ total, matches }) => {
          if (cancelled || editor.isDestroyed) return;
          focusEditSource.current = true;
          show(editor, total, matches, 0, code === 'broken-internal-link');
          handled();
        });
      });
      return () => {
        cancelled = true;
        cancelAnimationFrame(frame);
      };
    }
    if (code === 'markdown-parse-limit') {
      // The check's own reading of the page as it is now: the line may have moved, or been fixed.
      const overflow = markdownParseBudget(callbacks.current.markdown()).overflow;
      if (!overflow) {
        setState({ phase: 'notFound' });
        handled();
        return;
      }
      setState({ phase: 'limit', overflow });
      if (group) {
        handled();
        return;
      }
      // The line is in the page's Markdown, so it opens there (Edit as Markdown) at that line.
      const edit = callbacks.current.onEditSource;
      if (overflow.line > 0 && edit) {
        edit();
        const look = () => {
          const source = sourceIn(callbacks.current.canvas());
          if (source) {
            revealSourceLine(source, overflow.line);
            handled();
          } else if (frames++ >= ARRIVAL_WAIT_FRAMES) handled();
          else frame = requestAnimationFrame(look);
        };
        look();
        return () => cancelAnimationFrame(frame);
      }
      whenEditor((editor) => {
        editor?.commands.focus('start');
        handled();
      });
      return () => cancelAnimationFrame(frame);
    }
    setState({ phase: 'page' });
    const field = pageLevelFixTarget(code);
    if (field === 'title') {
      if (group) callbacks.current.onOpenSettings('title');
      else callbacks.current.onFocusTitle();
    } else if (field === 'address') callbacks.current.onOpenSettings('slug');
    else if (field === 'body' && !group) {
      whenEditor((editor) => {
        editor?.commands.focus('start');
        handled();
      });
      return () => cancelAnimationFrame(frame);
    }
    handled();
    return () => cancelAnimationFrame(frame);
  }, []);

  // Previous and Next read the page again: a place the writer has fixed drops out, and the count follows the check.
  const step = useCallback(
    (by: 1 | -1) => {
      const editor = editorIn(callbacks.current.canvas());
      if (!(target && editor)) return;
      void locate(editor, code, target, callbacks.current.markdown()).then(({ total, matches }) => {
        if (!mounted.current || editor.isDestroyed) return;
        show(editor, total, matches, matches.length ? (indexRef.current + by + matches.length) % matches.length : 0, false);
      });
    },
    [code, target, show],
  );

  const dismiss = useCallback(() => {
    const editor = editorIn(callbacks.current.canvas());
    clearHighlight(editor);
    // Closing from the bar returns to the page, not to the top of the document.
    if (barRef.current?.contains(document.activeElement)) editor?.view.focus();
    callbacks.current.onDismiss();
  }, []);

  // Escape closes the bar, unless it belongs to something open over the page (a menu, the link field, a dialog).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      const element = event.target instanceof Element ? event.target : null;
      if (element?.closest('[role="dialog"], [role="menu"], [role="listbox"], [data-editor-bubble-menu]')) return;
      dismiss();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dismiss]);

  // Edit as Markdown; from a parse-limit overflow, at its line again.
  const openSource = (current: BarState) => {
    onEditSource?.();
    if (current.phase !== 'limit') return;
    requestAnimationFrame(() => {
      const source = sourceIn(callbacks.current.canvas());
      if (source) revealSourceLine(source, current.overflow.line);
    });
  };

  const explanation = FIX_EXPLANATIONS[code];
  const evidence = state.phase === 'pending' ? null : target;
  return (
    <section
      ref={barRef}
      aria-label={t('editor.fix.region')}
      className="@container/fix flex flex-wrap items-center gap-x-3 gap-y-1.5 border-amber-500/35 border-b bg-amber-500/10 px-4 py-2 text-sm"
      data-publish-fix={code}
    >
      <TriangleAlert aria-hidden className="size-4 shrink-0 text-amber-700 dark:text-amber-300" />
      {/* Filled once arrival is done, so the change is announced. */}
      {/* At least 16rem wide: on a narrow canvas it takes the row and the buttons wrap under it; on a wide one all of it fits on one row. */}
      <p aria-atomic="true" aria-live="polite" className="min-w-0 flex-1 basis-64 text-foreground leading-snug" data-testid="publish-fix-status">
        {state.phase === 'pending' ? null : (
          <>
            <span className="font-medium">{t(FIX_LABELS[code])}</span>
            {evidence ? (
              <>
                {' '}
                {/* One line, cut with an ellipsis, never broken per character; the full value stays in the text and in `title`. An address reads left to right in every interface. */}
                <bdi
                  className="inline-block max-w-full truncate rounded bg-background/70 px-1 py-0.5 align-bottom font-mono text-[12.5px]"
                  data-testid="publish-fix-evidence"
                  dir="ltr"
                  title={evidence}
                >
                  {evidence}
                </bdi>
              </>
            ) : null}
            {state.phase === 'found' ? <span> · {t('editor.fix.count', { current: state.index + 1, total: state.total })}</span> : null}
            {state.phase === 'found' && state.inside ? <span className="text-muted-foreground"> · {t('editor.fix.insideBlock')}</span> : null}
            {(state.phase === 'found' && state.placed < state.total) || state.phase === 'unplaced' ? (
              <span className="text-muted-foreground">
                {' '}
                · {t('editor.fix.placed', { placed: state.phase === 'found' ? state.placed : 0, total: state.total })}
              </span>
            ) : null}
            {state.phase === 'notFound' ? <span className="text-muted-foreground"> · {t('editor.fix.notFound')}</span> : null}
            {state.phase === 'limit' ? <span> · {markdownLimitMessage(t, locale, state.overflow)}</span> : null}
            {state.phase === 'page' ? (
              <span className="text-muted-foreground"> · {explanation ? t(explanation) : t('editor.fix.findOnPage')}</span>
            ) : null}
          </>
        )}
      </p>
      <div className="ms-auto flex max-w-full flex-wrap items-center justify-end gap-1" data-testid="publish-fix-actions">
        {/* On a narrow bar (under 36rem, a phone) the buttons stay on one row (#668): Edit as Markdown shows its short
            name, and Previous and Next their arrows. The full names are what assistive technology reads, at every width. */}
        {((state.phase === 'found' && state.inside) ||
          (state.phase === 'limit' && state.overflow.line > 0) ||
          // A name in a component's attribute can only be changed there.
          (state.phase === 'unplaced' && code === 'api-mention')) &&
        onEditSource ? (
          <Button ref={editSourceRef} className="cursor-pointer" onClick={() => openSource(state)} size="sm" variant="secondary">
            <span aria-hidden className="@xl/fix:hidden" data-testid="publish-fix-short">
              {t('editor.mode.markdown')}
            </span>
            <span className="sr-only @xl/fix:not-sr-only">{t('editor.editSource')}</span>
          </Button>
        ) : null}
        {state.phase === 'found' ? (
          <>
            <Button className="cursor-pointer @max-xl/fix:px-2" onClick={() => step(-1)} size="sm" title={t('editor.fix.previous')} variant="outline">
              <ChevronLeft aria-hidden className="size-4 @xl/fix:hidden rtl:rotate-180" data-testid="publish-fix-short" />
              <span className="sr-only @xl/fix:not-sr-only">{t('editor.fix.previous')}</span>
            </Button>
            <Button className="cursor-pointer @max-xl/fix:px-2" onClick={() => step(1)} size="sm" title={t('editor.fix.next')} variant="outline">
              <ChevronRight aria-hidden className="size-4 @xl/fix:hidden rtl:rotate-180" data-testid="publish-fix-short" />
              <span className="sr-only @xl/fix:not-sr-only">{t('editor.fix.next')}</span>
            </Button>
          </>
        ) : null}
        <Button className="cursor-pointer" onClick={onBackToPublish} size="sm" variant="ghost">
          {t('editor.fix.back')}
        </Button>
        <Button
          aria-label={t('editor.fix.dismiss')}
          className="cursor-pointer"
          onClick={dismiss}
          size="icon-sm"
          title={t('editor.fix.dismiss')}
          variant="ghost"
        >
          <X aria-hidden className="size-4" />
        </Button>
      </div>
    </section>
  );
}
