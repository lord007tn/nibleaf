import { Button } from '@nibleaf/design-system/components/ui/button';
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from '@nibleaf/design-system/components/ui/command';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@nibleaf/design-system/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@nibleaf/design-system/components/ui/select';
import { SkeletonListRow } from '@nibleaf/design-system/components/ui/skeleton';
import { Switch } from '@nibleaf/design-system/components/ui/switch';
import { cn } from '@nibleaf/design-system/lib/utils';
import { siteSearchT } from '@nibleaf/i18n/site-search';
import { useDebouncedValue } from '@tanstack/react-pacer';
import { useRouter } from '@tanstack/react-router';
import { AlertCircle, Clock, CornerDownLeft, FileText, Hash, Languages, Loader2, RotateCcw, Search, SearchX, Sparkles } from 'lucide-react';
import {
  type CSSProperties,
  Fragment,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { hasIcon, PageIcon } from '@/components/site/page-icon';
import { Highlight } from '@/components/site/site-search-highlight';
import { takeSearchKeystrokes } from '@/components/site/site-search-keystrokes';
import { useSlashShortcut, writeSlashShortcut } from '@/components/site/site-search-shortcut';
import { useVisualViewport } from '@/components/site/use-visual-viewport';
import { capSearchQueryEdit, exceedsSearchQueryLimit, SEARCH_QUERY_MAX_LENGTH, truncateSearchQuery } from '@/functions/site-search-input';
import { useSiteSearch } from '@/hooks/api/site-search';
import type { SiteSearchHit } from '@/hooks/api/types';
import { LANGUAGE_CATALOG } from '@/lib/languages';
import { focusDestinationOfNextNavigation } from '@/lib/site-link-navigation';
import { siteHref, siteLanguageParam } from '@/lib/site-paths';
import { readerLanguageFirst } from '@/lib/site-search-rank';
import { readSiteStorage, writeSiteStorage } from '@/lib/site-storage';
import { resolveReaderDirection } from '@/lib/text-direction';
import { useSiteAnalytics } from '@/providers/site-analytics-provider';

const RECENT_LIMIT = 5;
const recentKey = (projectId: string) => `nibleaf:site-search:recent:${projectId}`;

const readRecent = (projectId: string): string[] => {
  try {
    const parsed: unknown = JSON.parse(readSiteStorage('localStorage', recentKey(projectId)) ?? '[]');
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string' && item.trim() !== '').slice(0, RECENT_LIMIT)
      : [];
  } catch {
    return [];
  }
};

/** A page the reader can jump to before typing (the first pages of the sidebar). */
export interface SiteSearchSuggestion {
  title: string;
  path: string;
  icon?: string | null;
  /** API-reference pages belong to no docs version, so their link carries none. */
  versionIndependent?: boolean;
}

/** A sentence around the reader's query, with the query bidi-isolated: an
 *  English query in the Arabic interface (or the reverse) keeps its own
 *  punctuation and the sentence's quotes stay in place. */
const QUERY_SLOT = '\uE000';
export function withIsolatedQuery(message: (query: string) => string, query: string): ReactNode {
  const [before = '', after = ''] = message(QUERY_SLOT).split(QUERY_SLOT);
  return (
    <>
      {before}
      <bdi>{query}</bdi>
      {after}
    </>
  );
}

/** Keyboard key chip. Keys read left-to-right even inside an RTL dialog. */
function Key({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      dir="ltr"
      className={cn(
        'inline-flex h-5 min-w-5 items-center justify-center rounded border border-border bg-background px-1 font-medium font-sans text-[11px] text-muted-foreground shadow-[0_1px_0] shadow-border',
        className,
      )}
    >
      {children}
    </kbd>
  );
}

/** Shown on the highlighted row so keyboard users see what Enter does. */
function EnterHint() {
  return (
    <span aria-hidden className="ms-auto hidden shrink-0 self-center group-data-[selected=true]/command-item:inline-flex pointer-coarse:hidden!">
      <Key>
        <CornerDownLeft className="size-3" />
      </Key>
    </span>
  );
}

function RowIcon({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        'grid size-8 shrink-0 place-items-center rounded-md border border-border/80 bg-background text-muted-foreground group-data-[selected=true]/command-item:border-primary/30 group-data-[selected=true]/command-item:text-primary',
        className,
      )}
    >
      {children}
    </span>
  );
}

/** Queries phrased as questions default to "Ask AI"; keywords default to the best page. */
// Arabic openers may carry a و/ف prefix ("وكيف", "فهل"). ما / من alone also start
// ordinary titles ("من نحن" About us, "ما الجديد" What's new), so bare ما counts
// only before two or more words (not ما بعد / ما قبل, "after" / "pre-"), and من only
// as من هو/هي.
const QUESTION =
  /[?؟]\s*$|^(how|what|why|when|where|who|which|can|could|does|do|is|are|should|will)\s|^[وف]?(كيف|ماذا|لماذا|هل|متى|أين|اين|ما هو|ما هي|من هو|من هي)\s|^[وف]?ما\s+(?!بعد\s|قبل\s)\S+\s+\S+/i;

// A controlled value no row has. cmdk auto-selects the first row whenever the
// value is empty, so "nothing selected" needs a value of its own.
const NO_SELECTION = '-';
const ROW = 'group/command-item min-h-11 gap-3 rounded-lg px-2.5 py-2 text-foreground data-selected:text-foreground';
const GROUP = 'p-1.5 **:[[cmdk-group-heading]]:px-2.5 **:[[cmdk-group-heading]]:pt-2 **:[[cmdk-group-heading]]:pb-1.5';

export default function SiteSearchDialog({
  projectId,
  open,
  onOpenChange,
  lang,
  defaultLanguage,
  direction,
  version,
  placeholder,
  maxResults,
  versions = [],
  versionFilterEnabled = true,
  languages = [],
  filtersEnabled = true,
  onAskAi,
  suggestions = [],
  besideCloseButton = false,
  returnFocus,
  onFieldReady,
}: {
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  lang?: string;
  defaultLanguage?: string;
  /** Use the published language's configured direction, independently of the
   * chrome translation locale (which may fall back to English). */
  direction?: 'ltr' | 'rtl';
  /** Non-default version path prefix, e.g. "next". Default/latest is undefined. */
  version?: string;
  /** Configured search prompt (config.search.placeholder); falls back to the localized default. */
  placeholder?: string;
  /** The shortcut the search button shows (config.search.hotkey): ⌘K (default) or a bare '/'.
   * ⌘K always opens search; '/' does too unless the reader turned it off in the footer. */
  hotkey?: 'cmdk' | 'slash';
  maxResults?: number;
  versions?: Array<{ id: string; name: string; slug: string; isDefault: boolean }>;
  versionFilterEnabled?: boolean;
  /** The site's published languages, for the result-language filter. */
  languages?: Array<{ code: string; label: string; pathPrefix?: string }>;
  /** config.search.filtersEnabled: offer the result-language filter when the
   * site publishes more than one language. Search covers every language by default. */
  filtersEnabled?: boolean;
  /** Hands the reader's question to the AI assistant (the chat panel). When
   * provided, the "Ask AI about …" row closes search and calls this; without
   * it, search offers no AI row. */
  onAskAi?: (question: string) => void;
  /** Pages offered before the reader types and when nothing matches. */
  suggestions?: SiteSearchSuggestion[];
  /** In a product's help panel, whose own close button lies over the top inline end. */
  besideCloseButton?: boolean;
  /** Where focus goes when search closes (the element focused before it opened). */
  returnFocus?: RefObject<HTMLElement | null>;
  /** Called once the field has taken what the reader typed, and focus. */
  onFieldReady?: () => void;
}) {
  const { track } = useSiteAnalytics();
  const router = useRouter();
  const t = siteSearchT(lang);
  const slashShortcut = useSlashShortcut(projectId);
  // The phone sheet follows the visual viewport, so its footer and last results
  // stay above the software keyboard. The size is kept until the sheet has
  // finished animating out, then dropped. An opening clears `exited` as it
  // starts, not when its animation completes: Base UI drops that completion
  // when a close interrupts the opening, and the interrupted sheet must keep its
  // size through its exit too.
  const [exited, setExited] = useState(!open);
  if (open && exited) setExited(false);
  const viewport = useVisualViewport(open, open || !exited);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // cmdk re-selects the first row whenever the list changes. Only highlight
  // moves made by the reader (keys or pointer) are kept; otherwise the best
  // page result stays highlighted even though "Ask AI" is listed above it.
  const readerMovedRef = useRef(false);
  const markReaderMove = () => {
    readerMovedRef.current = true;
    queueMicrotask(() => {
      readerMovedRef.current = false;
    });
  };
  // Set when search closes to open a page: focus then lands on that page's
  // heading (lib/site-link-navigation.ts) instead of going back to the trigger.
  const openingPageRef = useRef(false);
  const [query, setQuery] = useState('');
  const [queryLimited, setQueryLimited] = useState(false);
  const queryLimitId = useId();
  useEffect(() => {
    if (!open) setQueryLimited(false);
  }, [open]);
  // Results from before the field was emptied don't stand in for a new search:
  // until fresh results arrive, a new search after clearing shows skeletons.
  const [keepPrevious, setKeepPrevious] = useState(true);
  // Enter pressed while a keyword search loads opens the best match once it arrives.
  const [pendingEnter, setPendingEnter] = useState(false);
  const applyQuery = useCallback((value: string) => {
    setQuery(value);
    setPendingEnter(false);
    if (!value.trim()) setKeepPrevious(false);
  }, []);
  // The field holds at most the API's limit in code points, typed or pasted, like
  // `maxLength` (which would count UTF-16 units and cut emoji queries short): of
  // an edit that overflows, only what fits is kept, with the caret after it. An
  // IME composition is left alone until it ends (the transport still cuts what
  // it sends); `compositionBaseRef` is the value it started from.
  const composingRef = useRef(false);
  const compositionBaseRef = useRef('');
  const pastedTextRef = useRef<string | null>(null);
  // Composition commits and edits without a cancelable beforeinput reconcile
  // here; ordinary typing and paste use the native undo-preserving path below.
  const capEdit = (input: HTMLInputElement, previous: string) => {
    const { value, caret } = capSearchQueryEdit(previous, input.value, input.selectionEnd);
    // Set the field now with the caret in place; the controlled value then
    // renders the same string and leaves the caret where it is.
    input.value = value;
    input.setSelectionRange(caret, caret);
    setQueryLimited(true);
    applyQuery(value);
  };
  const changeQuery = (raw: string) => {
    const input = inputRef.current;
    if (composingRef.current) applyQuery(raw);
    else if (!exceedsSearchQueryLimit(raw)) {
      setQueryLimited(false);
      applyQuery(raw);
    } else if (input?.value === raw) capEdit(input, query);
    else {
      setQueryLimited(true);
      applyQuery(truncateSearchQuery(raw));
    }
  };
  const beforeInput = useCallback(
    (event: InputEvent) => {
      const input = event.currentTarget;
      const pasted = pastedTextRef.current;
      pastedTextRef.current = null;
      if (!(input instanceof HTMLInputElement) || !event.cancelable || event.isComposing || composingRef.current) return;
      // Chromium's plain-input paste event has no `data`; the preceding paste
      // event supplies it. Single-line inputs discard CR/LF before insertion.
      const text = event.inputType === 'insertFromPaste' ? (pasted ?? event.dataTransfer?.getData('text/plain'))?.replace(/[\r\n]/g, '') : event.data;
      if ((event.inputType !== 'insertText' && event.inputType !== 'insertFromPaste') || text == null) return;
      const previous = input.value;
      const start = input.selectionStart ?? previous.length;
      const end = input.selectionEnd ?? start;
      const direction = input.selectionDirection ?? 'none';
      const prefix = previous.slice(0, start);
      const suffix = previous.slice(end);
      const next = prefix + text + suffix;
      if (!exceedsSearchQueryLimit(next)) return;
      event.preventDefault();
      const capped = capSearchQueryEdit(previous, next, start + text.length);
      if (capped.value !== previous) {
        // Insert over the actual selection so native undo restores its range,
        // not a full-field selection. Reject overflow when native insertion
        // is unavailable: setRangeText/value assignment would lose undo history.
        const document = input.ownerDocument;
        const insertion = capped.value.slice(start, capped.value.length - suffix.length);
        if (prefix + insertion + suffix === capped.value) {
          // Reapplying the range closes the preceding typing transaction while
          // retaining the original selection for this edit's undo entry.
          input.setSelectionRange(start, end, direction);
          try {
            document.execCommand?.('insertText', false, insertion);
          } catch {
            // Unsupported native edits fall through to the rejection below.
          }
        }
        if (input.value !== capped.value) {
          input.setSelectionRange(start, end, direction);
          setQueryLimited(true);
          return;
        }
        applyQuery(input.value);
      }
      input.setSelectionRange(capped.caret, capped.caret);
      setQueryLimited(true);
    },
    [applyQuery],
  );
  // Every key typed since search was asked for (while the code loaded and the
  // field mounted) becomes the query, caret at the end. With nothing typed, a
  // reopened dialog selects its old query so typing starts a new search. This
  // runs when the field attaches (React attaches refs before Base UI's focus
  // manager looks for focus), so no keystroke falls between two fields.
  const placedRef = useRef(false);
  // Tells the parent the field has the text and focus, so the loading shell can go.
  const onFieldReadyRef = useRef(onFieldReady);
  useLayoutEffect(() => {
    onFieldReadyRef.current = onFieldReady;
  });
  const cancelPlacementRef = useRef<(() => void) | null>(null);
  const placeInput = useCallback((input: HTMLInputElement) => {
    if (placedRef.current) return;
    placedRef.current = true;
    let settled = false;
    const cancel = takeSearchKeystrokes((typed) => {
      settled = true;
      cancelPlacementRef.current = null;
      if (!input.isConnected) return;
      input.focus({ preventScroll: true });
      if (typed?.edited) {
        // What the reader typed replaces the old query, even when they deleted
        // it all again: an edited, now empty buffer stays empty.
        const seeded = truncateSearchQuery(typed.text);
        setQueryLimited(seeded !== typed.text);
        // Set the field now so the caret lands after the text; the controlled
        // value then renders the same string and leaves the caret in place.
        input.value = seeded;
        input.setSelectionRange(seeded.length, seeded.length);
        setQuery(seeded);
        setPendingEnter(false);
        if (!seeded.trim()) setKeepPrevious(false);
      } else {
        // Nothing typed: keep the old query, selected so typing replaces it.
        input.select();
      }
      onFieldReadyRef.current?.();
    });
    // Still waiting for an IME composition to be committed in the held field.
    if (!settled) cancelPlacementRef.current = cancel;
  }, []);
  const attachInput = useCallback(
    (node: HTMLInputElement | null) => {
      inputRef.current?.removeEventListener('beforeinput', beforeInput);
      inputRef.current = node;
      if (node) {
        node.addEventListener('beforeinput', beforeInput);
        placeInput(node);
      }
    },
    [placeInput, beforeInput],
  );
  useLayoutEffect(() => {
    if (!open) {
      placedRef.current = false;
      return;
    }
    if (inputRef.current) placeInput(inputRef.current);
    return () => {
      // A hand-over still waiting for an IME composition is dropped with the dialog.
      if (!cancelPlacementRef.current) return;
      cancelPlacementRef.current();
      cancelPlacementRef.current = null;
      placedRef.current = false;
    };
  }, [open, placeInput]);
  const askAiAvailable = Boolean(onAskAi);
  const [selectedVersion, setSelectedVersion] = useState(version);
  // undefined: every published language (the reader's own ranked first).
  const [selectedLanguage, setSelectedLanguage] = useState<string | undefined>(undefined);
  const languageOptions = [
    { value: '__all', label: t('searchAllLanguages') },
    ...languages.map((language) => ({ value: language.code, label: language.label })),
  ];
  const showLanguageFilter = filtersEnabled && languages.length > 1;
  const [recent, setRecent] = useState<string[]>([]);
  const [activeItem, setActiveItem] = useState('');
  const baseLanguage = lang?.toLowerCase().split(/[-_]/)[0];
  const rtl = resolveReaderDirection(direction, lang) === 'rtl';
  const versionOptions = versions.map((item) => ({ value: item.isDefault ? '__default' : item.slug, label: item.name }));
  const showVersionFilter = versionFilterEnabled && versions.length > 1;
  const showFilters = showVersionFilter || showLanguageFilter;
  // Debounce the typed query before it feeds the search request, so we don't fire a
  // request per keystroke.
  const [debouncedQuery] = useDebouncedValue(query, { wait: 120 });
  const trimmed = query.trim();
  // Composition stays intact in the field. An oversized first grapheme has no
  // valid prefix, so pass an empty query to the hook's existing skipToken gate.
  const transportQuery = truncateSearchQuery(debouncedQuery.trim());
  // Keyword search is intentionally language-independent. Omitting `language`
  // asks the public endpoint to search every enabled language in the published
  // snapshot; each hit carries its own language for correct localized routing.
  // `prefer` ranks the reader's language first, so it survives the result limit.
  // The language filter, when the reader picks one, narrows the search to it.
  const hitsQuery = useSiteSearch(projectId, transportQuery, {
    ...(selectedLanguage ? { language: selectedLanguage } : {}),
    prefer: lang,
    version: selectedVersion,
    limit: maxResults,
    enabled: open,
  });
  // Pending: what's on screen doesn't answer the typed text yet. While the next
  // query loads, the last results stay in place, dimmed and inert (the query
  // keeps previous data), so the list doesn't flash empty on every keystroke.
  // A background refetch of the same query, or a retry after an error, keeps its
  // own content in place.
  const queryPending =
    Boolean(trimmed) &&
    (trimmed !== transportQuery || hitsQuery.isPlaceholderData || (hitsQuery.isFetching && hitsQuery.data === undefined && !hitsQuery.error));
  const searchFailed = Boolean(trimmed && !queryPending && hitsQuery.error);
  // The reader's own language first; other languages stay available below.
  const hits: SiteSearchHit[] = trimmed && !hitsQuery.error && (!queryPending || keepPrevious) ? readerLanguageFirst(hitsQuery.data ?? [], lang) : [];
  const staleHits = queryPending && hits.length > 0;
  const askInert = staleHits && !QUESTION.test(trimmed);
  const noResults = Boolean(trimmed && !queryPending && !hitsQuery.error && hits.length === 0);
  const canAsk = askAiAvailable && trimmed.length >= 2;
  // A question can go to "Ask AI" even while its first results load.
  const questionLoading = queryPending && !staleHits && canAsk && QUESTION.test(trimmed);
  const remember = (value: string) => {
    const entry = value.trim();
    if (entry.length < 2) return;
    const next = [entry, ...readRecent(projectId).filter((item) => item.toLowerCase() !== entry.toLowerCase())].slice(0, RECENT_LIMIT);
    writeSiteStorage('localStorage', recentKey(projectId), JSON.stringify(next));
    setRecent(next);
  };

  const clearRecent = () => {
    writeSiteStorage('localStorage', recentKey(projectId), '[]');
    setRecent([]);
    inputRef.current?.focus();
  };

  const askAi = () => {
    if (!canAsk || !onAskAi) return;
    remember(trimmed);
    onOpenChange(false);
    onAskAi(trimmed);
  };

  const openPage = (
    path: string,
    language: string | undefined,
    analytics?: { hit: SiteSearchHit; position: number },
    options?: { versionIndependent?: boolean },
  ) => {
    if (analytics) {
      track({
        name: 'search_result_clicked',
        searchId: analytics.hit.searchId,
        path: analytics.hit.path,
        resultId: analytics.hit.id,
        resultPosition: analytics.position,
        language: analytics.hit.language,
      });
      remember(debouncedQuery);
    }
    openingPageRef.current = true;
    focusDestinationOfNextNavigation(() => document.querySelector('[data-theme-surface="search"]') !== null);
    onOpenChange(false);
    void router.navigate({
      href: siteHref(projectId, path, {
        lang: siteLanguageParam(language ?? lang ?? defaultLanguage ?? '', defaultLanguage),
        version: options?.versionIndependent ? undefined : selectedVersion,
        languages,
      }),
    });
  };

  useEffect(() => {
    if (!open) return;
    openingPageRef.current = false;
    setSelectedVersion(version);
    setRecent(readRecent(projectId));
  }, [open, version, projectId]);

  // Ordered values of every selectable row, matching render order. For a
  // keyword query the first page result starts highlighted so Enter opens the
  // best match, with "Ask AI" one ↑ above it; a question starts on "Ask AI".
  const askValue = 'ask-ai';
  // Suggestions come from the current version's sidebar, so they only apply while
  // the reader searches that version.
  const visibleSuggestions = selectedVersion === version ? suggestions : [];
  const suggestionValues = visibleSuggestions.map((_, index) => `suggest-${index}`);
  const itemValues: string[] = [];
  if (!trimmed) {
    itemValues.push(...recent.map((_, index) => `recent-${index}`));
    if (recent.length > 0) itemValues.push('recent-clear');
    itemValues.push(...suggestionValues);
  } else if (staleHits) {
    // Dimmed results can't be chosen, and neither can "Ask AI" for a keyword
    // (cmdk would otherwise land on the first row it can): Enter is held until
    // the new results arrive and then opens the best match. A question keeps it.
    if (canAsk && !askInert) itemValues.push(askValue);
  } else if (questionLoading) {
    itemValues.push(askValue);
  } else if (hits.length > 0) {
    if (canAsk) itemValues.push(askValue);
    for (const [index, hit] of hits.entries()) {
      itemValues.push(`page-${index}`);
      if (hit.section) itemValues.push(`section-${index}`);
    }
  } else if (noResults) {
    // "Ask AI" is the empty state's own button here; the list keeps the suggestions.
    itemValues.push(...suggestionValues);
  }
  // With nothing found and an assistant available, Enter asks it (see the input's
  // Enter handler) unless the reader moves onto a suggested page first.
  const askFromEmpty = noResults && canAsk;
  const preferred =
    canAsk && QUESTION.test(trimmed) && itemValues.includes(askValue)
      ? askValue
      : staleHits || askFromEmpty
        ? NO_SELECTION
        : itemValues.includes('page-0')
          ? 'page-0'
          : itemValues[0];
  const selectedValue = itemValues.includes(activeItem) ? activeItem : (preferred ?? '');
  // Re-select through cmdk's own pointer path so its internal selection and
  // the input's aria-activedescendant follow (a controlled value alone does not).
  // Relies on cmdk 1.x items selecting themselves on pointermove; the "highlights
  // the best page first" test fails if a cmdk upgrade changes that.
  const restoreSelection = (value: string) => {
    listRef.current?.querySelector(`[cmdk-item][data-value="${value}"]`)?.dispatchEvent(new Event('pointermove', { bubbles: true }));
  };
  // Reset the highlight to the best match whenever a new result set arrives.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new result set or query resets the highlight.
  useEffect(() => {
    setActiveItem('');
  }, [hitsQuery.data, debouncedQuery, open]);
  // cmdk recomputes the input's aria-activedescendant only when its own selection
  // changes, not when the controlled value does. So the controlled value only ever
  // echoes a row cmdk itself selected (the reader's choice, or the best match routed
  // through restoreSelection below); otherwise it holds NO_SELECTION. Without this,
  // results that arrive after the keystroke are highlighted but not announced, and
  // the first ↓ skips the best match.
  const cmdkValue = itemValues.includes(activeItem) ? activeItem : NO_SELECTION;
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-sync when the wanted row, the reader's row or the result set changes.
  useLayoutEffect(() => {
    if (activeItem === selectedValue || !selectedValue || selectedValue === NO_SELECTION) return;
    queueMicrotask(() => restoreSelection(selectedValue));
  }, [selectedValue, activeItem, hitsQuery.data]);
  // Fresh results may again stand in, dimmed, while the next search loads.
  useEffect(() => {
    if (!queryPending && hits.length > 0) setKeepPrevious(true);
  }, [queryPending, hits.length]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the held Enter can be answered.
  useEffect(() => {
    if (!pendingEnter) return;
    // Closing search drops a held Enter: it must never navigate after the reader left.
    if (!open) {
      setPendingEnter(false);
      return;
    }
    if (queryPending) return;
    setPendingEnter(false);
    const best = hits[0];
    if (best && !searchFailed) openPage(best.path, best.language, { hit: best, position: 1 });
  }, [pendingEnter, queryPending, open]);

  const statusMessage = !trimmed
    ? ''
    : queryPending
      ? t('searching')
      : searchFailed
        ? ''
        : hits.length > 0
          ? t('searchResultCount', { count: hits.length })
          : t('searchNoResultsFor', { query: trimmed });

  const languageName = (code: string) => {
    const base = code.toLowerCase().split(/[-_]/)[0];
    return LANGUAGE_CATALOG.find((language) => language.code.toLowerCase() === code.toLowerCase() || language.code === base)?.native ?? code;
  };

  const askRow = canAsk ? (
    <CommandGroup className={GROUP}>
      <CommandItem
        value={askValue}
        disabled={askInert}
        onSelect={askAi}
        className={cn(ROW, 'bg-primary/[0.04] data-selected:bg-primary/10', askInert && 'opacity-55')}
      >
        <RowIcon className="border-primary/25 bg-primary/10 text-primary">
          <Sparkles className="size-4" />
        </RowIcon>
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">{withIsolatedQuery((query) => t('searchAskAiAbout', { query }), trimmed)}</div>
          <div className="truncate text-muted-foreground text-xs">{t('searchAskAiHint')}</div>
        </div>
        <EnterHint />
      </CommandItem>
    </CommandGroup>
  ) : null;

  const suggestionGroup =
    visibleSuggestions.length > 0 ? (
      <CommandGroup heading={t('searchSuggested')} className={GROUP}>
        {visibleSuggestions.map((suggestion, index) => (
          <CommandItem
            key={suggestion.path}
            value={`suggest-${index}`}
            onSelect={() => openPage(suggestion.path, lang, undefined, { versionIndependent: suggestion.versionIndependent })}
            className={ROW}
          >
            <RowIcon>{hasIcon(suggestion.icon) ? <PageIcon name={suggestion.icon} className="size-4" /> : <FileText className="size-4" />}</RowIcon>
            <span className="min-w-0 flex-1 truncate" dir="auto">
              {suggestion.title}
            </span>
            <EnterHint />
          </CommandItem>
        ))}
      </CommandGroup>
    ) : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange} onOpenChangeComplete={(isOpen) => setExited(!isOpen)}>
      <DialogContent
        className={cn(
          // Phones: a full-screen sheet sized to the visual viewport, so the keyboard
          // never covers the results or the footer. Without one (older browsers, or
          // before the first reading) it fills the dynamic viewport.
          'inset-x-0 start-0 top-[var(--search-top,0px)] bottom-auto flex h-[var(--search-height,100dvh)] max-h-none w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none p-0 ring-0 rtl:translate-x-0',
          // Larger screens: a panel anchored near the top, so it grows downward
          // as results arrive instead of jumping around the center.
          'sm:inset-auto sm:start-1/2 sm:top-[12vh] sm:h-auto sm:max-h-[min(76vh,680px)] sm:max-w-2xl sm:-translate-x-1/2 sm:rounded-xl sm:shadow-2xl sm:ring-1 sm:rtl:translate-x-1/2',
        )}
        style={viewport ? ({ '--search-height': `${viewport.height}px`, '--search-top': `${viewport.top}px` } as CSSProperties) : undefined}
        data-theme-surface="search"
        dir={rtl ? 'rtl' : 'ltr'}
        showCloseButton={false}
        // The field takes focus itself when it mounts (with everything typed so
        // far). While an IME composition is still open in the held field, nothing
        // may move focus, or the half-composed text would be cut.
        initialFocus={() => cancelPlacementRef.current === null}
        // Esc, Cancel or a tap outside return focus to where the reader was; opening
        // a page leaves it to the destination's heading.
        finalFocus={() => (openingPageRef.current ? false : (returnFocus?.current ?? true))}
      >
        <DialogTitle className="sr-only">{t('searchDocumentation')}</DialogTitle>
        <DialogDescription className="sr-only">{t('searchDescription')}</DialogDescription>
        <Command
          shouldFilter={false}
          label={t('searchDocumentation')}
          value={cmdkValue}
          onValueChange={(value) => {
            // cmdk picks a row itself when the text changes or rows mount; when that is
            // the row we want, record it, or a later restore would be a no-op for cmdk and
            // the input's aria-activedescendant would stay on its earlier pick.
            if (readerMovedRef.current || value === selectedValue) setActiveItem(value);
            else if (value !== selectedValue) queueMicrotask(() => restoreSelection(selectedValue));
          }}
          onKeyDown={(event) => {
            if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key) || (event.ctrlKey && ['j', 'k', 'n', 'p'].includes(event.key))) {
              markReaderMove();
            }
          }}
          loop
          className="min-h-0 flex-1 rounded-none! bg-transparent p-0"
        >
          <div
            className={cn(
              'flex shrink-0 items-center gap-1 border-border/70 border-b ps-4 pe-2 pt-[env(safe-area-inset-top)] sm:pe-3',
              besideCloseButton && 'pe-14 sm:pe-14',
              // Restyle the shared command input into a borderless, full-width field.
              '[&_[data-slot=command-input-wrapper]]:min-w-0 [&_[data-slot=command-input-wrapper]]:flex-1 [&_[data-slot=command-input-wrapper]]:p-0',
              '[&_[data-slot=input-group]]:h-14 [&_[data-slot=input-group]]:rounded-none! [&_[data-slot=input-group]]:border-0 [&_[data-slot=input-group]]:bg-transparent! [&_[data-slot=input-group]]:ring-0!',
              '[&_[data-slot=input-group-addon]]:hidden',
            )}
          >
            {queryPending && trimmed ? (
              <Loader2 aria-hidden className="size-5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />
            ) : (
              <Search aria-hidden className="size-5 shrink-0 text-muted-foreground" />
            )}
            <CommandInput
              ref={attachInput}
              placeholder={placeholder?.trim() || t('searchPlaceholder')}
              value={query}
              aria-describedby={queryLimited ? queryLimitId : undefined}
              onValueChange={changeQuery}
              onPaste={(event) => {
                pastedTextRef.current = event.clipboardData.getData('text/plain');
              }}
              onCompositionStart={() => {
                composingRef.current = true;
                compositionBaseRef.current = query;
                setQueryLimited(false);
              }}
              onCompositionEnd={(event) => {
                composingRef.current = false;
                if (exceedsSearchQueryLimit(event.currentTarget.value)) capEdit(event.currentTarget, compositionBaseRef.current);
                else applyQuery(event.currentTarget.value);
              }}
              enterKeyHint="search"
              className="h-14 px-2 text-base placeholder:text-muted-foreground/80 sm:text-[15px]"
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                if (askFromEmpty && !itemValues.includes(activeItem)) {
                  event.preventDefault();
                  askAi();
                  return;
                }
                if (queryPending && !itemValues.includes(selectedValue)) {
                  // Nothing to choose yet: open the best match when it arrives.
                  setPendingEnter(true);
                }
              }}
            />
            {/* Esc closes on keyboards; phones get a plain-language action. */}
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              // The visible "Esc" stays in the accessible name (WCAG 2.5.3).
              aria-label={`${t('closeSearch')} (Esc)`}
              aria-keyshortcuts="Escape"
              className="hidden h-8 shrink-0 cursor-pointer items-center rounded-md px-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring sm:inline-flex pointer-coarse:hidden!"
            >
              <Key>Esc</Key>
            </button>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="inline-flex h-11 shrink-0 cursor-pointer items-center rounded-md px-3 font-medium text-primary text-sm focus-visible:outline-2 focus-visible:outline-ring sm:hidden pointer-coarse:inline-flex!"
            >
              {t('searchCancel')}
            </button>
          </div>

          <div
            id={queryLimitId}
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className={queryLimited ? 'border-border border-b px-5 py-2 text-muted-foreground text-sm' : 'sr-only'}
          >
            {queryLimited ? t('searchQueryLimit', { limit: SEARCH_QUERY_MAX_LENGTH }) : statusMessage}
          </div>

          <div aria-busy={queryPending} className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[env(safe-area-inset-bottom)]">
            {/* Messages stay outside the listbox, which may only hold options. */}
            {!trimmed && recent.length === 0 && visibleSuggestions.length === 0 ? (
              <p className="px-6 py-10 text-center text-muted-foreground text-sm">{t('searchPrompt')}</p>
            ) : null}
            {searchFailed ? (
              <div className="flex flex-col items-center gap-3 px-6 py-10 text-center" role="alert">
                <AlertCircle aria-hidden className="size-6 text-destructive" />
                <p className="text-sm">{t('searchFailed')}</p>
                <Button
                  variant="outline"
                  loading={hitsQuery.isFetching}
                  onClick={() => {
                    // A search that never loaded goes back to its result skeleton (a failed
                    // refresh keeps this button, busy); either way keep focus in the field.
                    inputRef.current?.focus();
                    void hitsQuery.refetch?.();
                  }}
                  className="pointer-coarse:min-h-11"
                >
                  <RotateCcw aria-hidden className="size-3.5" />
                  {t('searchRetry')}
                </Button>
              </div>
            ) : null}
            {noResults ? (
              <div className="flex flex-col items-center px-6 pt-8 pb-4 text-center" data-search-empty="">
                <span aria-hidden className="mb-3 grid size-10 place-items-center rounded-full bg-muted text-muted-foreground">
                  <SearchX className="size-5" />
                </span>
                <p className="max-w-full break-words font-medium text-sm">
                  {withIsolatedQuery((query) => t('searchNoResultsFor', { query }), trimmed)}
                </p>
                {canAsk ? (
                  <>
                    <p className="mt-1 text-muted-foreground text-sm">{t('searchAskAiHint')}</p>
                    <Button variant="outline" onClick={askAi} className="mt-4 max-w-full pointer-coarse:min-h-11" data-search-empty-ask="">
                      <Sparkles aria-hidden className="size-3.5 text-primary" />
                      <span className="truncate">{withIsolatedQuery((query) => t('searchAskAiAbout', { query }), trimmed)}</span>
                      <span aria-hidden className="ms-1 hidden pointer-coarse:hidden! sm:inline-flex">
                        <Key>
                          <CornerDownLeft className="size-3" />
                        </Key>
                      </span>
                    </Button>
                  </>
                ) : (
                  <p className="mt-1 text-muted-foreground text-sm">{t('searchNoResultsHint')}</p>
                )}
              </div>
            ) : null}
            <CommandList ref={listRef} label={t('results')} className="max-h-none overflow-visible" onPointerMoveCapture={markReaderMove}>
              {!trimmed ? (
                <>
                  {recent.length > 0 ? (
                    <CommandGroup heading={t('searchRecent')} className={GROUP}>
                      {recent.map((item, index) => (
                        <CommandItem
                          key={item}
                          value={`recent-${index}`}
                          onSelect={() => {
                            const value = truncateSearchQuery(item);
                            setQueryLimited(value !== item);
                            applyQuery(value);
                            inputRef.current?.focus();
                          }}
                          className={ROW}
                        >
                          <RowIcon>
                            <Clock className="size-4" />
                          </RowIcon>
                          <span className="min-w-0 flex-1 truncate" dir="auto">
                            {item}
                          </span>
                          <EnterHint />
                        </CommandItem>
                      ))}
                      <CommandItem
                        value="recent-clear"
                        onSelect={clearRecent}
                        className={cn(ROW, 'min-h-9 text-muted-foreground text-xs pointer-coarse:min-h-11')}
                      >
                        <RotateCcw aria-hidden className="ms-2.5 size-3.5" />
                        <span className="ms-1.5">{t('searchClearRecent')}</span>
                      </CommandItem>
                    </CommandGroup>
                  ) : null}
                  {suggestionGroup}
                </>
              ) : hits.length > 0 ? (
                <>
                  {askRow}
                  <CommandGroup
                    heading={t('searchPages')}
                    className={cn(GROUP, staleHits && 'opacity-55 transition-opacity motion-reduce:transition-none')}
                  >
                    {hits.map((hit, index) => {
                      const otherLanguage = baseLanguage && hit.language.toLowerCase().split(/[-_]/)[0] !== baseLanguage;
                      const analytics = { hit, position: index + 1 };
                      return (
                        <Fragment key={hit.id}>
                          <CommandItem
                            value={`page-${index}`}
                            disabled={staleHits}
                            onSelect={() => openPage(hit.path, hit.language, analytics)}
                            className={ROW}
                          >
                            <RowIcon>{hasIcon(hit.icon) ? <PageIcon name={hit.icon} className="size-4" /> : <FileText className="size-4" />}</RowIcon>
                            <div className="min-w-0 flex-1" dir="auto" lang={hit.language}>
                              <div className="flex min-w-0 items-center gap-2">
                                <span className="truncate font-medium">
                                  <Highlight text={hit.title} query={debouncedQuery} />
                                </span>
                                {otherLanguage ? (
                                  <span className="shrink-0 rounded-full border border-border px-1.5 py-px text-[10px] text-muted-foreground">
                                    {languageName(hit.language)}
                                  </span>
                                ) : null}
                              </div>
                              {hit.section ? (
                                hit.description ? (
                                  <div className="truncate text-muted-foreground text-xs">
                                    <Highlight text={hit.description} query={debouncedQuery} />
                                  </div>
                                ) : null
                              ) : (
                                <div className="line-clamp-2 text-muted-foreground text-xs leading-5">
                                  <Highlight text={hit.snippet} query={debouncedQuery} />
                                </div>
                              )}
                            </div>
                            <EnterHint />
                          </CommandItem>
                          {hit.section ? (
                            <CommandItem
                              value={`section-${index}`}
                              disabled={staleHits}
                              onSelect={() => openPage(`${hit.path}#${hit.section?.id}`, hit.language, analytics)}
                              className={cn(ROW, 'ms-7')}
                            >
                              <RowIcon className="size-7">
                                <Hash className="size-3.5" />
                              </RowIcon>
                              <div className="min-w-0 flex-1" dir="auto" lang={hit.language}>
                                <div className="truncate font-medium text-[13px]">
                                  <Highlight text={hit.section.title} query={debouncedQuery} />
                                </div>
                                <div className="line-clamp-2 text-muted-foreground text-xs leading-5">
                                  <Highlight text={hit.snippet} query={debouncedQuery} />
                                </div>
                              </div>
                              <EnterHint />
                            </CommandItem>
                          ) : null}
                        </Fragment>
                      );
                    })}
                  </CommandGroup>
                </>
              ) : noResults ? (
                suggestionGroup
              ) : questionLoading ? (
                askRow
              ) : null}
            </CommandList>
            {queryPending && !staleHits ? (
              // First results for this search: rows shaped like the results.
              <div aria-hidden className="space-y-1 p-1.5" data-search-skeleton>
                {['a', 'b', 'c'].map((row) => (
                  <SkeletonListRow key={row} className="min-h-11 rounded-lg px-2.5" />
                ))}
              </div>
            ) : null}
          </div>

          <div
            className={cn(
              'flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-border/70 border-t px-4 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] text-muted-foreground text-xs',
            )}
          >
            {/* Key hints are for mouse and keyboard users on wider screens. The bar itself
                shows at every width: it holds the '/' switch, and '/' works everywhere. */}
            <div className="hidden items-center gap-4 sm:flex pointer-coarse:hidden!">
              <span className="inline-flex items-center gap-1.5">
                <Key>↑</Key>
                <Key>↓</Key>
                {t('searchKeysNavigate')}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Key>
                  <CornerDownLeft className="size-3" />
                </Key>
                {t('searchKeysOpen')}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Key>Esc</Key>
                {t('searchKeysClose')}
              </span>
            </div>
            {/* WCAG 2.1.4: readers can turn the single-key '/' shortcut off (site-search-shortcut.ts). */}
            {/* biome-ignore lint/a11y/noLabelWithoutControl: the switch inside is the labelled control. */}
            <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 pointer-coarse:h-11">
              <Switch size="sm" checked={slashShortcut} onCheckedChange={(on) => writeSlashShortcut(projectId, on)} />
              <Key>/</Key>
              {t('searchKeysSlash')}
            </label>
            {showFilters ? (
              <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
                {showLanguageFilter ? (
                  <Select
                    items={languageOptions}
                    onValueChange={(value) => {
                      setPendingEnter(false);
                      setSelectedLanguage(!value || value === '__all' ? undefined : value);
                    }}
                    value={selectedLanguage ?? '__all'}
                  >
                    <SelectTrigger aria-label={t('searchFilterLanguage')} size="sm" className="h-8 min-w-24 text-xs pointer-coarse:h-11">
                      <Languages aria-hidden className="size-3.5" />
                      <SelectValue placeholder={t('searchFilterLanguage')} />
                    </SelectTrigger>
                    <SelectContent>
                      {languageOptions.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : null}
                {showVersionFilter ? (
                  <>
                    <span aria-hidden>{t('searchVersionLabel')}</span>
                    <Select
                      items={versionOptions}
                      onValueChange={(value) => {
                        // The reader's last action was choosing a version, not confirming a result.
                        setPendingEnter(false);
                        setSelectedVersion(!value || value === '__default' ? undefined : value);
                      }}
                      value={selectedVersion ?? '__default'}
                    >
                      <SelectTrigger aria-label={t('searchFilterVersion')} size="sm" className="h-8 min-w-24 text-xs pointer-coarse:h-11">
                        <SelectValue placeholder={t('searchFilterVersion')} />
                      </SelectTrigger>
                      <SelectContent>
                        {versionOptions.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
