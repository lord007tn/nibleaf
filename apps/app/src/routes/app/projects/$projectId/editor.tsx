import { Button } from '@nibleaf/design-system/components/ui/button';
import { useConfirm, usePrompt } from '@nibleaf/design-system/components/ui/confirm';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@nibleaf/design-system/components/ui/dropdown-menu';
import { ScrollArea } from '@nibleaf/design-system/components/ui/scroll-area';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@nibleaf/design-system/components/ui/sheet';
import { Skeleton } from '@nibleaf/design-system/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@nibleaf/design-system/components/ui/tabs';
import { cn } from '@nibleaf/design-system/lib/utils';
import { isRtl } from '@nibleaf/i18n';
import { useLocale, useT } from '@nibleaf/i18n/react';
import { PUBLISH_CHECK_CODES } from '@nibleaf/shared/publish-check-codes';
import { canAdminister } from '@nibleaf/shared/rbac';
import { type QueryClient, type UseQueryResult, useQueries, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, useBlocker } from '@tanstack/react-router';
import {
  ChevronLeft,
  ChevronRight,
  Code2,
  Eye,
  FileDiff,
  FolderPlus,
  History,
  Keyboard,
  Languages,
  Layers,
  MessageSquare,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  Pencil,
  Plus,
  Settings2,
  SlidersHorizontal,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import {
  type CSSProperties,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { toast } from 'sonner';
import { ActiveBranchContext } from '@/components/editor/active-branch-context';
import { AddLanguageDialog } from '@/components/editor/add-language-dialog';
import { AiAssist } from '@/components/editor/ai-assist';
import { BranchSwitcher } from '@/components/editor/branch-switcher';
import { CommentsPanel } from '@/components/editor/comments-panel';
import { deepLinkBranchDecision, publishedVersionSlugFor } from '@/components/editor/docs-version';
import { ConfigCanvas, EmptyCanvas, GroupCanvas, PageCanvasSkeleton, PageLoadFailedCanvas } from '@/components/editor/editor-canvas-states';
import { EditorConflictDialog } from '@/components/editor/editor-conflict-dialog';
import {
  aiAssistState,
  draftUnsavable,
  foreignCopyConflict,
  foreignCopyWhileDirty,
  isDirty,
  isEditorRevisionConflict,
  isPageTooLarge,
  mayBeNormalizedWrite,
  nextHydration,
  normalizedSaveConflict,
  type OwnWrites,
  restoredDraftConflict,
  restoreUnsavedDraft,
  type ServerSnapshot,
  shouldAutosave,
  shouldFlushDraft,
  shouldSaveDraft,
  type UnsavedDraft,
  unsavedDrafts,
} from '@/components/editor/editor-draft';
import { resolveEditorLayout } from '@/components/editor/editor-layout';
import { type EditorLinks, EditorLinksContext, editorLinkResolver, editorSiteSnapshot } from '@/components/editor/editor-links';
import { createEditorSaveQueue, isSupersededWrite, type PageDraft, type QueuedWrite, samePageDraft } from '@/components/editor/editor-save-queue';
import { useSaveThrottle } from '@/components/editor/editor-save-throttle';
import { EditorShortcutsDialog } from '@/components/editor/editor-shortcuts-dialog';
import type { UploadedImage } from '@/components/editor/extensions/image-upload';
import { LanguageSettingsDialog } from '@/components/editor/language-settings-dialog';
import { useLinkedPageHistory } from '@/components/editor/linked-page-history';
import { MarkdownSourceEditor } from '@/components/editor/markdown-source-editor';
import { MovePageDialog } from '@/components/editor/move-page-dialog';
import { pagePublicLink } from '@/components/editor/page-public-link';
import { PageSettingsDialog } from '@/components/editor/page-settings-dialog';
import { focusBodyStart, moveTypedToBody, PageTitleField } from '@/components/editor/page-title-field';
import { PageTrashButton } from '@/components/editor/page-trash-button';
import { isSwitchSettled, messageInLanguage, type PendingSwitch, subtreeIds, titleSlugToFollow } from '@/components/editor/page-tree-utils';
import { type PublishFixArrival, PublishFixBar } from '@/components/editor/publish-fix-bar';
import { NeverPublishedBanner, PagePublishStateBar, type SaveState, SaveStatus } from '@/components/editor/save-status';
import { modShortcut } from '@/components/editor/shortcut-label';
import { type ConfigSectionId, ConfigSectionList } from '@/components/editor/site-config-panel';
import { LanguageDropTarget, PageTreeDndProvider, SortablePageTree, shownRowName } from '@/components/editor/sortable-page-tree';
import { SourceRewriteNotice } from '@/components/editor/source-rewrite-notice';
import type { RewrittenPart } from '@/components/editor/source-splice';
import { type EditorDraftHandle, TiptapEditor } from '@/components/editor/tiptap-editor';
import { TranslationStatusBar } from '@/components/editor/translation-status-bar';
import { detectUnsupportedMdxTags } from '@/components/editor/unsupported-mdx';
import { aiAssistPageId, useAiAssistSession } from '@/components/editor/use-ai-assist-session';
import { useDeletePageFlow } from '@/components/editor/use-delete-page';
import { useMediaQuery } from '@/components/editor/use-media-query';
import { AccessUnknownBanner, ViewOnlyBadge, ViewOnlyBanner } from '@/components/project/view-only-notice';
import { useSiteAccess } from '@/features/site-access/api/hooks';
import { decide } from '@/features/site-access/model/access';
import type { Deployment, Language, Page, PageNode } from '@/hooks/api';
import {
  addressMayFollowTitle,
  friendlyErrorMessage,
  pageNeverPublished,
  pagePublishState,
  pickLiveDomain,
  queryKeys,
  useAiDraftCapability,
  useBranches,
  useComments,
  useCreatePage,
  useDeleteAsset,
  useDomains,
  useDuplicatePage,
  useLanguages,
  useOpenApiConfiguration,
  usePage,
  usePages,
  usePendingChanges,
  useProject,
  useProjectMembers,
  useReorderPages,
  useUpdatePage,
  useUploadAsset,
} from '@/hooks/api';
import { assetUploadErrorMessage } from '@/hooks/api/client-helpers';
import {
  aiDraftCapabilityQueryOptions,
  commentsQueryOptions,
  pageQueryOptions,
  pagesQueryOptions,
  projectMembersQueryOptions,
} from '@/hooks/api/query-options';
import { prefetchScopedPages } from '@/hooks/api/route-prefetch';
import { usePageTranslation } from '@/hooks/api/translations';
import { prefetchRouteData } from '@/integrations/tanstack-query/query-client';
import { PublishControl } from '@/layouts/project';
import { draftPreviewHref } from '@/lib/draft-preview';
import { recordFirstPublishStage } from '@/lib/first-publish-activation';
import { copyToClipboard } from '@/lib/invitations';
import { resolveProjectEditAccess } from '@/lib/project-settings-access';
import { boundedText, flag, oneOf, readSearch } from '@/lib/search-params';
import { typographyVars } from '@/lib/typography';
import { useSession } from '@/services/auth-client';

const PageHistoryPanel = lazy(() => import('@/components/editor/page-history-panel'));
const TranslationReviewPanel = lazy(() => import('@/components/editor/translation-review-panel'));

export const Route = createFileRoute('/app/projects/$projectId/editor')({
  // Deep links from the dashboard: `?page=<id>` opens a specific page (e.g. a
  // publish-check issue), `?publish=true` opens the publish flow directly.
  validateSearch: (search) =>
    readSearch(search, {
      firstPublish: flag,
      page: boundedText(1),
      // A publish check's Fix (contract: @nibleaf/shared/publish-check-codes): PublishFixBar lands on it, then they are dropped.
      fix: oneOf(PUBLISH_CHECK_CODES),
      fixTarget: boundedText(1),
      publish: flag,
    }),
  // The parent route prefetches the site, languages, branches and publishes. This
  // adds the page tree (every language, default branch), the site's AI drafting
  // capability and, for a deep link, the page and its comments. The pending-changes
  // check is left to the component: it is always stale, so a prefetch would only
  // fetch it twice.
  // `?page=` is read from the location, not declared as a loader dependency: a
  // dependency change makes a new route match, which suspends and hides the whole
  // editor for a moment (dropping focus mid-typing) every time the address names
  // another page. The editor loads the page it opens itself.
  loader: ({ context: { queryClient }, params: { projectId }, location }) => {
    const page = (location?.search as { page?: unknown } | undefined)?.page;
    prefetchScopedPages(queryClient, projectId, { languageId: 'all' });
    prefetchRouteData(queryClient, aiDraftCapabilityQueryOptions(projectId));
    prefetchRouteData(queryClient, projectMembersQueryOptions(projectId));
    if (typeof page === 'string' && page) {
      prefetchRouteData(queryClient, pageQueryOptions(projectId, page));
      prefetchRouteData(queryClient, commentsQueryOptions(projectId, page));
    }
  },
  component: EditorPage,
});

/**
 * How long the conflict banner may wait for a write of our own to settle when
 * the copy that raised it may be that write, stored normalized (#825). A
 * normalized write is a structural one (the server locks the project and
 * re-parses every page's links), so its response can trail the refetch by a
 * moment; 4 s covers that and stays well under the 10 s an autosave may wait
 * while typing goes on. Saving is paused the whole time, and a real foreign
 * copy is never hidden for longer than this.
 */
const OWN_WRITE_HOLD_MS = 4000;

/** The other docs versions' pages for link resolution, and whether all of them loaded. Stable, so
 *  `useQueries` keeps the same result until a query changes. */
const combineVersionPages = (results: UseQueryResult<PageNode[]>[]) => ({
  pages: results.flatMap((result) => result.data ?? []),
  complete: results.every((result) => result.isSuccess),
});

function EditorPage() {
  const t = useT();
  const { projectId } = Route.useParams();
  const { firstPublish, page: pageParam, publish: publishParam, fix: fixParam, fixTarget: fixTargetParam } = Route.useSearch();
  const { data: project } = useProject(projectId);
  const {
    data: memberData,
    isPending: membersPending,
    isError: membersError,
    isFetching: membersFetching,
    refetch: retryMembers,
  } = useProjectMembers(projectId);
  const { data: session, isPending: sessionPending } = useSession();
  const currentMember = memberData?.members.find((member) => member.user.id === session?.user.id);
  const permissionsPending = membersPending || sessionPending;
  const canManageSettings = !permissionsPending && canAdminister(currentMember?.role ?? '');
  // Viewers read the site here: the canvas is read-only and write controls are
  // disabled or absent. While the role is unknown nothing can be typed either,
  // so a Viewer never writes a draft the server would refuse to save.
  const siteAccess = useSiteAccess(projectId);
  const editAccess = resolveProjectEditAccess(currentMember?.role, permissionsPending, membersError && !memberData);
  const canEditContent = editAccess === 'edit';
  const viewOnly = editAccess === 'viewOnly';
  // AI assist follows this site's own drafting capability (its Smart AI
  // connection or the instance key), not the instance-wide public flag. Disabled
  // and quota states keep the tab: the panel explains them when a draft is
  // refused. Only a site with no way to draft hides it. While the capability
  // loads, the tab keeps its place as a placeholder: unknown is not "no".
  const aiCapability = useAiDraftCapability(projectId, { enabled: !viewOnly });
  // A failed capability request is unknown, not "no", except a 403; see aiAssistState.
  const aiAssist = aiAssistState(viewOnly, aiCapability);
  const aiDraft = aiAssist === 'shown';
  const aiTabs = aiAssist !== 'hidden';

  useEffect(() => {
    if (firstPublish && project) void recordFirstPublishStage('editor_entered');
  }, [firstPublish, project]);

  // Top-level editor view: writing content vs. configuring the whole site.
  const [view, setView] = useState<'content' | 'config'>('content');
  const [configSection, setConfigSection] = useState<ConfigSectionId>('appearance');

  // ─── Branches: the editor works on one branch at a time (default 'main') ─────
  const { data: branches } = useBranches(projectId);
  const [activeBranchId, setActiveBranchId] = useState<string | null>(null);
  useEffect(() => {
    if (!branches || branches.length === 0 || activeBranchId) {
      return;
    }
    const fallback = branches.find((b) => b.isDefault) ?? branches[0];
    if (fallback) {
      setActiveBranchId(fallback.id);
    }
  }, [branches, activeBranchId]);

  // ─── Data: all languages + all pages on the active branch (every language) ───
  const { data: languages } = useLanguages(projectId);
  const { data: allPages, isPending } = usePages(projectId, undefined, activeBranchId ?? undefined);
  const createPage = useCreatePage(projectId);
  const duplicatePage = useDuplicatePage(projectId);
  const updatePage = useUpdatePage(projectId);
  const { data: domains } = useDomains(projectId);
  const [moveForId, setMoveForId] = useState<string | null>(null);
  const [historyForId, setHistoryForId] = useState<string | null>(null);
  const [translationReviewForId, setTranslationReviewForId] = useState<string | null>(null);
  const uploadAsset = useUploadAsset(projectId);
  const deleteAsset = useDeleteAsset(projectId);
  const reorderPages = useReorderPages(projectId);
  const deletePageFlow = useDeletePageFlow(projectId, allPages);
  // What the next publish would change. Shared with the Publish button (same
  // query); autosave, create, delete and reorder invalidate it.
  const { data: pendingChanges } = usePendingChanges(projectId);
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const prompt = usePrompt();
  const { locale } = useLocale();
  const uiDir = isRtl(locale) ? 'rtl' : 'ltr';
  // The comments/AI rail is a column at xl; below that it opens as a sheet.
  const wideLayout = useMediaQuery('(min-width: 1280px)');
  const [railSheetOpen, setRailSheetOpen] = useState(false);
  const configDirtySources = useRef(new Set<string>());
  const reportConfigDirty = useCallback((source: string, dirty: boolean) => {
    if (dirty) configDirtySources.current.add(source);
    else configDirtySources.current.delete(source);
  }, []);
  const guardConfigChanges = async () => {
    if (configDirtySources.current.size === 0) return true;
    return confirm({
      title: t('settings.chrome.scope.discardTitle'),
      description: t('settings.config.discardDescription'),
      confirmLabel: t('settings.chrome.scope.discardConfirm'),
      destructive: true,
    });
  };

  // Upload an image (paste/drop/pick) and return its hosted URL for the editor.
  // `discard` lets the upload card delete the recorded file when it is removed
  // before the image was placed; the server keeps it if saved content uses it.
  const onUploadImage = async (
    file: File,
    onProgress?: (percent: number) => void,
    signal?: AbortSignal,
    onFinishing?: () => void,
  ): Promise<UploadedImage> => {
    try {
      const asset = await uploadAsset.mutateAsync({ file, onProgress, signal, onFinishing });
      return { url: asset.url, discard: () => deleteAsset.mutateAsync(asset.id) };
    } catch (error) {
      // The upload card shows the generic failure; also say when the pending-upload limit refused it.
      const pendingLimit = assetUploadErrorMessage(error, '', t('editor.pendingUploadLimit'));
      if (pendingLimit) toast.error(pendingLimit);
      throw error;
    }
  };

  // Languages ordered default-first, then by position; pages grouped per language.
  const orderedLanguages = useMemo<Language[]>(
    () => [...(languages ?? [])].sort((a, b) => (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0) || a.position - b.position),
    [languages],
  );
  const pagesByLanguage = useMemo(() => {
    const map = new Map<string, PageNode[]>();
    for (const page of allPages ?? []) {
      const list = map.get(page.languageId) ?? [];
      list.push(page);
      map.set(page.languageId, list);
    }
    return map;
  }, [allPages]);
  const defaultLanguageId = orderedLanguages[0]?.id ?? null;

  const [selectedId, setSelectedId] = useState<string | null>(pageParam ?? null);
  // A page switch or creation in progress. Until the target is on screen the
  // canvas shows a loading state instead of the page being left, so nothing
  // typed during a slow switch can land in the wrong article.
  const [pendingSwitch, setPendingSwitch] = useState<PendingSwitch | null>(null);
  // A freshly created page whose title should receive focus once it renders.
  const [focusTitleFor, setFocusTitleFor] = useState<string | null>(null);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const firstPageId = useMemo(() => (allPages ?? []).find((p) => p.kind === 'PAGE')?.id ?? null, [allPages]);
  const selectedNode = useMemo(() => (allPages ?? []).find((p) => p.id === selectedId) ?? null, [allPages, selectedId]);
  const selectedGroup = selectedNode?.kind === 'GROUP' ? selectedNode : null;
  const activeId = selectedGroup ? null : (selectedId ?? firstPageId);
  const activeTreeId = selectedId ?? activeId;

  const pageQuery = usePage(projectId, activeId ?? undefined);
  const page = pageQuery.data;
  const historyTarget = selectedGroup ?? page;
  // The switch is over once its target is selected and on screen.
  if (pendingSwitch && isSwitchSettled(pendingSwitch, { selectedId, groupId: selectedGroup?.id ?? null, pageId: page?.id ?? null })) {
    setPendingSwitch(null);
  }
  // The page on screen failed to load (deleted elsewhere, a stale link or
  // bookmark, offline…). This covers the first page of a visit and deep links as
  // well as a switch: the canvas says so, with Retry and the page list, instead
  // of spinning (or staying locked) forever.
  const pageLoadFailed = Boolean(activeId) && !page && pageQuery.isError;
  if (pageLoadFailed && pendingSwitch?.kind === 'open' && pendingSwitch.id === activeId) {
    setPendingSwitch(null);
  }
  const switching = pendingSwitch !== null;

  // Is the open page live as it is now? Unknown (no state shown) until the
  // pending-changes answer arrives, including right after a publish went live.
  const siteNeverPublished = pendingChanges?.hasBaseline === false;
  const pageState = page ? pagePublishState(page.id, pendingChanges) : null;
  // A proposal changes what readers see now, so the page has to be published.
  const canProposePage =
    page?.kind === 'PAGE' && !pageNeverPublished(page.id, pendingChanges) && decide(siteAccess, { type: 'site.content.propose' }).kind === 'allowed';
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [requestedRailTab, setRailTab] = useState<'comments' | 'ai'>('comments');
  const railTab = aiDraft ? requestedRailTab : 'comments';
  // The comments/AI rail starts closed (an empty "No comments yet" panel would
  // otherwise claim 300px on the first visit); the author's toggle is persisted.
  const [railOpen, setRailOpen] = useState(false);
  const railLabel = (wideLayout ? railOpen : railSheetOpen)
    ? t(aiTabs ? 'editor.hideRail' : 'editor.hideComments')
    : t(aiTabs ? 'editor.showRail' : 'editor.showComments');
  useEffect(() => {
    try {
      setRailOpen(window.localStorage.getItem('nibleaf.editor.railOpen') === '1');
    } catch {
      // Keep the default layout when storage is unavailable.
    }
  }, []);
  useEffect(() => {
    try {
      window.localStorage.setItem('nibleaf.editor.railOpen', railOpen ? '1' : '0');
    } catch {
      // ignore storage failures
    }
  }, [railOpen]);
  // Figma-style comment mode: click a block to anchor a comment; the rail shows the
  // threads. Comment mode is review-only (the editor goes non-editable).
  const [commentMode, setCommentMode] = useState(false);
  const [pendingAnchor, setPendingAnchor] = useState<{ quote: string; from: number; to: number } | null>(null);
  const [activeCommentId, setActiveCommentId] = useState<string | null>(null);
  // How the page body is edited. The visual editor is the default; "wysiwyg" is
  // the same editor with a fixed formatting toolbar (a remembered preference),
  // and Markdown source is an advanced, per-visit choice from the "…" menu —
  // never remembered, so one accidental click doesn't stick across sessions.
  // Preview is deliberately an action, not an editing mode: it opens the current
  // unpublished draft in its own tab through the authenticated preview route.
  const [editorMode, setEditorMode] = useState<'visual' | 'wysiwyg' | 'markdown'>('visual');
  // Leaving source mode returns to the writer's remembered visual preference.
  const [visualMode, setVisualMode] = useState<'visual' | 'wysiwyg'>('visual');
  useEffect(() => {
    try {
      const stored = window.localStorage.getItem('nibleaf.editor.contentMode') === 'wysiwyg' ? 'wysiwyg' : 'visual';
      setEditorMode(stored);
      setVisualMode(stored);
    } catch {
      // Keep the default content mode when storage is unavailable.
    }
  }, []);
  // Unknown JSX components are represented by local opaque nodes. Inventory
  // them for the explanatory banner without locking the rest of the page.
  const unsupportedTags = useMemo(() => detectUnsupportedMdxTags(content), [content]);
  // Markdown source is an editing workspace; Viewers read the visual page.
  const effectiveMode = viewOnly && editorMode === 'markdown' ? visualMode : editorMode;
  const [status, setStatus] = useState<SaveState>('idle');
  // Why the last save failed, for the save-error banner and toasts.
  const [saveError, setSaveError] = useState<unknown>(null);
  const [addLangOpen, setAddLangOpen] = useState(false);
  // The page whose settings dialog is open — independent of the active editor
  // page, so opening a page's settings from the tree does NOT switch what you're
  // editing.
  const [settingsForId, setSettingsForId] = useState<string | null>(null);
  // The field Page settings opens on, when a publish check's Fix asked for one.
  const [settingsField, setSettingsField] = useState<'title' | 'slug' | undefined>(undefined);
  const [langSettings, setLangSettings] = useState<Language | null>(null);
  // What's currently in sync with the server for the open page: its id + the
  // exact title/content we last loaded (or saved) and its revision stamp. Drives
  // re-seeding so the editor recovers when the server copy changes — without
  // clobbering edits — and pins autosaves to the page the draft was loaded from.
  const [conflictedPageId, setConflictedPageId] = useState<string | null>(null);
  const [conflictServer, setConflictServer] = useState<Page | null>(null);
  const [synced, setSynced] = useState<ServerSnapshot | null>(null);

  // Resizable left sidebar (persisted). Clamp to a sensible range.
  const [sidebarWidth, setSidebarWidth] = useState(260);
  useEffect(() => {
    try {
      const stored = Number(window.localStorage.getItem('nibleaf.editor.sidebarWidth'));
      setSidebarWidth(stored >= 200 && stored <= 520 ? stored : 260);
    } catch {
      // Keep the default width when storage is unavailable.
    }
  }, []);
  useEffect(() => {
    try {
      window.localStorage.setItem('nibleaf.editor.sidebarWidth', String(sidebarWidth));
    } catch {
      // Layout persistence is optional.
    }
  }, [sidebarWidth]);
  useEffect(() => {
    if (editorMode === 'markdown') return;
    try {
      window.localStorage.setItem('nibleaf.editor.contentMode', editorMode);
    } catch {
      // ignore storage failures (private mode etc.)
    }
  }, [editorMode]);
  // Collapse the page-tree sidebar to give the canvas full width (Mintlify-style;
  // the toggle lives in the editor toolbar, not a breadcrumb). Persisted.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  useEffect(() => {
    try {
      setSidebarCollapsed(window.localStorage.getItem('nibleaf.editor.sidebarCollapsed') === '1');
    } catch {
      // Keep navigation visible when storage is unavailable.
    }
  }, []);
  useEffect(() => {
    try {
      window.localStorage.setItem('nibleaf.editor.sidebarCollapsed', sidebarCollapsed ? '1' : '0');
    } catch {
      // ignore storage failures
    }
  }, [sidebarCollapsed]);
  // On narrow viewports the page tree behaves as an on-demand drawer instead
  // of permanently consuming the editor canvas.
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  // Which per-language sections are collapsed in the page tree. Persisted.
  const [collapsedLangs, setCollapsedLangs] = useState<Set<string>>(() => {
    if (typeof window === 'undefined') {
      return new Set();
    }
    try {
      const raw = window.localStorage.getItem('nibleaf.editor.collapsedLangs');
      return raw ? new Set(JSON.parse(raw) as string[]) : new Set();
    } catch {
      return new Set();
    }
  });
  const persistLangs = (set: Set<string>) => {
    try {
      window.localStorage.setItem('nibleaf.editor.collapsedLangs', JSON.stringify([...set]));
    } catch {
      // ignore storage failures
    }
  };
  const toggleLang = (id: string) => {
    const next = new Set(collapsedLangs);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    setCollapsedLangs(next);
    persistLangs(next);
  };
  // Adding a page/group to a collapsed language auto-expands it so the new node shows.
  const expandLang = (id: string) => {
    if (!collapsedLangs.has(id)) {
      return;
    }
    const next = new Set(collapsedLangs);
    next.delete(id);
    setCollapsedLangs(next);
    persistLangs(next);
  };

  // The page tree's language sections, in sidebar order, for the shared drag-and-drop.
  const treeLanguages = useMemo(
    () => orderedLanguages.map((lang) => ({ id: lang.id, label: lang.label, collapsed: collapsedLangs.has(lang.id) })),
    [orderedLanguages, collapsedLangs],
  );

  // The active page's language drives the editor/preview text direction.
  const activeLanguage = useMemo(() => languages?.find((l) => l.id === page?.languageId), [languages, page?.languageId]);
  const activeLangDir: 'ltr' | 'rtl' = activeLanguage?.direction === 'RTL' ? 'rtl' : 'ltr';
  // Only a page in another language than the default one has a source to compare with.
  const { data: translation } = usePageTranslation(projectId, activeLanguage?.isDefault === false ? page?.id : undefined);

  // Load the selected page into the local draft. Re-seed when switching pages, OR
  // when a NEWER server copy arrives while the draft is still clean (matches what
  // we last loaded/saved) — so an external update, a branch reload, or a
  // stale→fresh cache transition refreshes the editor without ever clobbering
  // unsaved edits. This runs during render (React's "adjust state while
  // rendering" pattern) rather than in an effect so no frame is ever committed
  // with a draft that belongs to a different page than `page`: the editor below
  // is keyed by page id and mounts straight onto the right document, and the
  // autosave effect can never observe the previous page's body under the new id.
  // The page editor serializes an edit only when typing pauses, the page is
  // saved, or something needs the text (P2-ED-005): `content` can lag the
  // document by an unserialized edit. `draftRef` follows each serialization at
  // once (`setEditorContent`), so a save or flush reads the current text.
  const editorDraftRef = useRef<EditorDraftHandle | null>(null);
  // Markdown the last save changed in blocks the writer did not edit.
  const [sourceRewrite, setSourceRewrite] = useState<readonly RewrittenPart[]>([]);
  const draftRef = useRef({ synced, draft: { title, content }, page });
  // The editor's last serialization, to tell its changes to `content` from others'.
  const editorEmittedRef = useRef<string | null>(null);
  const setEditorContent = (markdown: string) => {
    editorEmittedRef.current = markdown;
    draftRef.current = { ...draftRef.current, draft: { ...draftRef.current.draft, content: markdown } };
    setContent(markdown);
  };
  /** Bring an unserialized edit into the draft now. */
  const flushEditorDraft = () => editorDraftRef.current?.flush();
  // A copy older than this editor's own stored writes is never loaded back (#757).
  const supersededRef = useRef<(id: string, revision: string) => boolean>(() => false);
  const superseded = (revision: string) => (page ? supersededRef.current(page.id, revision) : false);
  // What the save queue knows of this editor's own writes, to tell its copies from another client's (#790).
  const ownWritesRef = useRef<(id: string) => OwnWrites>(() => ({}));
  const inFlightRef = useRef<(id: string) => boolean>(() => false);
  /**
   * A conflict raised for a copy that arrived while a write of the page was at
   * the server (#790): that copy may be the write's own, stored as other text
   * (normalized), which only its response tells. Saving pauses with the banner
   * at once, never silently; once the writes settle, the conflict is withdrawn
   * if the copy is one of their stored revisions after all.
   */
  const provisionalRef = useRef<{ id: string; revision: string | undefined; error: unknown } | null>(null);
  /**
   * The provisional conflict whose banner waits (#825): its copy may be a write
   * of ours at the server, stored with its links rewritten. Everything else
   * about the conflict stands (saving paused, the queue latched, guarded
   * actions held); only the banner waits until the write settles, a guarded
   * action is refused, or `OWN_WRITE_HOLD_MS` passes, whichever comes first.
   */
  const [heldConflict, setHeldConflict] = useState<unknown>(null);
  const sentWritesRef = useRef<(id: string) => Array<{ title: string; content: string; base?: string }>>(() => []);
  // The draft as of now, with an edit the editor has not serialized yet, once a fresher copy needs it.
  let currentDraft = { title, content };
  let hydration = nextHydration({ synced, draft: currentDraft, conflicted: conflictedPageId === page?.id }, page, superseded);
  if (hydration && synced?.id === hydration.id && editorDraftRef.current?.pending()) {
    // A fresher server copy arrived while the editor holds an edit `content`
    // doesn't have yet. Serialize it first: it makes the draft dirty, and a dirty
    // draft is never re-seeded over.
    flushEditorDraft();
    currentDraft = draftRef.current.draft;
    hydration = nextHydration({ synced, draft: currentDraft, conflicted: conflictedPageId === page?.id }, page, superseded);
  }
  // Another client's newer copy while the draft holds unsent changes: neither
  // loaded over them nor saved over it, but reviewed at once (#790).
  const foreignOver = (draft: { title: string; content: string }) =>
    !hydration &&
    Boolean(page) &&
    foreignCopyWhileDirty({ synced, draft, conflicted: conflictedPageId === page?.id }, page, superseded, page ? ownWritesRef.current(page.id) : {});
  let foreign = foreignOver(currentDraft);
  if (foreign && editorDraftRef.current?.pending()) {
    // `content` may lag the editor (an undo back to the loaded text not
    // serialized yet): decide on the draft as it is.
    flushEditorDraft();
    currentDraft = draftRef.current.draft;
    hydration = nextHydration({ synced, draft: currentDraft, conflicted: conflictedPageId === page?.id }, page, superseded);
    foreign = foreignOver(currentDraft);
  }
  if (foreign && page) {
    const conflict = foreignCopyConflict(page.id);
    provisionalRef.current = inFlightRef.current(page.id) ? { id: page.id, revision: page.updatedAt, error: conflict } : null;
    const copy = page;
    setHeldConflict(provisionalRef.current && sentWritesRef.current(page.id).some((write) => mayBeNormalizedWrite(copy, write)) ? conflict : null);
    setSaveError(conflict);
    setStatus('error');
    setConflictedPageId(page.id);
  }
  if (hydration) {
    setSynced(hydration);
    setTitle(hydration.title);
    setContent(hydration.content);
    setStatus('idle');
  }
  // A conflict under review keeps its banner and Review until it is resolved: no
  // other save outcome replaces that status (an older write landing after it, a
  // failure, going offline). A status that read "saved" would hide the review
  // while every save stays held back for it.
  if (page && conflictedPageId === page.id && status !== 'error' && status !== 'offline') setStatus('error');
  // The banner of a provisional conflict whose copy may be our own write waits for it (#825).
  const conflictHeld = heldConflict !== null && Boolean(page) && conflictedPageId === page?.id && saveError === heldConflict;
  useEffect(() => {
    if (heldConflict === null) return;
    const timer = setTimeout(() => setHeldConflict((current: unknown) => (current === heldConflict ? null : current)), OWN_WRITE_HOLD_MS);
    return () => clearTimeout(timer);
  }, [heldConflict]);
  // Each newer copy while the banner waits is told apart again: one that is not a
  // write of ours at the server, links aside, shows the banner now. The conflict
  // is withdrawn when the writes settle only if the latest copy is one they stored.
  const waiting = provisionalRef.current;
  if (conflictHeld && page && waiting?.id === page.id && page.updatedAt !== waiting.revision) {
    const copy = page;
    provisionalRef.current = { ...waiting, revision: page.updatedAt };
    if (!sentWritesRef.current(page.id).some((write) => mayBeNormalizedWrite(copy, write))) setHeldConflict(null);
  }

  const navigate = Route.useNavigate();
  // A deep link, so the "Open page" action on a finished draft also works after the editor was closed.
  const openPageForAi = useCallback(
    (id: string) => void navigate({ to: '/app/projects/$projectId/editor', params: { projectId }, search: { page: id } }),
    [navigate, projectId],
  );
  const proposeChange = (pageId: string) =>
    void navigate({ to: '/app/projects/$projectId/proposals/new', params: { projectId }, search: { pageId } });
  const aiAssistSession = useAiAssistSession({
    projectId,
    pageId: aiAssistPageId({ switching, activeId, loadedPageId: page?.id, syncedPageId: synced?.id }),
    pageTitle: title,
    content,
    onContentChange: setContent,
    openPage: openPageForAi,
  });
  const updatePageRef = useRef(updatePage);
  // Read the publish state straight from the query cache at save time: a publish
  // that just went live (or is still running) must stop the address from following
  // the title even before this component re-renders with the new answer.
  const addressFollowsTitleRef = useRef<(pageId: string) => boolean>(() => false);
  // The freshest server copy we know of (a save response can be newer than the
  // detail query, which refetches after it).
  const lastSavedRef = useRef<PageNode | null>(null);
  // The last draft the server refused for its size: the page, the revision it
  // was measured against, its text, and the refusal. Autosave does not send the
  // same text at the same revision again (it would fail the same way); the next
  // edit does, and Retry still can. A successful save or a new server revision
  // clears it: the same text may fit against another stored body.
  const tooLargeDraftRef = useRef<{ id: string; revision: string | undefined; title: string; content: string; error: unknown } | null>(null);
  // What decides whether a draft may be saved, for the lazy draft read below.
  const autosaveGateRef = useRef({ canEditContent, conflictedPageId, status });
  useLayoutEffect(() => {
    autosaveGateRef.current = { canEditContent, conflictedPageId, status };
  });
  useLayoutEffect(() => {
    draftRef.current = { synced, draft: { title, content }, page };
    updatePageRef.current = updatePage;
    addressFollowsTitleRef.current = (pageId: string) => addressFollowsTitle(queryClient, projectId, pageId);
  }, [synced, title, content, page, updatePage, queryClient, projectId]);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const saveQueue = useMemo(
    () =>
      createEditorSaveQueue(
        async (draft: PageDraft, write: QueuedWrite) => {
          const sameText = (other: { title: string; content: string }) => other.title === draft.title && other.content === draft.content;
          // This draft is the page's final one: the editor still shows it (with
          // any edit not serialized yet), or the author left the page and no
          // later draft of it is queued.
          const final = () => {
            if (draftRef.current.synced?.id === draft.id) {
              editorDraftRef.current?.flush();
              return draftRef.current.synced?.id === draft.id && sameText(draftRef.current.draft);
            }
            const queued = saveQueue.pendingDraft();
            return queued?.id !== draft.id || sameText(queued);
          };
          try {
            // An unpublished page's address keeps following its title.
            const server = freshestServerCopy(draft.id, draftRef.current.page, lastSavedRef.current);
            const slug = server
              ? titleSlugToFollow({
                  slug: server.slug,
                  serverTitle: server.title,
                  nextTitle: draft.title,
                  unpublished: addressFollowsTitleRef.current(draft.id),
                })
              : undefined;
            const send = (expectedUpdatedAt: string | undefined) =>
              updatePageRef.current.mutateAsync({
                pageId: draft.id,
                body: { expectedUpdatedAt, title: draft.title, content: draft.content, ...(slug ? { slug } : {}) },
              });
            /**
             * Take `page`, sent from `from`, as what the server holds: it stored
             * exactly that text, and replaces the editor's server copy unless the
             * editor moved on to a newer one (another client's, adopted while the
             * write was in flight): the write's precondition held, so it was
             * stored before that copy (#757). Returns what the server now holds.
             */
            const record = (page: Awaited<ReturnType<typeof send>>, from: string | undefined) => {
              lastSavedRef.current = page;
              tooLargeDraftRef.current = null;
              const stored: ServerSnapshot = { id: draft.id, title: page.title, content: page.content, updatedAt: page.updatedAt };
              const supersedes = (synced: ServerSnapshot | null) =>
                synced?.id === draft.id && (from === undefined || synced.updatedAt === undefined || synced.updatedAt === from);
              if (mounted.current) setSynced((synced) => (supersedes(synced) ? stored : synced));
              return supersedes(draftRef.current.synced) ? stored : draftRef.current.synced;
            };
            const first = await send(draft.expectedUpdatedAt);
            let saved = first;
            let base = draft.expectedUpdatedAt;
            // The server stored other text than this draft (it normalized it). While
            // the draft is still the page's final one, send it once more from the
            // revision just stored; if that is changed too, re-sending cannot
            // converge, so saving pauses for the author to review (#757).
            // A write from before a conflict review is not the final draft any more.
            if (!sameText(first) && !write.stale() && final()) {
              // The server holds `first` now, whatever happens to the retry: the
              // editor and the queue take it first, so the retry (or a draft
              // queued meanwhile) moves on from its revision.
              record(first, base);
              saveQueue.acknowledge(draft.id, base, first.updatedAt);
              base = first.updatedAt;
              saved = await send(base);
            }
            const holds = record(saved, base);
            if (!sameText(saved) && saved !== first) throw normalizedSaveConflict(draft.id);
            const latest = draftRef.current.draft;
            // A conflict under review keeps its status; so does one reviewed since this write was queued.
            if (mounted.current && holds?.id === draft.id && !write.stale() && autosaveGateRef.current.conflictedPageId !== draft.id) {
              setStatus(latest.title === holds.title && latest.content === holds.content ? 'saved' : 'saving');
            }
            return saved;
          } catch (error) {
            if (isPageTooLarge(error)) {
              tooLargeDraftRef.current = { id: draft.id, revision: draft.expectedUpdatedAt, title: draft.title, content: draft.content, error };
            }
            // A write queued before the author reviewed the page's conflict says
            // nothing about it now: its failure (a late 409 included) neither
            // re-raises the conflict nor shows an error.
            if (mounted.current && draftRef.current.synced?.id === draft.id && !write.stale()) {
              // An older write failing never replaces the conflict under review.
              if (autosaveGateRef.current.conflictedPageId !== draft.id) setSaveError(error);
              setStatus(navigator.onLine === false ? 'offline' : 'error');
              if (isEditorRevisionConflict(error)) setConflictedPageId(draft.id);
            }
            throw error;
          }
        },
        (saved) => saved.updatedAt,
        // What the server stored, so a repeat of a pending write's text is skipped only when it landed as sent (#735).
        (saved) => saved,
      ),
    [],
  );
  supersededRef.current = saveQueue.superseded;
  ownWritesRef.current = (id) => ({
    carries: (text) => saveQueue.carries(id, text),
    mayBeOwn: (copy) => saveQueue.ownRevision(id, copy.updatedAt),
  });
  inFlightRef.current = saveQueue.inFlight;
  sentWritesRef.current = saveQueue.sentWrites;
  // The signed-in account: unsaved drafts are kept and taken back as its own (#789).
  const owner = session?.user.id;
  const ownerRef = useRef(owner);
  const [, setWritesSettled] = useState(0);
  ownerRef.current = owner;
  /**
   * Queue a write, keeping track of it outside this editor (#789). If it fails
   * or is refused, at the server or in the queue, while no editor shows its page
   * (this one unmounted or moved to another page), its draft is kept for the
   * next editor of the page, unless a later write of the page was kept or
   * stored since, the page's conflict was reviewed since it was queued, or the
   * session changed.
   */
  const saveTracked = (draft: PageDraft) => {
    const ticket = unsavedDrafts.issue(ownerRef.current, draft.id);
    const resolution = saveQueue.resolution(draft.id);
    const result = saveQueue.save(draft);
    // A newer copy that arrived while a write was at the server is told apart
    // once it settles (#790): render again to look at it.
    const settledNow = () => {
      if (mounted.current) setWritesSettled((count) => count + 1);
      const provisional = provisionalRef.current;
      if (!provisional || provisional.id !== draft.id || saveQueue.inFlight(draft.id)) return;
      provisionalRef.current = null;
      // Told apart now: a banner waiting for it shows, unless it is withdrawn below.
      if (mounted.current) setHeldConflict((current: unknown) => (current === provisional.error ? null : current));
      // The copy was this editor's own write after all: nothing to review. The
      // queue lets the page's writes go on (a draft queued meanwhile is sent)
      // whatever the editor shows: unmounted, or with the review open, it is
      // retired all the same (unless the server raised a conflict of its own).
      if (!saveQueue.ownRevision(draft.id, provisional.revision) || !saveQueue.dropConflict(draft.id, provisional.error)) return;
      if (!mounted.current) return;
      setConflictServer((open) => (open?.id === draft.id ? null : open));
      setConflictedPageId((current) => (current === draft.id ? null : current));
      setSaveError(null);
      setStatus('saving');
    };
    result.then(settledNow, settledNow);
    if (ticket) {
      result.then(
        () => unsavedDrafts.stored(ticket),
        (error: unknown) => {
          const unseen = !mounted.current || draftRef.current.synced?.id !== draft.id;
          const reviewed = isSupersededWrite(error) || resolution !== saveQueue.resolution(draft.id);
          if (unseen && !reviewed) {
            unsavedDrafts.failed(ticket, { id: draft.id, title: draft.title, content: draft.content, base: saveQueue.baseFor(draft), error });
          } else unsavedDrafts.settled(ticket, !reviewed);
        },
      );
    }
    return result;
  };
  const saveTrackedRef = useRef(saveTracked);
  saveTrackedRef.current = saveTracked;
  const conflictHeldRef = useRef(false);
  conflictHeldRef.current = conflictHeld;
  // The session this editor opened in: nothing is kept for it once that session ends (#789).
  const sessionRef = useRef(unsavedDrafts.generation());
  // Closing the editor while a conflict's banner waits for our write (#825):
  // the author was never shown it, so the draft must not go with the editor.
  // It is queued behind that write, where the conflict still holds it: sent if
  // the write proves the copy ours (the conflict is withdrawn first), refused
  // otherwise, and then kept and brought back as a conflict by the next editor (#789).
  // Any draft but the copy the server holds is kept, even the text this editor
  // loaded: the server holds that no longer. Not after the session ended.
  useEffect(
    () => () => {
      const held = provisionalRef.current;
      if (!conflictHeldRef.current || !held || unsavedDrafts.generation() !== sessionRef.current) return;
      editorDraftRef.current?.flush();
      const { synced: currentSynced, draft, page: server } = draftRef.current;
      if (currentSynced?.id !== held.id || (server?.id === held.id && server.title === draft.title && server.content === draft.content)) return;
      saveTrackedRef.current({ id: held.id, ...draft, expectedUpdatedAt: currentSynced.updatedAt }).catch(() => undefined);
    },
    [],
  );
  // A draft of this page kept after an editor could not save it (#789) comes
  // back here once the page is loaded with no edit of this editor's own and no
  // write of the page is unsettled: as a conflict to review, or as the draft it
  // was, which autosave sends.
  const unsavedPageId = page?.id;
  const readUnsaved = () => (unsavedPageId && !unsavedDrafts.pending(owner, unsavedPageId) ? unsavedDrafts.peek(owner, unsavedPageId) : undefined);
  const unsaved = useSyncExternalStore(unsavedDrafts.subscribe, readUnsaved, readUnsaved);
  // The kept draft this editor took back. It stays kept until it is saved (a
  // later stored write of the page drops it) or its conflict is resolved, so
  // closing the editor before the review loses nothing (#799 review).
  const restoredRef = useRef<UnsavedDraft | null>(null);
  useEffect(() => {
    if (!unsaved || unsaved === restoredRef.current || !canEditContent || synced?.id !== unsaved.id) return;
    if (isDirty({ synced, draft: { title, content } }) || editorDraftRef.current?.pending() || saveQueue.hasPending()) return;
    const restore = restoreUnsavedDraft(unsaved, synced);
    if (!restore) {
      // The server holds it already.
      unsavedDrafts.take(owner, unsaved.id);
      return;
    }
    restoredRef.current = unsaved;
    setTitle(unsaved.title);
    setContent(unsaved.content);
    if (restore === 'conflict') {
      // Held like any conflict: nothing is written until the review resolves it.
      const conflict = isEditorRevisionConflict(unsaved.error) ? unsaved.error : restoredDraftConflict(unsaved.id);
      saveQueue.raiseConflict(unsaved.id, conflict);
      setSaveError(conflict);
      setStatus('error');
      setConflictedPageId(unsaved.id);
    }
  }, [unsaved, synced, title, content, canEditContent, saveQueue, owner]);
  // Closing the editor while a restored draft's conflict is unresolved: the
  // draft stays kept, with the author's edits since.
  useEffect(
    () => () => {
      const restored = restoredRef.current;
      if (!restored || autosaveGateRef.current.conflictedPageId !== restored.id) return;
      editorDraftRef.current?.flush();
      const { synced: currentSynced, draft } = draftRef.current;
      if (currentSynced?.id === restored.id) unsavedDrafts.revise(ownerRef.current, restored.id, draft);
    },
    [],
  );
  /** The page's conflict was resolved: a draft kept for it is settled by that review. */
  const forgetRestored = (id: string) => {
    unsavedDrafts.take(ownerRef.current, id);
    if (restoredRef.current?.id === id) restoredRef.current = null;
  };
  // A conflict, whoever found it, holds back the page's writes in the queue too,
  // as the server's does, until the review resolves it.
  useEffect(() => {
    if (conflictedPageId && isEditorRevisionConflict(saveError)) saveQueue.raiseConflict(conflictedPageId, saveError);
  }, [conflictedPageId, saveError, saveQueue]);
  // A refusal with its own fix (the page is too large) says so; other failures
  // keep the general "could not be saved" wording.
  const saveFailedMessage = (error: unknown) => (isPageTooLarge(error) ? friendlyErrorMessage(t, error, 'editor.saveError') : t('editor.saveError'));
  const saveErrorText = useMemo(
    () => (isPageTooLarge(saveError) ? friendlyErrorMessage(t, saveError, 'editor.saveError') : t('editor.saveError')),
    [saveError, t],
  );
  // Saved after a pause, at most every few seconds while typing goes on, and at
  // once when the window loses focus, the tab is hidden or the editor unmounts.
  // The queue settles status for every write, including flushes on unmount; the
  // throttle handles a failed write's rejection.
  const saveDraft = useSaveThrottle((draft: PageDraft) => saveTracked(draft), samePageDraft);
  // The draft a save or flush just sent after serializing the editor's edit: the
  // autosave effect then sees that very draft arrive, and must not queue it again.
  const sentRef = useRef<PageDraft | null>(null);
  // The draft the autosave effect saw last, to tell an editor serialization apart.
  const lastAutosaveInputRef = useRef<PageDraft | null>(null);
  /**
   * The draft to save now, read when a lazily paced save is due (see
   * `onEditorEdit`). Serializes the editor's pending edit first. Null when the
   * draft must not be saved, under the same rules as the autosave effect.
   */
  const readAutosaveDraft = (): PageDraft | null => {
    const before = draftRef.current.draft.content;
    flushEditorDraft();
    const { page: current, synced: currentSynced, draft } = draftRef.current;
    const gate = autosaveGateRef.current;
    const conflicted = gate.conflictedPageId === current?.id;
    if (!current || !gate.canEditContent || !shouldSaveDraft({ synced: currentSynced, draft, conflicted }, current, saveQueue.pendingDraft()))
      return null;
    const refused = tooLargeDraftRef.current;
    if (
      refused &&
      refused.id === current.id &&
      refused.revision === currentSynced?.updatedAt &&
      refused.title === draft.title &&
      refused.content === draft.content
    ) {
      return null;
    }
    const next: PageDraft = { id: current.id, ...draft, expectedUpdatedAt: currentSynced?.updatedAt };
    sentRef.current = draft.content === before ? null : next;
    return next;
  };
  /**
   * A keystroke in the page editor (P2-ED-005). The editor no longer serializes
   * the page for each one: the save is paced from the keystrokes' times, and the
   * draft is read when the save is due or a flush runs. Edge: undoing back to the
   * stored text and typing again before the editor serializes (a pause of
   * `DEFERRED_EMIT_IDLE_MS`) keeps the first change's time, where the draft was
   * clean in between before; a long burst may then save up to that much sooner.
   */
  const onEditorEdit = () => {
    const gate = autosaveGateRef.current;
    const current = draftRef.current.page;
    if (!current || !gate.canEditContent) return;
    saveDraft.maybeExecuteLazy(readAutosaveDraft);
    // As the autosave effect said when every keystroke changed `content`.
    if (gate.conflictedPageId !== current.id && draftRef.current.synced?.id === current.id && gate.status !== 'saving') {
      gate.status = 'saving';
      setStatus('saving');
    }
  };

  // Hydration pins every draft to its page, including intentional empty bodies.
  useEffect(() => {
    const editorDraft = editorDraftRef.current;
    if (editorDraft?.pending()) {
      // The editor holds an edit `content` doesn't have yet: bring it in first.
      // When it changes `content`, this effect runs again with it.
      editorDraft.flush();
      if (draftRef.current.draft.content !== content) return;
    }
    const input: PageDraft | null = page ? { id: page.id, title, content, expectedUpdatedAt: synced?.updatedAt } : null;
    const previousInput = lastAutosaveInputRef.current;
    lastAutosaveInputRef.current = input;
    const sent = sentRef.current;
    sentRef.current = null;
    // A write still in flight stores its own draft: undoing back to the stored
    // text then still needs saving after it (#728).
    if (
      !page ||
      !canEditContent ||
      !shouldSaveDraft({ synced, draft: { title, content }, conflicted: conflictedPageId === page.id }, page, saveQueue.pendingDraft())
    ) {
      // Undoing back to the server copy (with no other write pending) must cancel an older queued draft.
      saveDraft.cancel();
      if (!saveQueue.hasPending()) setStatus((current) => (current === 'saving' ? 'saved' : current));
      return;
    }
    const refused = tooLargeDraftRef.current;
    // Another page or a new server revision: that refusal no longer applies.
    if (refused && (refused.id !== page.id || refused.revision !== synced?.updatedAt)) tooLargeDraftRef.current = null;
    else if (refused && refused.title === title && refused.content === content) {
      // Still the text the server refused for its size, at the same revision:
      // keep the draft and the error, and wait for the next edit.
      saveDraft.cancel();
      setSaveError(refused.error);
      setStatus('error');
      return;
    }
    setStatus('saving');
    const draft = input as PageDraft;
    // Just sent by the save or flush that serialized it: nothing left to queue.
    if (sent && samePageDraft(sent, draft)) return;
    const serializedByEditor =
      content === editorEmittedRef.current &&
      previousInput !== null &&
      previousInput.id === draft.id &&
      previousInput.title === draft.title &&
      previousInput.expectedUpdatedAt === draft.expectedUpdatedAt;
    // The editor serialized edits whose keystrokes already paced the save: the
    // save keeps its time. Any other change is a new change, as before.
    if (serializedByEditor) saveDraft.settle(draft);
    else saveDraft.maybeExecute(draft);
  }, [title, content, page, synced, saveDraft, canEditContent, conflictedPageId, saveQueue.hasPending, saveQueue.pendingDraft]);

  const flushCurrentDraft = async () => {
    const before = draftRef.current.draft.content;
    flushEditorDraft();
    const serialized = draftRef.current.draft.content !== before;
    saveDraft.cancel();
    let current = draftRef.current;
    if (!current.page || current.synced?.id !== current.page.id) {
      await saveQueue.settled();
      return;
    }
    // A conflict under review: nothing is written until the author resolves it,
    // and navigating, publishing or previewing waits for that review, even with
    // a draft that compares clean (the server may hold another copy).
    if (conflictedPageId === current.page.id) {
      // Refused for it: a banner still waiting for our write shows now.
      setHeldConflict(null);
      throw isEditorRevisionConflict(saveError) ? saveError : restoredDraftConflict(current.page.id);
    }
    // The author can undo to the original value while an older save is still
    // in flight. Persist that final value after the request, even though it
    // currently compares clean with the old hydration snapshot.
    if (!shouldFlushDraft(current, current.page, saveQueue.hasPending(), status === 'error' || status === 'offline')) {
      await saveQueue.settled();
      return;
    }
    const pageId = current.page.id;
    // Typing while a slow request runs must also reach the server before a
    // navigation or publish can proceed.
    let fresh = serialized;
    while (true) {
      const snapshot: PageDraft = { id: pageId, ...current.draft, expectedUpdatedAt: current.synced?.updatedAt };
      if (fresh) sentRef.current = snapshot;
      setStatus('saving');
      await saveTracked(snapshot);
      // Typing during the request: serialize it, so the loop saves it too.
      const latest = draftRef.current.draft.content;
      flushEditorDraft();
      fresh = draftRef.current.draft.content !== latest;
      current = draftRef.current;
      if (current.page?.id !== snapshot.id || (current.draft.title === snapshot.title && current.draft.content === snapshot.content)) return;
      saveDraft.cancel();
    }
  };

  const transitionInFlight = useRef(false);
  const runAfterSavingDraft = async ({ action, onError }: { action: () => void; onError?: () => void }) => {
    if (transitionInFlight.current) return;
    transitionInFlight.current = true;
    try {
      await flushCurrentDraft();
      action();
    } catch (error) {
      toast.error(saveFailedMessage(error));
      onError?.();
    } finally {
      transitionInFlight.current = false;
    }
  };

  useBlocker({
    shouldBlockFn: async () => {
      flushEditorDraft();
      // Made a Viewer with unsaved changes: saving would be refused on every try,
      // so ask once. Staying keeps the text on screen to copy; leaving discards it.
      if (draftUnsavable(viewOnly, draftRef.current, draftRef.current.page)) {
        const discard = await confirm({
          title: t('editor.unsavableDraft.title'),
          description: t('editor.unsavableDraft.body'),
          confirmLabel: t('editor.unsavableDraft.discard'),
          cancelLabel: t('editor.unsavableDraft.keep'),
          destructive: true,
        });
        if (!discard) return true;
        saveDraft.cancel();
        return !(await guardConfigChanges());
      }
      try {
        await flushCurrentDraft();
        return !(await guardConfigChanges());
      } catch (error) {
        toast.error(saveFailedMessage(error));
        return true;
      }
    },
    enableBeforeUnload: () =>
      Boolean(editorDraftRef.current?.pending()) ||
      shouldAutosave(draftRef.current, draftRef.current.page) ||
      status === 'saving' ||
      configDirtySources.current.size > 0,
  });

  const configIsSaved = () => {
    if (configDirtySources.current.size === 0) return true;
    toast.error(t('editor.saveConfigFirst'));
    return false;
  };
  const preparePublish = async () => {
    if (!configIsSaved()) return false;
    await flushCurrentDraft();
    return configIsSaved();
  };

  // Ctrl/⌘+S, the key writers press out of habit: save the draft now and say so,
  // instead of the browser offering to save the web page. A failed save already
  // shows its own banner and status, so nothing more is said here.
  const saveNow = useEffectEvent(async () => {
    try {
      await flushCurrentDraft();
      setStatus((current) => (current === 'idle' ? 'saved' : current));
    } catch {
      // The save banner or the conflict review says what happened.
    }
  });
  // Ctrl/⌘+/ lists the editor's shortcuts (as in Google Docs).
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  useEffect(() => {
    if (view !== 'content' || !page || !canEditContent) return;
    // Ctrl/⌘+S runs after the page's own handlers: a dialog that saves its own
    // form (page settings) marks the key handled. It is matched by the physical
    // key too, so it works on an Arabic or Russian layout, where the key reads "س".
    const onSave = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.isComposing || event.defaultPrevented) return;
      if (event.key.toLowerCase() !== 's' && event.code !== 'KeyS') return;
      event.preventDefault();
      if (!event.repeat) void saveNow();
    };
    // Ctrl/⌘+/ is matched by the character, since "/" takes Shift on German and
    // French keyboards, and read before the page body, which would otherwise take
    // Ctrl+Shift+7 as a numbered list.
    const onShortcuts = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.isComposing || event.key !== '/') return;
      if (event.target instanceof Element && event.target.closest('[role="dialog"], [role="alertdialog"]')) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) setShortcutsOpen(true);
    };
    window.addEventListener('keydown', onSave);
    window.addEventListener('keydown', onShortcuts, true);
    return () => {
      window.removeEventListener('keydown', onSave);
      window.removeEventListener('keydown', onShortcuts, true);
    };
  }, [view, page, canEditContent]);

  const openDraftPreview = async () => {
    if (!configIsSaved()) return;
    // Open synchronously so browsers treat this as a user-initiated popup. We
    // navigate it only after the current draft is safely stored server-side.
    const previewWindow = window.open('about:blank', '_blank');
    if (!previewWindow) {
      toast.error(t('editor.previewPopupBlocked'));
      return;
    }
    previewWindow.opener = null;

    const previewUrl = draftPreviewHref(projectId, {
      branchId: activeBranchId ?? undefined,
      languageId: page?.languageId,
      pageId: page?.id,
    });

    try {
      await flushCurrentDraft();
      if (!configIsSaved()) {
        previewWindow.close();
        return;
      }
      previewWindow.location.replace(previewUrl);
    } catch {
      previewWindow.close();
      toast.error(t('editor.previewSaveError'));
    }
  };

  const branchScope = activeBranchId ? { branchId: activeBranchId } : {};
  // React Query's pending state only appears on the next render. The ref closes
  // the same-frame double-click window immediately, so a slow request can never
  // create two pages or groups from repeated clicks.
  const creationInFlight = useRef(false);
  const languageCodeOf = (languageId: string) => orderedLanguages.find((lang) => lang.id === languageId)?.code;
  /** Lock the canvas, save the page being left, then run the switch. */
  // The address names the page or group the writer opened (`?page=<id>`), as in
  // Notion and GitBook, so a reload, a copied address or a new tab opens it, not
  // the site's first page. Written when the writer opens one from the tree or
  // creates one, once the page being left is saved; an address that changed by
  // itself (Back, Forward, a link, a Fix) already names its page and is left as
  // is. It replaces the entry, so Back still leaves the editor, and drops what
  // belonged to the page before: its section, its scroll position, and a Fix.
  const addressFor = useRef<string | null>(null);
  const nameInAddress = (id: string) => {
    addressFor.current = id;
  };
  // Written once that page or group is on screen: writing it earlier, while the
  // new page loads, took focus away from its title as the writer typed.
  useEffect(() => {
    const id = addressFor.current;
    if (!id || switching || (page?.id !== id && selectedGroup?.id !== id)) return;
    addressFor.current = null;
    if (id === pageParam) return;
    handledPageParam.current = id;
    void navigate({
      to: '/app/projects/$projectId/editor',
      params: { projectId },
      search: (previous) => ({ ...previous, page: id, fix: undefined, fixTarget: undefined }),
      state: (previous) => ({ ...previous, editorScroll: undefined, editorKeepScroll: undefined }),
      replace: true,
      ignoreBlocker: true,
      hashScrollIntoView: false,
    });
  });
  const beginSwitch = (next: PendingSwitch, action: () => void) => {
    if (transitionInFlight.current) return;
    setPendingSwitch(next);
    void runAfterSavingDraft({ action, onError: () => setPendingSwitch(null) });
  };
  // True while a new page (not a group) is being created and its title will take focus.
  const bufferTitleKeys = useRef(false);
  const creationFocus = useRef<{ element: HTMLElement; label: string | null; text: string | null } | null>(null);
  const restoreCreationFocus = useRef(false);
  useLayoutEffect(() => {
    if (pendingSwitch || !restoreCreationFocus.current) return;
    restoreCreationFocus.current = false;
    const previous = creationFocus.current;
    const target = previous?.element.isConnected
      ? previous.element
      : [...document.querySelectorAll<HTMLElement>('[aria-label]')].find((element) =>
          previous?.label ? element.getAttribute('aria-label') === previous.label : false,
        );
    const replacement = target ?? [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === previous?.text);
    (replacement ?? document.getElementById('main-content'))?.focus();
  }, [pendingSwitch]);
  // Create a page (New page, Add a page inside, Duplicate) and open it. With
  // `focusTitle`, keys typed while it is created go into its title, which then
  // takes focus, so the new page is ready to name.
  const createAndOpen = <Created extends { id: string }>(
    create: (callbacks: { onSuccess: (created: Created) => void; onError: () => void; onSettled: () => void }) => void,
    options?: { focusTitle?: boolean; onCreated?: (created: Created) => void },
  ) => {
    if (creationInFlight.current || transitionInFlight.current) return;
    const focused = document.activeElement;
    creationFocus.current =
      focused instanceof HTMLElement ? { element: focused, label: focused.getAttribute('aria-label'), text: focused.textContent } : null;
    bufferTitleKeys.current = options?.focusTitle === true;
    beginSwitch({ kind: 'create' }, () => {
      creationInFlight.current = true;
      create({
        onSuccess: (created) => {
          setPendingSwitch({ kind: 'open', id: created.id });
          setSelectedId(created.id);
          nameInAddress(created.id);
          if (options?.focusTitle) {
            // The page list may be a drawer over the canvas (narrow screens, or
            // the focused Markdown layout): close it so the title that takes
            // focus is visible, without handing focus back to the drawer's button.
            setMobileSidebarOpen(false);
            setFocusedTreeOpen(false);
            setFocusTitleFor(created.id);
          }
          options?.onCreated?.(created);
        },
        onError: () => {
          setPendingSwitch(null);
          bufferTitleKeys.current = false;
          restoreCreationFocus.current = true;
        },
        onSettled: () => {
          creationInFlight.current = false;
        },
      });
    });
  };
  const addPage = (parentId: string | null, languageId: string) =>
    createAndOpen(
      (callbacks) =>
        createPage.mutate(
          // The placeholder is presentation only. The address follows the first
          // real title until the page is first published.
          {
            title: '',
            slug: 'untitled',
            parentId,
            languageId,
            ...branchScope,
          },
          callbacks,
        ),
      { focusTitle: true },
    );
  // A group only needs a name, so ask for it instead of opening every page setting.
  const addGroup = async (languageId: string) => {
    if (creationInFlight.current || transitionInFlight.current) return;
    const name = await prompt({
      title: t('editor.newGroup'),
      description: t('editor.groupNameHint'),
      label: t('editor.groupName'),
      initialValue: messageInLanguage('editor.newGroup', languageCodeOf(languageId), t),
      confirmLabel: t('editor.createGroup'),
    });
    if (!name) return;
    createAndOpen((callbacks) => createPage.mutate({ title: name.slice(0, 200), kind: 'GROUP', languageId, ...branchScope }, callbacks));
  };
  const openNode = (id: string) => {
    if (id === activeTreeId) return;
    beginSwitch({ kind: 'open', id }, () => {
      setSelectedId(id);
      nameInAddress(id);
    });
  };
  // Follow ?page= deep links (command palette, overview, publish issues) even when
  // the editor is already mounted. The first value seeds the selection; later
  // changes go through the same locked switch as a click in the page list, so the
  // page being left is saved first and can't receive keystrokes meant for the next.
  const handledPageParam = useRef(pageParam);
  // The page a deep link asked for, until it has loaded. The palette and overview
  // list default-version pages, so the link can point into another docs version
  // than the one on screen; follow the page's version then. Normal tree navigation
  // never sets this, so a page left over from the previous version can't flip back.
  const deepLinkedPageId = useRef<string | null>(pageParam ?? null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: react to the URL param only; openNode is recreated every render.
  useEffect(() => {
    if (!pageParam || pageParam === handledPageParam.current) return;
    handledPageParam.current = pageParam;
    deepLinkedPageId.current = pageParam;
    openNode(pageParam);
  }, [pageParam]);
  // A link in the page to another page of the site opens that page here, as a
  // ?page= deep link does (the page being left is saved first), in its own
  // history entry: Back returns to this page where it was scrolled. A link to a
  // section (`setup#install`) lands on that heading.
  const linkedPages = useLinkedPageHistory({ projectId, pageId: page?.id, canvas: () => canvasRef.current });
  const { data: openApi } = useOpenApiConfiguration(projectId);
  // The other docs versions' pages, loaded once a link may lead into one of them.
  const [linkVersionsWanted, setLinkVersionsWanted] = useState(false);
  const otherBranchIds = useMemo(
    () => (branches ?? []).filter((branch) => branch.id !== activeBranchId).map((branch) => branch.id),
    [branches, activeBranchId],
  );
  const otherVersions = useQueries({
    queries: (linkVersionsWanted ? otherBranchIds : []).map((id) => pagesQueryOptions(projectId, undefined, id)),
    combine: combineVersionPages,
  });
  const allVersionsLoaded = otherBranchIds.length === 0 || (linkVersionsWanted && otherVersions.complete);
  const linkSiteFor = useCallback(
    (pages: readonly PageNode[]) =>
      project && languages && branches && activeBranchId
        ? editorSiteSnapshot({ project, languages, branches, pages, branchId: activeBranchId, openApi })
        : null,
    [project, languages, branches, activeBranchId, openApi],
  );
  const linkSite = useMemo(
    () => (allPages ? linkSiteFor([...allPages, ...otherVersions.pages]) : null),
    [allPages, otherVersions.pages, linkSiteFor],
  );
  const editorLinks = useMemo<EditorLinks>(
    () => ({
      resolve: editorLinkResolver(linkSite, page?.id, { allVersions: allVersionsLoaded }),
      open: (id, section) => void linkedPages.open(id, section),
      href: linkedPages.href,
      loadVersions: () => setLinkVersionsWanted(true),
      resolveAsync: async (href) => {
        setLinkVersionsWanted(true);
        const lists = await Promise.all(otherBranchIds.map((id) => queryClient.ensureQueryData(pagesQueryOptions(projectId, undefined, id))));
        return editorLinkResolver(allPages ? linkSiteFor([...allPages, ...lists.flat()]) : null, page?.id)(href);
      },
    }),
    [linkSite, page?.id, allVersionsLoaded, linkedPages, projectId, otherBranchIds, queryClient, allPages, linkSiteFor],
  );
  useEffect(() => {
    const decision = deepLinkBranchDecision({ deepLinkedPageId: deepLinkedPageId.current, page, activeBranchId, branches });
    if (decision.kind === 'wait') return;
    deepLinkedPageId.current = null;
    if (decision.kind === 'switch') setActiveBranchId(decision.branchId);
  }, [page, activeBranchId, branches]);
  // ─── A publish check's Fix (P1-ED-002) ───────────────────────────────────────
  // `?fix=<code>&fixTarget=<evidence>` arrives with `?page=`. It is kept here
  // while the bar is up, and dropped from the address once arrival is done (a
  // replace, so a reload or Back doesn't land again). The same Fix pressed
  // again later (the publish sheet opens over this editor) lands again.
  const [fixArrival, setFixArrival] = useState<(PublishFixArrival & { key: number }) | null>(null);
  const handledFix = useRef<string | null>(null);
  useEffect(() => {
    if (!(fixParam && pageParam)) {
      handledFix.current = null;
      return;
    }
    const key = [pageParam, fixParam, fixTargetParam ?? ''].join('\u0000');
    if (handledFix.current === key) return;
    handledFix.current = key;
    setFixArrival((current) => ({ code: fixParam, target: fixTargetParam ?? null, pageId: pageParam, key: (current?.key ?? 0) + 1 }));
  }, [fixParam, fixTargetParam, pageParam]);
  // Same page, same scroll: rewriting the address never moves the page (linked-page-history).
  const rewriteSearch = useCallback(
    (search: (previous: Record<string, unknown>) => Record<string, unknown>) =>
      void navigate({
        to: '/app/projects/$projectId/editor',
        params: { projectId },
        search,
        hash: true,
        replace: true,
        ignoreBlocker: true,
        state: (previous) => ({ ...previous, editorKeepScroll: true }),
      }),
    [navigate, projectId],
  );
  const dropFixParams = useCallback(() => rewriteSearch((previous) => ({ ...previous, fix: undefined, fixTarget: undefined })), [rewriteSearch]);
  // The bar shows once the page (or group) it is about is on screen, and goes when the writer moves on.
  // It waits for the writer's access: the editor remounts once that is known, which would drop the landing.
  const fixOnScreen =
    fixArrival !== null &&
    !switching &&
    !permissionsPending &&
    (selectedGroup ? selectedGroup.id === fixArrival.pageId : page?.id === fixArrival.pageId && activeId === page.id);
  // The arrival that has been on screen: only that one goes when the page changes, never a newer one still on its way.
  const fixShownKey = useRef<number | null>(null);
  useEffect(() => {
    if (!fixArrival) return;
    if (fixOnScreen) fixShownKey.current = fixArrival.key;
    else if (fixShownKey.current === fixArrival.key) setFixArrival(null);
  }, [fixArrival, fixOnScreen]);
  // "Back to publish" sets `?publish=true`; while the editor is open that opens the sheet, and is dropped again.
  const [publishRequest, setPublishRequest] = useState(0);
  const handledPublishParam = useRef(publishParam);
  useEffect(() => {
    if (publishParam === handledPublishParam.current) return;
    handledPublishParam.current = publishParam;
    if (!publishParam) return;
    setPublishRequest((count) => count + 1);
    rewriteSearch((previous) => ({ ...previous, publish: undefined }));
  }, [publishParam, rewriteSearch]);
  const renameNode = (id: string, nextTitle: string, field: 'title' | 'sidebarTitle' = 'title') => {
    const node = (allPages ?? []).find((p) => p.id === id);
    // A page with its own sidebar title shows that name in the list, so renaming
    // the row changes that name (the page title stays as it is).
    if (field === 'sidebarTitle') {
      if (!node) return;
      updatePage.mutate(
        { pageId: id, body: { config: { ...node.config, sidebarTitle: nextTitle } } },
        { onError: (error) => toast.error(friendlyErrorMessage(t, error, 'editor.renameFailed')) },
      );
      return;
    }
    // The open page renames through its draft, so the editor and autosave agree.
    if (id === activeId && synced?.id === id) {
      setTitle(nextTitle);
      return;
    }
    if (!node) return;
    const slug = titleSlugToFollow({
      slug: node.slug,
      serverTitle: node.title,
      nextTitle,
      unpublished: addressFollowsTitle(queryClient, projectId, id),
    });
    updatePage.mutate(
      { pageId: id, body: { title: nextTitle, ...(slug ? { slug } : {}) } },
      { onError: (error) => toast.error(friendlyErrorMessage(t, error, 'editor.renameFailed')) },
    );
  };
  const renameGroup = async (group: PageNode) => {
    const name = await prompt({
      title: t('editor.rename'),
      label: t('editor.groupName'),
      initialValue: group.title,
      confirmLabel: t('editor.pageSettings.save'),
    });
    if (name && name !== group.title) renameNode(group.id, name.slice(0, 200));
  };
  const deleteNode = (id: string) => {
    const node = (allPages ?? []).find((p) => p.id === id);
    if (!node) return;
    const removed = subtreeIds(allPages ?? [], id);
    void deletePageFlow(node, {
      beforeDelete: flushCurrentDraft,
      onDeleted: () => {
        // Leave a deleted page (or a page inside a deleted group) for the first page.
        if (activeTreeId && removed.has(activeTreeId)) {
          setSelectedId(null);
          setSynced(null);
        }
      },
    });
  };
  // ─── Row menu actions (AUTH-38) ───────────────────────────────────────────────
  // Duplicate saves the page being edited first, so the copy has its latest
  // text, then opens the copy as creating a page does.
  const duplicateNode = (id: string) =>
    createAndOpen<Page>((callbacks) => duplicatePage.mutate(id, callbacks), {
      // A page's copy is ready to rename, as a new page is; a group has no title field.
      focusTitle: (allPages ?? []).find((p) => p.id === id)?.kind !== 'GROUP',
      onCreated: (created) => toast.success(t('editor.duplicated', { title: shownRowName(created, t('editor.untitled')) })),
    });
  // The page's address on the published site, as the reader builds it: the
  // live domain, the version prefix and the language (left out for the default one).
  const copyPageLink = async (id: string) => {
    const node = (allPages ?? []).find((p) => p.id === id);
    if (!node || node.kind === 'GROUP' || !project) return;
    // Readers open the LIVE address: a published page whose address the draft
    // changed (slug, parent or language) keeps its old one until the next publish.
    const live = pendingChanges?.changes.find((change) => change.id === id && change.status === 'modified')?.published;
    const liveLanguageId = live && orderedLanguages.find((language) => language.code === live.languageCode)?.id;
    const linked = live && liveLanguageId ? { ...node, path: live.path, languageId: liveLanguageId } : node;
    const url = pagePublicLink(projectId, linked, {
      slug: project.slug,
      primaryDomain: domains ? pickLiveDomain(domains)?.domain : undefined,
      languages: orderedLanguages,
      versionSlug: publishedVersionSlugFor(branches, node.branchId ?? activeBranchId),
    });
    if (!(await copyToClipboard(url))) {
      toast.error(t('settings.members.copyFailed'));
      return;
    }
    // A hidden page's address doesn't open on the published site; say so rather
    // than let the writer share a link that leads nowhere.
    toast.success(
      node.hidden
        ? t('editor.linkCopiedHidden')
        : pageNeverPublished(id, pendingChanges)
          ? t('editor.linkCopiedUnpublished')
          : t('editor.linkCopied'),
    );
  };
  const pageHref = useCallback((id: string) => `/app/projects/${encodeURIComponent(projectId)}/editor?page=${encodeURIComponent(id)}`, [projectId]);
  // Hidden pages stay in the editor and leave the site's navigation on the next
  // publish. Conditional on the revision the writer saw, like every page save;
  // the open page's draft is saved first so the two don't conflict.
  const toggleHidden = (id: string) =>
    void runAfterSavingDraft({
      action: () => {
        const node = (allPages ?? []).find((p) => p.id === id);
        if (!node) return;
        const latest = freshestServerCopy(id, node, freshestServerCopy(id, draftRef.current.page, lastSavedRef.current));
        const hidden = !node.hidden;
        updatePage.mutate(
          { pageId: id, body: { hidden, expectedUpdatedAt: latest?.updatedAt ?? node.updatedAt } },
          {
            onSuccess: () => {
              if (hidden) toast.success(t('editor.hiddenNotice', { title: shownRowName(node, t('editor.untitled')) }));
            },
            onError: (error) => toast.error(friendlyErrorMessage(t, error, 'editor.visibilityFailed')),
          },
        );
      },
    });

  // Raw Markdown is a focused workspace: the source editor gets the entire
  // application canvas while the page tree and comments/AI rail temporarily
  // disappear. Their persisted open/collapsed state is left untouched so the
  // previous layout returns when the author switches back to a visual mode.
  // The tree stays reachable through a toolbar button that floats it over the
  // canvas as a temporary overlay (never persisted; closed on page pick).
  const [focusedTreeOpen, setFocusedTreeOpen] = useState(false);
  const showPagesTrigger = useRef<HTMLButtonElement>(null);
  const restorePageTreeFocus = useRef(false);
  const closeFocusedTree = useCallback(() => {
    // Move focus before the tree becomes inert/aria-hidden. A page selected
    // below may briefly replace the toolbar with its loading state.
    showPagesTrigger.current?.focus();
    restorePageTreeFocus.current = true;
    setFocusedTreeOpen(false);
  }, []);
  const { markdownFocused, navigationCollapsed, treeOverlay, navigationHidden, showRail } = resolveEditorLayout({
    view,
    mode: effectiveMode,
    hasPage: Boolean(activeId && page),
    sidebarCollapsed,
    railOpen,
    focusedTreeOpen,
  });
  useEffect(() => {
    if (!markdownFocused) {
      setFocusedTreeOpen(false);
    }
  }, [markdownFocused]);
  useEffect(() => {
    if (restorePageTreeFocus.current && !treeOverlay && page && showPagesTrigger.current) {
      showPagesTrigger.current.focus();
      restorePageTreeFocus.current = false;
    }
  }, [treeOverlay, page]);
  useEffect(() => {
    if (!treeOverlay) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      // A dialog opened from the tree (page settings) handles its own Escape.
      if (event.key === 'Escape' && !event.defaultPrevented) {
        closeFocusedTree();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [treeOverlay, closeFocusedTree]);

  // Comments on the active page — anchored highlights in the editor + the rail.
  const { data: pageComments } = useComments(projectId, activeId ?? undefined);
  const commentMarkers = useMemo(
    () => (pageComments ?? []).filter((c) => c.anchor?.quote).map((c) => ({ id: c.id, quote: c.anchor?.quote ?? '', resolved: c.resolved })),
    [pageComments],
  );
  const toggleCommentMode = () => {
    const next = !commentMode;
    if (next) {
      setEditorMode('visual');
      // Below xl the rail is a sheet; it opens once a passage is picked, so the
      // page stays clickable while choosing what to comment on.
      if (wideLayout) setRailOpen(true);
      setRailTab('comments');
    } else {
      setPendingAnchor(null);
    }
    setCommentMode(next);
  };

  const pageTitleInput = (
    <PageTitleField
      label={t('editor.pageTitlePlaceholder')}
      placeholder={t('editor.untitled')}
      lang={activeLanguage?.code}
      // In visual mode the title sits outside the body that carries these.
      style={typographyVars(project?.config?.typography)}
      onChange={canEditContent ? setTitle : ignoreEdit}
      readOnly={!canEditContent}
      onEnter={() => focusBodyStart(canvasRef.current)}
      textareaRef={titleRef}
      value={title}
    />
  );
  // Writers start typing the title right after clicking "New page". Until the new
  // page's title takes focus (while the page is created, then loaded), keep those
  // keystrokes and hand them to the title instead of dropping them. Enter is kept
  // too: as in the title, it moves on to the body, which gets what follows it.
  const typedWhileCreating = useRef('');
  // After a kept Enter, keys are still kept until the body can take them.
  const [bodyPending, setBodyPending] = useState(false);
  const awaitingTitle = pendingSwitch?.kind === 'create' || focusTitleFor !== null || bodyPending;
  useEffect(() => {
    if (!awaitingTitle) return;
    typedWhileCreating.current = '';
    const onKeyDown = (event: KeyboardEvent) => {
      // Only for a new page whose title will take focus, and never for keys meant for
      // another control (command palette search, a rename field, a comment, a dialog).
      if (!bufferTitleKeys.current) return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="combobox"]')) return;
      if (event.key === 'Backspace') typedWhileCreating.current = typedWhileCreating.current.slice(0, -1);
      else if (event.key === 'Enter') typedWhileCreating.current += '\n';
      else if (event.key.length === 1) typedWhileCreating.current += event.key;
      else return;
      event.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [awaitingTitle]);

  // A new page opens with its placeholder title selected, so typing replaces it.
  useEffect(() => {
    if (!focusTitleFor || switching || page?.id !== focusTitleFor) return;
    const element = titleRef.current;
    if (!element) return;
    const buffered = typedWhileCreating.current.trimStart();
    const enter = buffered.indexOf('\n');
    const typed = enter < 0 ? buffered : buffered.slice(0, enter);
    setFocusTitleFor(null);
    if (enter >= 0) {
      // Enter was pressed: the title is done, and the body takes what follows,
      // including keys typed until it is ready (as Enter in the title does).
      element.value = typed;
      setTitle(typed);
      typedWhileCreating.current = buffered.slice(enter + 1);
      setBodyPending(true);
      moveTypedToBody(canvasRef.current, () => {
        const rest = typedWhileCreating.current;
        typedWhileCreating.current = '';
        setBodyPending(false);
        return rest;
      });
      return;
    }
    element.focus();
    typedWhileCreating.current = '';
    if (typed) {
      // Write the DOM value and caret synchronously so keys typed from now on land
      // after the buffered text; React then renders the same value.
      element.value = typed;
      element.setSelectionRange(typed.length, typed.length);
      setTitle(typed);
    } else {
      element.select();
    }
  }, [focusTitleFor, switching, page?.id]);

  const openRail = () => {
    if (wideLayout) setRailOpen(true);
    else setRailSheetOpen(true);
  };
  const railPanel = activeId ? (
    <Tabs value={railTab} onValueChange={(value) => setRailTab(value === 'ai' ? 'ai' : 'comments')} className="flex min-h-0 flex-1 flex-col">
      {aiTabs ? (
        <TabsList aria-busy={aiDraft ? undefined : true} className="m-2 self-start">
          <TabsTrigger value="comments">{t('editor.comments')}</TabsTrigger>
          {aiDraft ? (
            <TabsTrigger value="ai">{t('editor.ai')}</TabsTrigger>
          ) : (
            <Skeleton aria-hidden className="mx-2 h-5 w-12" data-testid="ai-tab-placeholder" />
          )}
        </TabsList>
      ) : null}
      <div className={cn('min-h-0 flex-1 overflow-y-auto p-4', aiTabs && 'pt-0')}>
        {railTab === 'comments' ? (
          <CommentsPanel
            pageId={activeId}
            projectId={projectId}
            pendingAnchor={pendingAnchor}
            onClearPending={() => setPendingAnchor(null)}
            activeCommentId={activeCommentId}
            onSelectComment={setActiveCommentId}
            commentMode={commentMode}
            readOnly={!canEditContent}
          />
        ) : (
          <AiAssist session={aiAssistSession} source={aiCapability.data} />
        )}
      </div>
    </Tabs>
  ) : null;
  const showBranchSwitcher = (branches?.length ?? 0) > 1;
  const [newVersionOpen, setNewVersionOpen] = useState(false);
  const newPageLanguageId = page?.languageId ?? selectedGroup?.languageId ?? defaultLanguageId;
  const newPageLanguage = orderedLanguages.find((lang) => lang.id === newPageLanguageId);

  return (
    <div className="flex h-dvh min-w-0 flex-col overflow-hidden">
      {/* Top bar — workspace controls (Mintlify-style): back + branch on the left,
          configure / preview / publish on the right. No breadcrumb. */}
      <header className="flex h-14 min-w-0 shrink-0 items-center gap-1.5 border-border border-b bg-background px-2 sm:gap-2.5 sm:px-3">
        <Link
          to="/app/projects/$projectId"
          params={{ projectId }}
          aria-label={t('editor.backToDashboard')}
          className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground pointer-coarse:min-h-10 pointer-coarse:min-w-10 pointer-coarse:justify-center"
          title={t('editor.backToDashboard')}
        >
          <ChevronLeft className="size-4 rtl:-scale-x-100" />
          {project?.name ? <span className="hidden max-w-[200px] truncate font-medium text-foreground text-sm sm:inline">{project.name}</span> : null}
        </Link>
        {view === 'content' ? (
          <>
            <Button
              size="icon-sm"
              variant="ghost"
              className="size-11 shrink-0 sm:hidden"
              aria-label={t('editor.showPages')}
              aria-expanded={treeOverlay || mobileSidebarOpen}
              onClick={() => {
                if (markdownFocused) setFocusedTreeOpen(true);
                else {
                  setSidebarCollapsed(false);
                  setMobileSidebarOpen(true);
                }
              }}
            >
              <PanelLeftOpen className="size-4 rtl:-scale-x-100" />
            </Button>
            <span className="min-w-0 flex-1 truncate font-medium text-sm sm:hidden" dir="auto">
              {title || t('editor.untitled')}
            </span>
          </>
        ) : (
          <>
            {/* Choosing a settings section closes the phone drawer; this reopens the section list. */}
            <Button
              size="icon-sm"
              variant="ghost"
              className="size-11 shrink-0 sm:hidden"
              aria-label={t('editor.showSidebar')}
              aria-expanded={mobileSidebarOpen}
              onClick={() => {
                setSidebarCollapsed(false);
                setMobileSidebarOpen(true);
              }}
            >
              <PanelLeftOpen className="size-4 rtl:-scale-x-100" />
            </Button>
            <span className="min-w-0 flex-1 truncate font-medium text-sm sm:hidden">{t('editor.config.heading')}</span>
          </>
        )}
        {/* Divider only once the project name is loaded — otherwise it dangles next to the chevron. */}
        {project?.name ? <span className="hidden h-5 w-px bg-border sm:block" /> : null}
        {/* Versions only matter once a site has more than one; until then the
            switcher stays out of the way ("New version" lives in the … menu). */}
        <BranchSwitcher
          projectId={projectId}
          branches={branches ?? []}
          activeBranchId={activeBranchId}
          beforeChange={flushCurrentDraft}
          hideTrigger={!showBranchSwitcher}
          createOpen={newVersionOpen}
          onCreateOpenChange={setNewVersionOpen}
          readOnly={!canEditContent}
          onSwitch={(id) => {
            void runAfterSavingDraft({
              action: () => {
                deepLinkedPageId.current = null;
                setActiveBranchId(id);
                setSelectedId(null);
                setSynced(null);
              },
            });
          }}
        />
        {view === 'content' && page && !switching ? (
          <SaveStatus state={conflictHeld ? 'saving' : status} publishState={pageState} unpublishedCount={pendingChanges?.changes.length ?? 0} />
        ) : null}
        <div className="ms-auto flex items-center gap-1 sm:gap-2">
          {viewOnly ? <ViewOnlyBadge /> : null}
          {canManageSettings ? (
            <Button
              aria-label={t('editor.mode.configuration')}
              size="sm"
              variant={view === 'config' ? 'secondary' : 'ghost'}
              className="hidden cursor-pointer sm:inline-flex"
              onClick={async () => {
                const nextView = view === 'config' ? 'content' : 'config';
                if (view === 'config' && !(await guardConfigChanges())) return;
                setView(nextView);
                if (nextView === 'config') {
                  setSidebarCollapsed(false);
                  setMobileSidebarOpen(true);
                }
              }}
            >
              <SlidersHorizontal className="size-3.5" /> <span className="hidden md:inline">{t('editor.mode.configuration')}</span>
            </Button>
          ) : null}
          <Button
            aria-label={t('project.preview')}
            onClick={() => void openDraftPreview()}
            size="sm"
            variant="outline"
            className="hidden cursor-pointer sm:inline-flex"
          >
            <Eye className="size-3.5" /> <span>{t('project.preview')}</span>
          </Button>
          {project ? (
            <PublishControl
              beforePublish={preparePublish}
              currentPage={
                page
                  ? {
                      path: page.path,
                      title: page.title,
                      languageCode: activeLanguage?.code,
                      versionSlug: publishedVersionSlugFor(branches, page.branchId ?? activeBranchId),
                    }
                  : undefined
              }
              initialPublishOpen={publishParam}
              openRequest={publishRequest}
              project={project}
            />
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  className="size-11 shrink-0 sm:hidden"
                  aria-label={t('editor.pageActions', { title: title || t('editor.untitled') })}
                />
              }
            >
              <MoreHorizontal className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuItem onClick={() => void openDraftPreview()}>
                <Eye /> {t('project.preview')}
              </DropdownMenuItem>
              {canManageSettings ? (
                <DropdownMenuItem
                  onClick={async () => {
                    if (view === 'config' && !(await guardConfigChanges())) return;
                    setView(view === 'config' ? 'content' : 'config');
                    setSidebarCollapsed(false);
                    setMobileSidebarOpen(true);
                  }}
                >
                  <SlidersHorizontal /> {t('editor.mode.configuration')}
                </DropdownMenuItem>
              ) : null}
              {page && view === 'content' && !switching ? (
                <>
                  {canEditContent ? (
                    <>
                      <DropdownMenuItem onClick={() => void runAfterSavingDraft({ action: () => setSettingsForId(page.id) })}>
                        <Settings2 /> {t('editor.pageSettings.title')}
                      </DropdownMenuItem>
                      <DropdownMenuCheckboxItem checked={commentMode} onCheckedChange={() => toggleCommentMode()}>
                        {t('editor.comments.mode')}
                      </DropdownMenuCheckboxItem>
                    </>
                  ) : null}
                  <DropdownMenuItem onClick={() => setRailSheetOpen((value) => !value)}>
                    <PanelRight /> {railLabel}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => void runAfterSavingDraft({ action: () => setHistoryForId(page.id) })}>
                    <History /> {t('editor.history.title')}
                  </DropdownMenuItem>
                  {translation?.source ? (
                    <DropdownMenuItem onClick={() => void runAfterSavingDraft({ action: () => setTranslationReviewForId(page.id) })}>
                      <Languages /> {t('editor.translation.review')}
                    </DropdownMenuItem>
                  ) : null}
                  {canProposePage ? (
                    <DropdownMenuItem onClick={() => void runAfterSavingDraft({ action: () => proposeChange(page.id) })}>
                      <FileDiff /> {t('proposals.propose')}
                    </DropdownMenuItem>
                  ) : null}
                  {canEditContent ? (
                    <DropdownMenuItem onClick={() => setShortcutsOpen(true)}>
                      <Keyboard />
                      <span className="flex-1">{t('shortcuts.title')}</span>
                      <DropdownMenuShortcut>{modShortcut('/')}</DropdownMenuShortcut>
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuCheckboxItem
                    checked={effectiveMode === 'wysiwyg'}
                    disabled={effectiveMode === 'markdown'}
                    onCheckedChange={(checked) => {
                      const next = checked ? 'wysiwyg' : 'visual';
                      setVisualMode(next);
                      setEditorMode(next);
                    }}
                  >
                    {t('editor.showToolbar')}
                  </DropdownMenuCheckboxItem>
                  <DropdownMenuItem
                    onClick={() => {
                      if (commentMode) toggleCommentMode();
                      setEditorMode(effectiveMode === 'markdown' ? visualMode : 'markdown');
                    }}
                  >
                    <Code2 /> {t(effectiveMode === 'markdown' ? 'editor.backToVisual' : 'editor.editSource')}
                  </DropdownMenuItem>
                  {!showBranchSwitcher && canEditContent ? (
                    <DropdownMenuItem onClick={() => setNewVersionOpen(true)}>
                      <Layers /> {t('editor.branch.new')}
                    </DropdownMenuItem>
                  ) : null}
                  {canEditContent ? (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive" onClick={() => deleteNode(page.id)}>
                        <Trash2 /> {t('editor.deletePage')}
                      </DropdownMenuItem>
                    </>
                  ) : null}
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>
      {viewOnly ? (
        <ViewOnlyBanner
          action={
            page && canProposePage ? (
              <Button
                nativeButton={false}
                render={<Link params={{ projectId }} search={{ pageId: page.id }} to="/app/projects/$projectId/proposals/new" />}
                size="sm"
                variant="outline"
              >
                {t('proposals.propose')}
              </Button>
            ) : undefined
          }
        />
      ) : null}
      {editAccess === 'unknown' ? <AccessUnknownBanner onRetry={() => void retryMembers()} retrying={membersFetching} /> : null}
      {siteNeverPublished && view === 'content' ? (
        <NeverPublishedBanner />
      ) : view === 'content' && page && !switching && pageState ? (
        <PagePublishStateBar state={pageState} />
      ) : null}

      {/* Editor grid: page-tree sidebar + canvas (+ comments rail). The single row is
          pinned to the container height (minmax(0,1fr)) so each column is bounded and
          its own overflow-y-auto scrolls — an implicit `auto` row would grow to the
          tallest column's content and break scrolling. */}
      <div
        className={cn(
          'relative grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)]',
          // The overlay leaves the grid (absolute), so the canvas must own the only column.
          !treeOverlay && 'lg:grid-cols-[var(--editor-sidebar)_1fr]',
          showRail && 'xl:grid-cols-[var(--editor-sidebar)_1fr_300px]',
        )}
        style={{ '--editor-sidebar': navigationCollapsed ? '0px' : `${sidebarWidth}px` } as CSSProperties}
      >
        {treeOverlay ? (
          <button
            type="button"
            aria-label={t('editor.hidePages')}
            className="absolute inset-0 z-20 cursor-default bg-background/40"
            onClick={closeFocusedTree}
          />
        ) : mobileSidebarOpen && !navigationHidden ? (
          <button
            type="button"
            aria-label={t('editor.hideSidebar')}
            className="absolute inset-0 z-20 cursor-default bg-background/60 lg:hidden"
            onClick={() => setMobileSidebarOpen(false)}
          />
        ) : null}
        <aside
          className={cn(
            'relative flex min-h-0 flex-col overflow-hidden border-border border-e bg-sidebar',
            // Below lg the tree is an on-demand drawer; in the focused Markdown layout
            // it is a drawer at every size (the grid column stays collapsed).
            treeOverlay
              ? 'absolute inset-y-0 start-0 z-30 w-[min(85vw,320px)] shadow-xl'
              : 'max-lg:absolute max-lg:inset-y-0 max-lg:start-0 max-lg:z-30 max-lg:w-[min(85vw,320px)] max-lg:shadow-xl lg:bg-sidebar/40',
            !mobileSidebarOpen && !treeOverlay && 'max-lg:hidden',
            navigationHidden && 'invisible pointer-events-none border-e-0',
          )}
          aria-hidden={navigationHidden}
          inert={navigationHidden}
        >
          {!navigationCollapsed ? <SidebarResizer onResize={setSidebarWidth} /> : null}
          {/* Sidebar header: section label + the collapse control (lives ON the sidebar). */}
          <div className="flex h-12 shrink-0 items-center justify-between border-border border-b ps-3 pe-1.5">
            <span className="font-semibold text-muted-foreground text-xs uppercase tracking-wider">
              {view === 'config' ? t('editor.config.heading') : t('editor.pages')}
            </span>
            <Button
              size="icon-xs"
              variant="ghost"
              className="cursor-pointer"
              onClick={() => {
                if (treeOverlay) {
                  closeFocusedTree();
                } else if (window.matchMedia('(max-width: 1023px)').matches) {
                  setMobileSidebarOpen(false);
                } else {
                  setSidebarCollapsed(true);
                }
              }}
              aria-label={treeOverlay ? t('editor.hidePages') : t('editor.hideSidebar')}
              title={treeOverlay ? t('editor.hidePages') : t('editor.hideSidebar')}
            >
              <PanelLeftClose className="size-3.5 rtl:-scale-x-100" />
            </Button>
          </div>

          <ScrollArea className="min-h-0 flex-1">
            <div className="space-y-1 px-2 py-2">
              {view === 'config' ? (
                canManageSettings ? (
                  <ConfigSectionList
                    active={configSection}
                    onSelect={async (section) => {
                      if (!canManageSettings || section === configSection || !(await guardConfigChanges())) return;
                      setConfigSection(section);
                      setMobileSidebarOpen(false);
                    }}
                  />
                ) : null
              ) : isPending ? (
                // The page canvas announces the loading status; this mirrors the tree.
                <div aria-busy="true" className="space-y-1.5 px-1 py-1.5">
                  <Skeleton aria-hidden className="mb-3 h-8 w-full" />
                  {TREE_SKELETON_WIDTHS.map((width) => (
                    <Skeleton aria-hidden className={cn('h-6', width)} key={width} />
                  ))}
                </div>
              ) : (
                <>
                  {newPageLanguage ? (
                    <Button
                      className="mb-2 w-full cursor-pointer justify-start"
                      disabled={!canEditContent || createPage.isPending || switching}
                      title={viewOnly ? t('access.viewOnly.action') : undefined}
                      onClick={() => {
                        expandLang(newPageLanguage.id);
                        addPage(null, newPageLanguage.id);
                      }}
                      size="sm"
                      variant="outline"
                    >
                      <Plus className="size-4" />
                      <span className="truncate">
                        {orderedLanguages.length > 1 ? t('editor.newPageIn', { language: newPageLanguage.label }) : t('editor.newPage')}
                      </span>
                    </Button>
                  ) : null}
                  <PageTreeDndProvider
                    pages={allPages ?? []}
                    languages={treeLanguages}
                    dir={uiDir}
                    readOnly={!canEditContent}
                    moving={reorderPages.isPending}
                    onExpandLanguage={expandLang}
                    onMove={(move) =>
                      reorderPages.mutateAsync(move, { onError: (error) => toast.error(friendlyErrorMessage(t, error, 'editor.reorderFailed')) })
                    }
                  >
                    {orderedLanguages.map((lang) => {
                      const dir = lang.direction === 'RTL' ? 'rtl' : 'ltr';
                      const langPages = pagesByLanguage.get(lang.id) ?? [];
                      const langCollapsed = collapsedLangs.has(lang.id);
                      return (
                        <div key={lang.id} className="mb-2">
                          {/* Language section header — click the label to collapse/expand. It is
                              also where a page dragged from another language lands at the top level. */}
                          <LanguageDropTarget languageId={lang.id}>
                            <div className="group flex items-center justify-between rounded-md px-1 py-1.5 hover:bg-muted/40">
                              <button
                                type="button"
                                onClick={() => toggleLang(lang.id)}
                                aria-expanded={!langCollapsed}
                                title={langCollapsed ? t('editor.expand') : t('editor.collapse')}
                                className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-start font-semibold text-foreground text-xs"
                              >
                                <ChevronRight
                                  className={cn(
                                    'size-3.5 shrink-0 text-muted-foreground transition-transform',
                                    langCollapsed ? 'rtl:rotate-180' : 'rotate-90',
                                  )}
                                />
                                <Languages className="size-3.5 shrink-0 text-muted-foreground" />
                                {/* The label owns the row's flexible space: the code lives in its
                                tooltip and the badge never shrinks, so "English" only truncates
                                when the sidebar is genuinely too narrow for it. */}
                                {/* Only the name takes the language's direction, so an Arabic row
                                  stays aligned with the rest of an English sidebar (and vice versa). */}
                                <span className="min-w-0 truncate" dir={dir} title={`${lang.label} (${lang.code})`}>
                                  {lang.label}
                                </span>
                                {lang.isDefault ? (
                                  <span className="shrink-0 rounded bg-accent px-1.5 py-0.5 font-medium text-accent-foreground text-xs leading-none">
                                    {t('editor.default')}
                                  </span>
                                ) : null}
                              </button>
                              <div
                                className={cn(
                                  'flex shrink-0 gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100',
                                  !canEditContent && 'hidden',
                                )}
                              >
                                <Button
                                  size="icon-xs"
                                  variant="ghost"
                                  className="cursor-pointer"
                                  onClick={() => setLangSettings(lang)}
                                  aria-label={t('editor.langSettings.settings')}
                                  title={t('editor.langSettings.settings')}
                                >
                                  <Settings2 className="size-3" />
                                </Button>
                                <Button
                                  size="icon-xs"
                                  variant="ghost"
                                  className="cursor-pointer"
                                  onClick={() => {
                                    expandLang(lang.id);
                                    void addGroup(lang.id);
                                  }}
                                  aria-label={t('editor.newGroup')}
                                  title={t('editor.newGroup')}
                                  disabled={createPage.isPending || switching}
                                >
                                  <FolderPlus className="size-3" />
                                </Button>
                                <Button
                                  size="icon-xs"
                                  variant="ghost"
                                  className="cursor-pointer"
                                  onClick={() => {
                                    expandLang(lang.id);
                                    addPage(null, lang.id);
                                  }}
                                  aria-label={t('editor.newPageIn', { language: lang.label })}
                                  title={t('editor.newPageIn', { language: lang.label })}
                                  disabled={createPage.isPending || switching}
                                >
                                  <Plus className="size-3" />
                                </Button>
                              </div>
                            </div>

                            {!langCollapsed && langPages.length === 0 ? (
                              <p className="px-2 py-1 text-muted-foreground/70 text-xs">{t('editor.noPagesYet')}</p>
                            ) : null}
                          </LanguageDropTarget>

                          {/* This language's page tree — Notion-style drag-and-drop. Its rows follow
                              the dashboard's direction; only each title follows its own script. */}
                          {langPages.length === 0 ? null : (
                            <SortablePageTree
                              languageId={lang.id}
                              activeId={activeTreeId}
                              onSelect={(id) => {
                                if (treeOverlay) closeFocusedTree();
                                setMobileSidebarOpen(false);
                                setFocusedTreeOpen(false);
                                openNode(id);
                              }}
                              onAddChild={(parentId) => addPage(parentId, lang.id)}
                              onSettings={(id) => void runAfterSavingDraft({ action: () => setSettingsForId(id) })}
                              onRename={renameNode}
                              onDelete={deleteNode}
                              onDuplicate={duplicateNode}
                              onCopyLink={(id) => void copyPageLink(id)}
                              onMoveTo={setMoveForId}
                              onToggleHidden={toggleHidden}
                              pageHref={pageHref}
                              creating={createPage.isPending || duplicatePage.isPending}
                            />
                          )}
                        </div>
                      );
                    })}
                    {(() => {
                      const moving = moveForId && canEditContent ? (allPages ?? []).find((p) => p.id === moveForId) : undefined;
                      return moving ? (
                        <MovePageDialog
                          key={moving.id}
                          page={moving}
                          pages={allPages ?? []}
                          languages={orderedLanguages}
                          onMove={(move) => reorderPages.mutateAsync(move)}
                          onClose={() => setMoveForId(null)}
                        />
                      ) : null;
                    })()}
                  </PageTreeDndProvider>

                  {/* Add a language */}
                  {canEditContent ? (
                    <button
                      type="button"
                      onClick={() => setAddLangOpen(true)}
                      className="mt-2 flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-muted-foreground text-sm hover:bg-muted hover:text-foreground"
                    >
                      <Plus className="size-3.5" /> {t('editor.addLanguage')}
                    </button>
                  ) : null}
                </>
              )}
            </div>
          </ScrollArea>
          {view === 'config' || isPending ? null : (
            <div className="shrink-0 border-border border-t px-2 py-1.5">
              <PageTrashButton branchId={activeBranchId ?? undefined} canEdit={canEditContent} languages={orderedLanguages} projectId={projectId} />
            </div>
          )}
          <EditorShortcutsDialog onOpenChange={setShortcutsOpen} open={shortcutsOpen} />
          {historyForId && historyTarget?.id === historyForId ? (
            <Suspense fallback={null}>
              <PageHistoryPanel
                key={historyForId}
                projectId={projectId}
                page={historyTarget}
                canRestore={canEditContent}
                onClose={() => setHistoryForId(null)}
                onRestored={(saved) => {
                  setHistoryForId(null);
                  if (selectedGroup) return;
                  saveDraft.cancel();
                  saveQueue.resolveConflict(saved.id, saved.updatedAt);
                  forgetRestored(saved.id);
                  lastSavedRef.current = saved;
                  setTitle(saved.title);
                  setContent(saved.content);
                  setSynced({ id: saved.id, title: saved.title, content: saved.content, updatedAt: saved.updatedAt });
                  setConflictedPageId(null);
                  setStatus('saved');
                }}
              />
            </Suspense>
          ) : null}
          {translation?.source && page && translationReviewForId === page.id ? (
            <Suspense fallback={null}>
              <TranslationReviewPanel
                key={page.id}
                canReview={canEditContent}
                onClose={() => setTranslationReviewForId(null)}
                onOpenSource={(sourcePageId) => {
                  setTranslationReviewForId(null);
                  openNode(sourcePageId);
                }}
                pageId={page.id}
                projectId={projectId}
                translation={{ ...translation, source: translation.source }}
              />
            </Suspense>
          ) : null}
          <AddLanguageDialog projectId={projectId} open={addLangOpen} onOpenChange={setAddLangOpen} onCreated={() => setAddLangOpen(false)} />
          {langSettings ? (
            <LanguageSettingsDialog
              projectId={projectId}
              language={langSettings}
              open={Boolean(langSettings)}
              onOpenChange={(o) => !o && setLangSettings(null)}
            />
          ) : null}
          {settingsForId
            ? (() => {
                const target = (allPages ?? []).find((p) => p.id === settingsForId);
                // A save can finish before the tree refetch. Use its current
                // title so saving settings cannot restore the stale tree title.
                const settingsPage = target && synced?.id === target.id ? { ...target, title: synced.title } : target;
                return settingsPage ? (
                  <PageSettingsDialog
                    projectId={projectId}
                    page={settingsPage}
                    // While publish state is unknown, assume the page may be live, so changing its address still warns.
                    published={!pageNeverPublished(settingsPage.id, pendingChanges)}
                    languages={orderedLanguages}
                    pages={allPages ?? []}
                    open
                    initialField={settingsField}
                    onOpenChange={(o) => {
                      if (o) return;
                      setSettingsForId(null);
                      setSettingsField(undefined);
                    }}
                  />
                ) : null;
              })()
            : null}
        </aside>

        {/* The one main landmark, for every canvas state (configuration, loading,
            group, page, empty): "Skip to main content" lands here. */}
        <main className="flex min-h-0 min-w-0 flex-col outline-none" id="main-content" tabIndex={-1}>
          {view === 'content' && fixArrival && fixOnScreen ? (
            <PublishFixBar
              key={fixArrival.key}
              arrival={fixArrival}
              canvas={() => canvasRef.current}
              group={Boolean(selectedGroup)}
              markdown={() => {
                flushEditorDraft();
                return draftRef.current.draft.content;
              }}
              onEditSource={
                canEditContent
                  ? () => {
                      if (commentMode) toggleCommentMode();
                      setEditorMode('markdown');
                    }
                  : undefined
              }
              onBackToPublish={() => rewriteSearch((previous) => ({ ...previous, publish: true }))}
              onDismiss={() => setFixArrival(null)}
              onFocusTitle={() => {
                const element = titleRef.current;
                element?.focus();
                element?.select();
              }}
              onHandled={dropFixParams}
              onOpenSettings={(field) => {
                if (!canEditContent) return;
                setSettingsField(field);
                setSettingsForId(fixArrival.pageId);
              }}
            />
          ) : null}
          {/* Main area: site configuration */}
          {view === 'config' ? (
            <ConfigCanvas
              canManage={canManageSettings}
              permissionsPending={permissionsPending}
              onBackToWriting={() => setView('content')}
              project={project}
              reportDirty={reportConfigDirty}
              section={configSection}
            />
          ) : switching ? (
            // Locked while switching or creating: the page being left is gone from
            // the screen, so nothing typed now can end up in it.
            <PageCanvasSkeleton status={pendingSwitch?.kind === 'create' ? t('editor.creatingPage') : t('editor.openingPage')} />
          ) : isPending ? (
            // The page tree is still loading: don't offer "No page selected" yet.
            <PageCanvasSkeleton status={t('common.loading')} />
          ) : selectedGroup ? (
            <GroupCanvas
              addingPage={createPage.isPending}
              group={selectedGroup}
              onAddPage={() => selectedGroup.languageId && addPage(selectedGroup.id, selectedGroup.languageId)}
              onDelete={() => deleteNode(selectedGroup.id)}
              onOpenSettings={() => void runAfterSavingDraft({ action: () => setSettingsForId(selectedGroup.id) })}
              onOpenHistory={() => void runAfterSavingDraft({ action: () => setHistoryForId(selectedGroup.id) })}
              onRename={() => void renameGroup(selectedGroup)}
              readOnly={!canEditContent}
            />
          ) : pageLoadFailed ? (
            <PageLoadFailedCanvas
              error={pageQuery.error}
              onRetry={() => void pageQuery.refetch()}
              onShowPages={() => {
                setSidebarCollapsed(false);
                setMobileSidebarOpen(true);
              }}
              retrying={pageQuery.isFetching}
              sidebarCollapsed={sidebarCollapsed}
            />
          ) : activeId && !page ? (
            <PageCanvasSkeleton status={t('editor.openingPage')} />
          ) : activeId && page ? (
            /* Main area: page editor */
            <section className="flex min-h-0 min-w-0 flex-1 flex-col">
              {(status === 'error' || status === 'offline') && !conflictHeld ? (
                <div
                  role="alert"
                  className="flex flex-wrap items-center gap-3 border-destructive/30 border-b bg-destructive/5 px-4 py-3 text-destructive text-sm"
                >
                  <TriangleAlert className="size-4 shrink-0" />
                  <span className="min-w-0 flex-1">
                    {conflictedPageId === page.id ? t('editor.conflict.body') : status === 'offline' ? t('site.aiOffline') : saveErrorText}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      if (conflictedPageId !== page.id) {
                        void runAfterSavingDraft({ action: () => undefined });
                        return;
                      }
                      // The review compares the current text: serialize a pending edit first.
                      flushEditorDraft();
                      void pageQuery
                        .refetch()
                        .then((result) => {
                          if (result.data) setConflictServer(result.data);
                        })
                        .catch(() => toast.error(t('editor.saveError')));
                    }}
                  >
                    {t(conflictedPageId === page.id ? 'editor.conflict.review' : 'editor.retrySave')}
                  </Button>
                  {conflictServer?.id === page.id ? (
                    <EditorConflictDialog
                      server={conflictServer}
                      draft={{ title, content }}
                      onClose={(merged) => {
                        setTitle(merged.title);
                        setContent(merged.content);
                        setConflictServer(null);
                      }}
                      onResolve={(merged) => {
                        saveDraft.cancel();
                        saveQueue.resolveConflict(page.id, conflictServer.updatedAt);
                        forgetRestored(page.id);
                        lastSavedRef.current = conflictServer;
                        setSynced({ id: page.id, title: conflictServer.title, content: conflictServer.content, updatedAt: conflictServer.updatedAt });
                        setTitle(merged.title);
                        setContent(merged.content);
                        setConflictedPageId(null);
                        setConflictServer(null);
                        setStatus('idle');
                      }}
                    />
                  ) : null}
                </div>
              ) : null}
              {/* Editor toolbar: re-expand affordance (when the sidebar is collapsed) + the
              document mode/view controls. */}
              <div className="hidden min-h-12 flex-wrap items-center gap-1 border-border border-b px-2 py-1.5 sm:flex sm:gap-2 sm:px-4 sm:py-0">
                {markdownFocused ? (
                  // The focused layout hides the tree; this floats it over the canvas so
                  // the author can still switch pages without leaving Markdown mode.
                  <Button
                    ref={showPagesTrigger}
                    size="icon-sm"
                    variant="ghost"
                    className="cursor-pointer"
                    onClick={() => setFocusedTreeOpen(true)}
                    aria-expanded={treeOverlay}
                    aria-label={t('editor.showPages')}
                    title={t('editor.showPages')}
                  >
                    <PanelLeftOpen className="size-4 rtl:-scale-x-100" />
                  </Button>
                ) : !mobileSidebarOpen ? (
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    className={cn('cursor-pointer', !sidebarCollapsed && 'lg:hidden')}
                    onClick={() => {
                      setSidebarCollapsed(false);
                      setMobileSidebarOpen(true);
                    }}
                    aria-label={t('editor.showSidebar')}
                    title={t('editor.showSidebar')}
                  >
                    <PanelLeftOpen className="size-4 rtl:-scale-x-100" />
                  </Button>
                ) : null}
                {effectiveMode === 'markdown' ? (
                  <Button size="sm" variant="secondary" className="ms-auto cursor-pointer" onClick={() => setEditorMode(visualMode)}>
                    <Pencil className="size-3.5" /> {t('editor.backToVisual')}
                  </Button>
                ) : (
                  <span className="ms-auto" />
                )}
                <Button
                  size="sm"
                  variant={commentMode ? 'secondary' : 'ghost'}
                  aria-pressed={commentMode}
                  hidden={!canEditContent}
                  aria-label={commentMode ? t('editor.comments.commenting') : t('editor.comments.mode')}
                  className={cn('cursor-pointer', commentMode && 'bg-amber-500/15 text-amber-800 ring-1 ring-amber-500/35 dark:text-amber-300')}
                  onClick={toggleCommentMode}
                  title={t('editor.comments.modeHint')}
                >
                  <MessageSquare className="size-4" />
                  <span className="hidden md:inline">{commentMode ? t('editor.comments.commenting') : t('editor.comments.mode')}</span>
                </Button>
                {!markdownFocused ? (
                  <Button
                    aria-label={railLabel}
                    aria-pressed={wideLayout ? railOpen : railSheetOpen}
                    className="cursor-pointer"
                    onClick={() => (wideLayout ? setRailOpen((v) => !v) : setRailSheetOpen((v) => !v))}
                    size="icon-sm"
                    title={railLabel}
                    variant={(wideLayout ? railOpen : railSheetOpen) ? 'secondary' : 'ghost'}
                  >
                    <PanelRight className="size-4 rtl:-scale-x-100" />
                  </Button>
                ) : null}
                <Button
                  size="icon-sm"
                  variant="ghost"
                  className="cursor-pointer"
                  hidden={!canEditContent}
                  onClick={() => activeId && void runAfterSavingDraft({ action: () => setSettingsForId(activeId) })}
                  aria-label={t('editor.pageSettings.title')}
                  title={t('editor.pageSettings.title')}
                >
                  <Settings2 className="size-4" />
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        className="cursor-pointer"
                        hidden={!canEditContent}
                        aria-label={t('editor.moreActions')}
                        title={t('editor.moreActions')}
                      />
                    }
                  >
                    <MoreHorizontal className="size-4" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-64">
                    <DropdownMenuItem onClick={() => void runAfterSavingDraft({ action: () => setHistoryForId(page.id) })}>
                      <History /> {t('editor.history.title')}
                    </DropdownMenuItem>
                    {translation?.source ? (
                      <DropdownMenuItem onClick={() => void runAfterSavingDraft({ action: () => setTranslationReviewForId(page.id) })}>
                        <Languages /> {t('editor.translation.review')}
                      </DropdownMenuItem>
                    ) : null}
                    {canProposePage ? (
                      <DropdownMenuItem onClick={() => void runAfterSavingDraft({ action: () => proposeChange(page.id) })}>
                        <FileDiff /> {t('proposals.propose')}
                      </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuItem onClick={() => setShortcutsOpen(true)}>
                      <Keyboard />
                      <span className="flex-1">{t('shortcuts.title')}</span>
                      <DropdownMenuShortcut>{modShortcut('/')}</DropdownMenuShortcut>
                    </DropdownMenuItem>
                    <DropdownMenuCheckboxItem
                      checked={effectiveMode === 'wysiwyg'}
                      disabled={effectiveMode === 'markdown'}
                      onCheckedChange={(checked) => {
                        const next = checked ? 'wysiwyg' : 'visual';
                        setVisualMode(next);
                        setEditorMode(next);
                      }}
                    >
                      {t('editor.showToolbar')}
                    </DropdownMenuCheckboxItem>
                    <DropdownMenuItem
                      onClick={() => {
                        if (commentMode) toggleCommentMode();
                        setEditorMode(effectiveMode === 'markdown' ? visualMode : 'markdown');
                      }}
                    >
                      <Code2 />
                      <span className="flex min-w-0 flex-col">
                        <span>{effectiveMode === 'markdown' ? t('editor.backToVisual') : t('editor.editSource')}</span>
                        {effectiveMode === 'markdown' ? null : <span className="text-muted-foreground text-xs">{t('editor.editSourceHint')}</span>}
                      </span>
                    </DropdownMenuItem>
                    {!showBranchSwitcher ? (
                      <DropdownMenuItem onClick={() => setNewVersionOpen(true)}>
                        <Layers /> {t('editor.branch.new')}
                      </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onClick={() => deleteNode(page.id)}>
                      <Trash2 /> {t('editor.deletePage')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>

              <div
                ref={canvasRef}
                className={cn(
                  'min-h-0 flex-1',
                  effectiveMode === 'markdown'
                    ? 'flex flex-col overflow-hidden'
                    : effectiveMode === 'wysiwyg'
                      ? 'flex flex-col overflow-hidden'
                      : 'overflow-y-auto px-4 py-6 sm:px-7 sm:py-8',
                )}
              >
                {unsupportedTags.length > 0 && effectiveMode !== 'markdown' ? (
                  <div
                    className={cn(
                      'flex items-start gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-amber-700 text-sm leading-snug dark:text-amber-300',
                      effectiveMode === 'wysiwyg' ? 'mx-4 mt-4 sm:mx-7' : 'mx-auto mb-5 max-w-[720px]',
                    )}
                    role="status"
                  >
                    <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                    <p>{t('editor.unsupportedMdx.banner', { tags: unsupportedTags.join(', ') })}</p>
                  </div>
                ) : null}
                {/* Visual mode keeps its reading measure. Rich Text and Markdown
                render their toolbar and title inside their full-height canvas. */}
                {effectiveMode === 'visual' ? <div className="mx-auto max-w-[720px]">{pageTitleInput}</div> : null}
                {effectiveMode === 'visual' || effectiveMode === 'wysiwyg' ? (
                  // .ProseMirror self-centers at the 720px measure (tiptap.css), leaving a
                  // gutter for the block handle — so it is NOT wrapped in a narrow box.
                  // Keyed by page id: every page gets its own TipTap instance, so a
                  // document can never linger across a page switch.
                  // The link picker searches the version this page belongs to.
                  <ActiveBranchContext.Provider value={page.branchId ?? activeBranchId ?? undefined}>
                    <EditorLinksContext.Provider value={editorLinks}>
                      <TiptapEditor
                        // Remounts once access is known, so block controls render for that access.
                        key={`${page.id}:${canEditContent ? 'edit' : 'read'}`}
                        value={content}
                        onChange={canEditContent ? setEditorContent : ignoreEdit}
                        onEdit={onEditorEdit}
                        onSourceRewrite={setSourceRewrite}
                        draftRef={editorDraftRef}
                        editable={canEditContent}
                        className={effectiveMode === 'wysiwyg' ? 'min-h-0 flex-1' : undefined}
                        dir={activeLangDir}
                        lang={activeLanguage?.code}
                        style={typographyVars(project?.config?.typography)}
                        onUpload={onUploadImage}
                        comments={commentMarkers}
                        activeCommentId={activeCommentId}
                        commentMode={commentMode}
                        onAddComment={(anchor) => {
                          setPendingAnchor(anchor);
                          openRail();
                          setRailTab('comments');
                        }}
                        titleSlot={effectiveMode === 'wysiwyg' ? pageTitleInput : undefined}
                        variant={effectiveMode === 'wysiwyg' ? 'wysiwyg' : 'visual'}
                      />
                    </EditorLinksContext.Provider>
                  </ActiveBranchContext.Provider>
                ) : (
                  <MarkdownSourceEditor
                    key={page.id}
                    dir={activeLangDir}
                    label={t('editor.markdownPlaceholder')}
                    value={content}
                    onChange={setContent}
                    placeholder={t('editor.markdownPlaceholder')}
                    titleSlot={pageTitleInput}
                  />
                )}
              </div>
              <SourceRewriteNotice
                key={page.id}
                // While a save is failing, nothing was changed yet.
                parts={canEditContent && effectiveMode !== 'markdown' && status !== 'error' && status !== 'offline' ? sourceRewrite : []}
                onOpenHistory={() => void runAfterSavingDraft({ action: () => setHistoryForId(page.id) })}
                onEditSource={() => {
                  if (commentMode) toggleCommentMode();
                  setEditorMode('markdown');
                }}
              />
              {/* Under the text: it arrives after the page, and must not move what is being written. */}
              <TranslationStatusBar
                canReview={canEditContent}
                onReview={() => void runAfterSavingDraft({ action: () => setTranslationReviewForId(page.id) })}
                translation={translation}
              />
            </section>
          ) : (
            <EmptyCanvas
              canCreate={canEditContent && Boolean(defaultLanguageId)}
              creating={createPage.isPending || switching}
              onNewPage={() => defaultLanguageId && addPage(null, defaultLanguageId)}
            />
          )}
        </main>

        {/* Right rail: Figma-style tabbed panel — Comments / AI. A column at xl… */}
        {showRail && wideLayout && railPanel ? (
          <aside className="hidden min-h-0 flex-col overflow-hidden border-border border-s bg-sidebar/40 xl:flex">{railPanel}</aside>
        ) : null}
      </div>
      {/* …and a sheet on smaller screens, so comments work on laptops and phones. */}
      <Sheet open={!wideLayout && railSheetOpen && Boolean(railPanel)} onOpenChange={setRailSheetOpen}>
        <SheetContent side={uiDir === 'rtl' ? 'left' : 'right'} className="w-[min(92vw,380px)] gap-0 p-0">
          <SheetHeader className="border-border border-b px-4 py-3">
            <SheetTitle>{t('editor.comments')}</SheetTitle>
            <SheetDescription className="sr-only">{t('editor.comments.modeHint')}</SheetDescription>
          </SheetHeader>
          {railPanel}
        </SheetContent>
      </Sheet>
    </div>
  );
}

/** Read-only fields report nothing back: a Viewer's draft must never diverge
 *  from the server copy, or leaving the page would try to save it. */
const ignoreEdit = () => undefined;

const TREE_SKELETON_WIDTHS = ['w-1/2', 'w-4/5', 'w-3/4', 'w-2/3', 'w-4/5 ms-4', 'w-3/5 ms-4'];

type PendingChangesData = ReturnType<typeof usePendingChanges>['data'];

/** Whether a page's address may still follow its title, from the freshest cached
 *  publish state (see addressMayFollowTitle). */
function addressFollowsTitle(queryClient: QueryClient, projectId: string, pageId: string): boolean {
  return addressMayFollowTitle(
    pageId,
    queryClient.getQueryData<PendingChangesData>(queryKeys.deployments.changes(projectId)),
    queryClient.getQueryData<Deployment[]>(queryKeys.deployments.all(projectId)),
  );
}

/** The newer of two server copies of the same page (by revision stamp). */
function freshestServerCopy(id: string, a: PageNode | null | undefined, b: PageNode | null | undefined): PageNode | null {
  const candidates = [a, b].filter((copy): copy is PageNode => copy?.id === id);
  return candidates.sort((x, y) => Date.parse(y.updatedAt) - Date.parse(x.updatedAt))[0] ?? null;
}

/** Drag handle on the sidebar's inline-end edge to resize it (200–520px). Width
 *  is derived from the aside's box so it's correct in both LTR and RTL. */
function SidebarResizer({ onResize }: { onResize: (width: number) => void }) {
  const dragging = useRef(false);
  return (
    <div
      aria-hidden
      onPointerDown={(event) => {
        event.preventDefault();
        dragging.current = true;
        (event.target as HTMLElement).setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (!dragging.current) {
          return;
        }
        const aside = (event.currentTarget as HTMLElement).closest('aside');
        if (!aside) {
          return;
        }
        const rect = aside.getBoundingClientRect();
        const rtl = getComputedStyle(aside).direction === 'rtl';
        const width = rtl ? rect.right - event.clientX : event.clientX - rect.left;
        onResize(Math.min(520, Math.max(200, Math.round(width))));
      }}
      onPointerUp={(event) => {
        dragging.current = false;
        (event.target as HTMLElement).releasePointerCapture(event.pointerId);
      }}
      className="absolute inset-y-0 end-0 z-20 hidden w-1.5 translate-x-1/2 cursor-col-resize lg:block rtl:-translate-x-1/2"
    >
      <div className="mx-auto h-full w-px bg-transparent transition-colors hover:bg-primary/50" />
    </div>
  );
}
