import { Button } from '@nibleaf/design-system/components/ui/button';
import { cn } from '@nibleaf/design-system/lib/utils';
import type { Locale, MessageKey } from '@nibleaf/i18n';
import { useT } from '@nibleaf/i18n/react';
import { type Editor, Extension } from '@tiptap/core';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import { DragHandle, type DragHandleProps } from '@tiptap/extension-drag-handle-react';
import Highlight from '@tiptap/extension-highlight';
import Placeholder from '@tiptap/extension-placeholder';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import TableRow from '@tiptap/extension-table-row';
import TaskItem from '@tiptap/extension-task-item';
import TaskList from '@tiptap/extension-task-list';
import Typography from '@tiptap/extension-typography';
import type { Node as PMNode } from '@tiptap/pm/model';
import { NodeSelection, Plugin, PluginKey, TextSelection, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import StarterKit from '@tiptap/starter-kit';
import { common, createLowlight } from 'lowlight';
import {
  Bold,
  Code,
  GripVertical,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  ListTodo,
  MessageSquarePlus,
  Plus,
  Quote,
  Redo2,
  SquareCode,
  Strikethrough,
  Subscript as SubscriptIcon,
  Superscript as SuperscriptIcon,
  Table as TableIcon,
  Underline as UnderlineIcon,
  Undo2,
} from 'lucide-react';
import {
  type ComponentType,
  type CSSProperties,
  type MutableRefObject,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { MarkdownNodeSpec } from 'tiptap-markdown';
import { CodeBlockMenu } from './code-block-menu';
import { type CommentAnchor, EditorBubbleMenu, LinkEditorPanel } from './editor-bubble-menu';
import { isUserDocChange, redrawTransaction } from './editor-change-origin';
import { type EditorLinks, useEditorLinks } from './editor-links';
import { seedPageContent } from './editor-sections';
import { AlignedTable, AlignedTableCell, AlignedTableHeader } from './extensions/aligned-table';
import { BlockImage, LegacyImage } from './extensions/block-image';
import { CachedCharacterCount } from './extensions/cached-character-count';
import { Callout, calloutVariantAttributes, isCalloutMenuHidden, keepCalloutMenu } from './extensions/callout';
import { CleanPaste } from './extensions/clean-paste';
import { codeBlockHighlightPlugin, type LowlightLike } from './extensions/code-block-highlight';
import { CommentDecorations, type CommentMarker } from './extensions/comment-decorations';
import { FixHighlight } from './extensions/fix-highlight';
import { ImageControls } from './extensions/image-controls';
import { ImageUpload, type ImageUploader, uploadEditorImage } from './extensions/image-upload';
import { InternalLinkClicks } from './extensions/internal-link-clicks';
import { LinkableCode } from './extensions/linkable-code';
import { mdxNodes } from './extensions/mdx';
import { decodeMdxSource, indentedComponentCodeText, opaqueMdxNodes } from './extensions/mdx-roundtrip';
import { MoveBlock } from './extensions/move-block';
import { MarkdownBlockquote } from './extensions/quote';
import { SectionTarget } from './extensions/section-target';
import { SelectionShortcuts } from './extensions/selection-shortcuts';
import { isSlashMenuOpen, SlashCommand, scaffoldLocaleOf } from './extensions/slash-command';
import { VideoEmbed } from './extensions/video-embed';
import { annotateFences, type FenceSerializeState, writeFence } from './fence-source';
import { LinearMarkdown } from './markdown-output';
import { MenuScrollTargetContext, scrollParent, useMenuScrollTarget } from './menu-anchor';
import { pageLanguageText } from './page-language-messages';
import { SourceParagraph } from './paragraph-source';
import { withShortcut } from './shortcut-label';
import { emitPreservingSource, type LoadedPage, type RewrittenPart } from './source-splice';
import { TableBubbleMenu } from './table-menu';
import './tiptap.css';
import { MOD_K_OWNER_ATTRIBUTE } from '@/lib/mod-k-owner';

// Register a small set of common languages for code-block highlighting.
const lowlight = createLowlight(common);

const fenceParsers = new WeakSet<object>();

const replaceFenceLanguage = (opening: string, language: string): string => {
  const match = /^(\s*(?:`{3,}|~{3,}))(\s*)(\S*)?(.*)$/.exec(opening);
  if (!match) return opening;
  const prefix = match[1] ?? '```';
  const rest = match[4] ?? '';
  if (!language) return `${prefix}${rest.trimStart() ? ` ${rest.trimStart()}` : ''}`;
  return `${prefix}${match[2] ?? ''}${language}${rest}`;
};

/** Typed accessor for the tiptap-markdown storage (not part of the core Storage type). */
export function getMarkdown(editor: Editor): string {
  const storage = editor.storage as { markdown?: { getMarkdown(): string } };
  return storage.markdown?.getMarkdown() ?? '';
}

/**
 * Replace the whole document with `markdown` without emitting `update`. An empty
 * source always clears the document explicitly (never relies on how an empty
 * string parses) so a page switch to a blank page can never leave the previous
 * document behind.
 */
export function seedMarkdown(editor: Editor, markdown: string): void {
  seedPageContent(editor, markdown, () => replaceWithMarkdown(editor, markdown));
}

function replaceWithMarkdown(editor: Editor, markdown: string): void {
  if (markdown.trim() === '') {
    editor.commands.clearContent(false);
    return;
  }
  editor.commands.setContent(markdown, { emitUpdate: false });
  // Replacing the document maps the selection to its end. When the page ends
  // with an image, that is a node selection on the image, which reads as "the
  // user selected this image" and opens its controls over the content on every
  // load (AUTH-17). A freshly seeded page starts with the caret at its first
  // text position instead; a document with no text position keeps the mapped
  // selection.
  const { doc, selection } = editor.state;
  if (selection instanceof NodeSelection) {
    const caret = TextSelection.findFrom(doc.resolve(0), 1, true);
    if (caret) editor.view.dispatch(editor.state.tr.setSelection(caret).setMeta('addToHistory', false));
  }
}

/** Typed accessor for the CharacterCount storage (not part of the core Storage type). */
function getCounts(editor: Editor): { words: number; characters: number } {
  const storage = editor.storage as { characterCount?: { words(): number; characters(): number } };
  return { words: storage.characterCount?.words() ?? 0, characters: storage.characterCount?.characters() ?? 0 };
}

/**
 * The indented source to keep for a component code block (#625). Two indented chunks separated only by a blank line read back as one
 * block, so a block right after another indented one is written fenced instead.
 */
function indentedSource(parent: PMNode, index: number): string | undefined {
  const node = parent.maybeChild(index);
  const indented = node?.attrs.sourceIndentedCode;
  if (!node || typeof indented !== 'string' || node.attrs.language || !parent.attrs?.sourceOpen) return;
  // Without a sibling setting the margin, this sample would reopen as prose.
  if (parent.childCount === 1) return;
  const previous = parent.maybeChild(index - 1);
  if (previous?.type === node.type && indentedSource(parent, index - 1)) return;
  if (indentedComponentCodeText(indented) === node.textContent) return indented;
  // A paragraph before an edited line still fixes the component margin.
  // Keep the line indented so the source-preserving save can verify it.
  if (previous?.type.name === 'paragraph' && parent.attrs.sourceBodyIndent && node.textContent.trim() && !node.textContent.includes('\n')) {
    const line = `    ${node.textContent}`;
    if (indentedComponentCodeText(line) === node.textContent) return line;
  }
}

/** CodeBlockLowlight that mirrors the chosen language onto the <pre> as `data-language`,
 * so the dark chrome's label bar (CSS ::before) can display it. */
const CodeBlock = CodeBlockLowlight.extend({
  // One highlighting plugin that re-highlights only the code blocks an edit
  // touches, in place of CodeBlockLowlight's (which this extension inherited
  // twice) — see code-block-highlight.ts.
  addProseMirrorPlugins() {
    const inherited = (this.parent?.() ?? []).filter((plugin) => !(plugin as unknown as { key: string }).key.startsWith('lowlight$'));
    return [
      ...inherited,
      codeBlockHighlightPlugin({ name: this.name, lowlight: this.options.lowlight as LowlightLike, defaultLanguage: this.options.defaultLanguage }),
    ];
  },
  addAttributes() {
    return {
      ...this.parent?.(),
      sourceFenceOpen: {
        default: '',
        parseHTML: (element) => decodeMdxSource(element.firstElementChild?.getAttribute('data-mdx-fence-open')),
        rendered: false,
      },
      sourceFenceClose: {
        default: '',
        parseHTML: (element) => decodeMdxSource(element.firstElementChild?.getAttribute('data-mdx-fence-close')),
        rendered: false,
      },
      sourceFenceLanguage: {
        default: '',
        parseHTML: (element) => decodeMdxSource(element.firstElementChild?.getAttribute('data-mdx-fence-language')),
        rendered: false,
      },
      sourceFenceLines: {
        default: '',
        parseHTML: (element) => decodeMdxSource(element.firstElementChild?.getAttribute('data-mdx-fence-lines')),
        rendered: false,
      },
      sourceFenceTail: {
        default: '',
        parseHTML: (element) => decodeMdxSource(element.firstElementChild?.getAttribute('data-mdx-fence-tail')),
        rendered: false,
      },
      sourceIndentedCode: {
        default: undefined,
        parseHTML: (element) => decodeMdxSource(element.firstElementChild?.getAttribute('data-mdx-indented-code')) || undefined,
        rendered: false,
      },
      sourceFenceQuoteTab: {
        default: undefined,
        parseHTML: (element) => element.firstElementChild?.getAttribute('data-mdx-fence-quote-tab') ?? undefined,
        rendered: false,
      },
    };
  },
  renderHTML({ node, HTMLAttributes }) {
    const language = node.attrs.language || null;
    return ['pre', { ...HTMLAttributes, 'data-language': language ?? 'code' }, ['code', { class: language ? `language-${language}` : undefined }, 0]];
  },
  addStorage() {
    return {
      markdown: {
        serialize(state, node, parent, index) {
          const sourceOpen = String(node.attrs.sourceFenceOpen ?? '');
          const language = String(node.attrs.language ?? '');
          const indented = indentedSource(parent, index);
          const fenceState = state as unknown as FenceSerializeState;
          if (indented && (!fenceState.delim || fenceState.delim === parent.attrs.sourceBodyIndent)) {
            state.write(indented.split('\n').join(`\n${fenceState.delim}`));
            state.closeBlock(node);
            return;
          }
          const originalLanguage = String(node.attrs.sourceFenceLanguage ?? '');
          const open = sourceOpen ? (language === originalLanguage ? sourceOpen : replaceFenceLanguage(sourceOpen, language)) : `\`\`\`${language}`;
          writeFence(fenceState, node, parent, index, open);
        },
        parse: {
          setup(markdownit) {
            markdownit.set({ langPrefix: 'language-' });
            if (fenceParsers.has(markdownit)) return;
            const codeBlock = markdownit.renderer.rules.code_block;
            if (codeBlock) {
              markdownit.renderer.rules.code_block = (...args) => {
                const [tokens, index] = args;
                const html = codeBlock(...args);
                return tokens[index]?.attrGet('data-mdx-fence-quote-tab') === 'indented'
                  ? html.replace('<code>', '<code data-mdx-fence-quote-tab="indented">')
                  : html;
              };
            }
            markdownit.core.ruler.after('block', 'nibleaf_fence_source', (state) => annotateFences(state));
            fenceParsers.add(markdownit);
          },
          updateDOM(element: HTMLElement) {
            element.innerHTML = element.innerHTML.replace(/\n<\/code><\/pre>/g, '</code></pre>');
          },
        },
      } satisfies MarkdownNodeSpec,
    };
  },
});

interface BuildExtensionsOptions {
  /** Upload a picked/pasted image, returning its hosted URL (or null). Without
   *  one, the image slash command asks for an image URL instead. */
  onUpload?: ImageUploader;
  getUpload?: () => ImageUploader | undefined;
  canEdit?: () => boolean;
  /** Comment markers rendered as highlight decorations. */
  getComments?: () => CommentMarker[];
  /** The focused comment id (drawn stronger). */
  getActiveId?: () => string | null;
  /** Page text direction. prosemirror-tables' column-resize math is LTR-only
   *  (drag deltas are inverted under `direction: rtl`), so resizing is
   *  disabled for RTL documents. */
  dir?: 'ltr' | 'rtl';
  locale?: Locale;
  /** The page editor's link resolution, for clicks on links into the site. */
  getLinks?: () => EditorLinks | null;
}

const RTL_LETTER = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/u;
/** Let every prose block choose LTR/RTL from its own content. This keeps an
 * English installation section LTR inside an Arabic page while Arabic blocks
 * remain RTL, without persisting presentation-only attributes to Markdown. */
export const blockDirection = (text: string, fallback: 'rtl' | 'ltr'): 'rtl' | 'ltr' => {
  const firstLetter = text.match(/\p{Letter}/u)?.[0];
  if (!firstLetter) return fallback;
  return RTL_LETTER.test(firstLetter) ? 'rtl' : 'ltr';
};
const DIRECTION_BLOCKS = new Set([
  'paragraph',
  'heading',
  'blockquote',
  'bulletList',
  'orderedList',
  'listItem',
  'taskList',
  'taskItem',
  'tableCell',
  'tableHeader',
]);

/** Same answer as `blockDirection(node.textContent)`, but stops at the first
 *  letter instead of joining every text node of a long list or table. */
const nodeDirection = (node: PMNode, fallback: 'rtl' | 'ltr'): 'rtl' | 'ltr' => {
  let found: 'rtl' | 'ltr' | null = null;
  node.descendants((child) => {
    if (found) return false;
    if (child.isText) {
      const letter = child.text?.match(/\p{Letter}/u)?.[0];
      if (letter) found = RTL_LETTER.test(letter) ? 'rtl' : 'ltr';
    }
    return !found;
  });
  return found ?? fallback;
};

const directionDecoration = (node: PMNode, pos: number, fallback: 'rtl' | 'ltr') =>
  Decoration.node(pos, pos + node.nodeSize, { dir: nodeDirection(node, fallback), 'data-auto-direction': '' }, { autoDirection: true });

/** Direction decorations for every prose block of a document. */
export const blockDirectionDecorations = (doc: PMNode, fallback: 'rtl' | 'ltr'): DecorationSet => {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (DIRECTION_BLOCKS.has(node.type.name)) decorations.push(directionDecoration(node, pos, fallback));
  });
  return DecorationSet.create(doc, decorations);
};

/**
 * Keep the direction decorations current after a transaction without walking the
 * whole document: map the previous set, then recompute only the blocks that the
 * transaction's steps touched (and their ancestors, whose first letter may have
 * changed). Selection-only transactions reuse the set as is.
 */
export const updateBlockDirections = (previous: DecorationSet, tr: Transaction, fallback: 'rtl' | 'ltr'): DecorationSet => {
  if (!tr.docChanged) return previous;
  const { doc } = tr;
  let next = previous.map(tr.mapping, doc);
  tr.mapping.maps.forEach((stepMap, index) => {
    const after = tr.mapping.slice(index + 1);
    stepMap.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      const from = Math.max(0, after.map(newStart, -1) - 1);
      const to = Math.min(doc.content.size, after.map(newEnd, 1) + 1);
      const stale: Decoration[] = [];
      const fresh: Decoration[] = [];
      doc.nodesBetween(from, to, (node, pos) => {
        if (!DIRECTION_BLOCKS.has(node.type.name)) return;
        const end = pos + node.nodeSize;
        stale.push(...next.find(pos, end, (spec) => spec.autoDirection === true).filter((item) => item.from === pos && item.to === end));
        fresh.push(directionDecoration(node, pos, fallback));
      });
      next = next.remove(stale).add(doc, fresh);
    });
  });
  return next;
};

const blockDirectionKey = new PluginKey<DecorationSet>('automaticBlockDirection');
const AutomaticBlockDirection = Extension.create<{ dir: 'ltr' | 'rtl' }>({
  addOptions() {
    return { dir: 'ltr' };
  },
  name: 'automaticBlockDirection',
  addProseMirrorPlugins() {
    const fallback = this.options.dir;
    return [
      new Plugin<DecorationSet>({
        key: blockDirectionKey,
        state: {
          init: (_config, state) => blockDirectionDecorations(state.doc, fallback),
          apply: (tr, previous) => updateBlockDirections(previous, tr, fallback),
        },
        props: {
          decorations: (state) => blockDirectionKey.getState(state),
        },
      }),
    ];
  },
});

/**
 * The full editor extension set — exported so the markdown round-trip tests
 * exercise the exact configuration the app ships (any extension whose content
 * does not survive `markdown → doc → markdown` is a silent data-loss bug).
 *
 * NOTE: Prose TextAlign is intentionally absent: Markdown cannot preserve it.
 * Table column alignment has separate GFM support in AlignedTable.
 */
export function buildEditorExtensions({
  onUpload,
  getUpload,
  canEdit = () => true,
  getComments,
  getActiveId,
  dir = 'ltr',
  locale = dir === 'rtl' ? 'ar' : 'en',
  getLinks = () => null,
}: BuildExtensionsOptions = {}) {
  return [
    StarterKit.configure({
      // CodeBlockLowlight replaces StarterKit's plain code block.
      codeBlock: false,
      // MarkdownBlockquote replaces it, saving bold at a quote paragraph's start intact.
      blockquote: false,
      // SourceParagraph replaces it, saving an untouched paragraph's line breaks.
      paragraph: false,
      // LinkableCode replaces it, so a link can wrap inline code (#660).
      code: false,
      undoRedo: { newGroupDelay: 300 },
      link: { openOnClick: false, autolink: true, HTMLAttributes: { rel: 'noopener noreferrer', target: '_blank' } },
    }),
    MarkdownBlockquote,
    LinkableCode,
    SourceParagraph,
    AutomaticBlockDirection.configure({ dir }),
    ImageUpload.configure({ canEdit, getUpload: getUpload ?? (() => onUpload) }),
    CleanPaste.configure({ getUpload: getUpload ?? (() => onUpload), dir }),
    // html:true so raw MDX component tags (<Steps>, <Step>, …) survive the
    // Markdown round-trip and our custom nodes can rebuild them on parse.
    LinearMarkdown.configure({ html: true, transformCopiedText: true, transformPastedText: true }),
    Placeholder.configure({
      placeholder: ({ node }) => pageLanguageText(node.type.name === 'heading' ? 'editor.placeholder.heading' : 'editor.placeholder.body', locale),
    }),
    CodeBlock.configure({ lowlight }),
    Highlight.configure({ multicolor: false }),
    Subscript,
    Superscript,
    Typography,
    BlockImage.configure({ inline: false, allowBase64: false }),
    LegacyImage.configure({ inline: false, allowBase64: false }),
    TaskList,
    TaskItem.configure({ nested: true }),
    // Column resizing is LTR-only in prosemirror-tables — in RTL the drag
    // handles operate direction-inverted, so it is disabled there.
    AlignedTable.configure({ resizable: dir !== 'rtl' }),
    TableRow,
    AlignedTableHeader,
    AlignedTableCell,
    CachedCharacterCount,
    Callout,
    ...mdxNodes,
    VideoEmbed,
    ...opaqueMdxNodes,
    SlashCommand.configure({
      locale,
      // Whether an uploader exists is fixed when the editor is created; the latest one is read at call time.
      onUpload: onUpload ? (...args: Parameters<ImageUploader>) => (getUpload?.() ?? onUpload)(...args) : undefined,
    }),
    CommentDecorations.configure({ getComments: getComments ?? (() => []), getActiveId: getActiveId ?? (() => null) }),
    SelectionShortcuts,
    MoveBlock,
    InternalLinkClicks.configure({ getLinks }),
    FixHighlight,
    SectionTarget,
  ];
}

/** Notion-style block handle: a grip to drag-reorder blocks and a + to insert a
 *  new block. Floats in the start-side gutter (left in LTR, right in RTL) of
 *  whichever block the cursor hovers. */
function BlockHandle({ editor, dir }: { editor: Editor; dir: 'ltr' | 'rtl' }) {
  const t = useT();
  const posRef = useRef<number | null>(null);
  // DragHandle registers a ProseMirror plugin and tears it down whenever these
  // callback/config identities change. Keep them stable across controlled editor
  // renders so typing cannot destroy the simultaneously-open slash plugin view.
  const computePositionConfig = useMemo(
    () => ({ placement: dir === 'rtl' ? 'right' : 'left' }) satisfies DragHandleProps['computePositionConfig'],
    [dir],
  );
  const handleNodeChange = useCallback<NonNullable<DragHandleProps['onNodeChange']>>(({ pos }) => {
    posRef.current = pos;
  }, []);
  const insertBelow = () => {
    const pos = posRef.current;
    if (pos === null) {
      return;
    }
    const node = editor.state.doc.nodeAt(pos);
    const end = node ? pos + node.nodeSize : editor.state.doc.content.size;
    // Insert an empty block and a '/' to pop the slash menu, Notion-style.
    editor
      .chain()
      .focus()
      .insertContentAt(end, { type: 'paragraph', content: [{ type: 'text', text: '/' }] })
      .run();
  };
  return (
    // Until the first hover it waits, hidden, at its container's left edge. Without `left`, a right-to-left page hangs it outside that edge and scrolls sideways.
    <DragHandle className="drag-handle top-0 left-0" editor={editor} computePositionConfig={computePositionConfig} onNodeChange={handleNodeChange}>
      {/* A phone's page has no gutter for it: the handle would sit half off the
          screen, and touch has no hover to reveal it. Phones insert with "/". */}
      <div className="flex items-center gap-0.5 px-1 text-muted-foreground max-sm:hidden" data-block-handle="">
        <button
          type="button"
          title={t('editor.insertBlock')}
          aria-label={t('editor.insertBlock')}
          onMouseDown={(event) => event.preventDefault()}
          onClick={insertBelow}
          className="grid size-6 cursor-pointer place-items-center rounded hover:bg-muted hover:text-foreground"
        >
          <Plus className="size-4" />
        </button>
        <span
          title={withShortcut(t('editor.dragToMove'), 'Shift+↑/↓')}
          className="grid size-6 cursor-grab place-items-center rounded hover:bg-muted hover:text-foreground active:cursor-grabbing"
        >
          <GripVertical className="size-4" />
        </span>
      </div>
    </DragHandle>
  );
}

/** Review-mode selection action. It appears only after the reviewer highlights
 * text and preserves the precise ProseMirror range for durable anchoring. */
function CommentSelectionMenu({
  editor,
  onAddComment,
}: {
  editor: Editor;
  onAddComment: (anchor: { quote: string; from: number; to: number }) => void;
}) {
  const t = useT();
  const scrollTarget = useMenuScrollTarget();
  return (
    <BubbleMenu
      data-editor-bubble-menu=""
      editor={editor}
      shouldShow={({ editor: current }) => !current.state.selection.empty}
      options={{ placement: 'top', scrollTarget }}
    >
      <button
        type="button"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          const { from, to } = editor.state.selection;
          const quote = editor.state.doc.textBetween(from, to, ' ').trim();
          if (quote) onAddComment({ quote, from, to });
        }}
        className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 font-medium text-sm shadow-lg hover:bg-muted"
      >
        <MessageSquarePlus className="size-4" />
        {t('editor.comment')}
      </button>
    </BubbleMenu>
  );
}

interface ToolbarAction {
  labelKey: MessageKey;
  icon: ComponentType<{ className?: string }>;
  active?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
  /** Marks the link button so the popover anchors under it. */
  expanded?: boolean;
  /** What follows Ctrl/⌘ in its shortcut, shown in the label (TipTap's bindings). */
  shortcut?: string;
  run: () => void;
}

/**
 * Persistent WYSIWYG toolbar. Text alignment is deliberately NOT offered:
 * content is Markdown end-to-end and alignment does not survive the round-trip
 * (verified in markdown-roundtrip.test.ts), so a button for it would silently
 * lose formatting on save.
 */
function DocumentToolbar({ editor }: { editor: Editor }) {
  const t = useT();
  const [linkOpen, setLinkOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  // Dismiss the link popover on pointer-down outside the toolbar container
  // (same pattern as the slash menu). Escape closes it from the input itself.
  useEffect(() => {
    if (!linkOpen) {
      return;
    }
    const dismiss = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && containerRef.current && !containerRef.current.contains(target)) {
        setLinkOpen(false);
      }
    };
    document.addEventListener('pointerdown', dismiss, true);
    return () => document.removeEventListener('pointerdown', dismiss, true);
  }, [linkOpen]);
  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      canUndo: current.can().undo(),
      canRedo: current.can().redo(),
      heading1: current.isActive('heading', { level: 1 }),
      heading2: current.isActive('heading', { level: 2 }),
      heading3: current.isActive('heading', { level: 3 }),
      bold: current.isActive('bold'),
      italic: current.isActive('italic'),
      underline: current.isActive('underline'),
      strike: current.isActive('strike'),
      code: current.isActive('code'),
      highlight: current.isActive('highlight'),
      subscript: current.isActive('subscript'),
      superscript: current.isActive('superscript'),
      bulletList: current.isActive('bulletList'),
      orderedList: current.isActive('orderedList'),
      taskList: current.isActive('taskList'),
      blockquote: current.isActive('blockquote'),
      link: current.isActive('link'),
      href: (current.getAttributes('link').href as string | undefined) ?? '',
      codeBlock: current.isActive('codeBlock'),
      canInsertTable: current.can().insertTable(),
    }),
  });
  const actions: ToolbarAction[] = [
    { labelKey: 'editor.toolbar.undo', icon: Undo2, shortcut: 'Z', run: () => editor.chain().focus().undo().run(), disabled: !state.canUndo },
    { labelKey: 'editor.toolbar.redo', icon: Redo2, shortcut: 'Shift+Z', run: () => editor.chain().focus().redo().run(), disabled: !state.canRedo },
    {
      labelKey: 'editor.slash.h1.title',
      icon: Heading1,
      active: state.heading1,
      shortcut: 'Alt+1',
      run: () => editor.chain().focus().toggleHeading({ level: 1 }).run(),
      separatorBefore: true,
    },
    {
      labelKey: 'editor.slash.h2.title',
      icon: Heading2,
      active: state.heading2,
      shortcut: 'Alt+2',
      run: () => editor.chain().focus().toggleHeading({ level: 2 }).run(),
    },
    {
      labelKey: 'editor.slash.h3.title',
      icon: Heading3,
      active: state.heading3,
      shortcut: 'Alt+3',
      run: () => editor.chain().focus().toggleHeading({ level: 3 }).run(),
    },
    {
      labelKey: 'editor.format.bold',
      icon: Bold,
      active: state.bold,
      shortcut: 'B',
      run: () => editor.chain().focus().toggleBold().run(),
      separatorBefore: true,
    },
    { labelKey: 'editor.format.italic', icon: Italic, active: state.italic, shortcut: 'I', run: () => editor.chain().focus().toggleItalic().run() },
    {
      labelKey: 'editor.format.underline',
      icon: UnderlineIcon,
      active: state.underline,
      shortcut: 'U',
      run: () => editor.chain().focus().toggleUnderline().run(),
    },
    {
      labelKey: 'editor.format.strikethrough',
      icon: Strikethrough,
      active: state.strike,
      shortcut: 'Shift+S',
      run: () => editor.chain().focus().toggleStrike().run(),
    },
    { labelKey: 'editor.format.code', icon: Code, active: state.code, shortcut: 'E', run: () => editor.chain().focus().toggleCode().run() },
    {
      labelKey: 'editor.format.highlight',
      icon: Highlighter,
      active: state.highlight,
      shortcut: 'Shift+H',
      run: () => editor.chain().focus().toggleHighlight().run(),
    },
    {
      labelKey: 'editor.format.subscript',
      icon: SubscriptIcon,
      active: state.subscript,
      shortcut: ',',
      run: () => editor.chain().focus().toggleSubscript().run(),
    },
    {
      labelKey: 'editor.format.superscript',
      icon: SuperscriptIcon,
      active: state.superscript,
      shortcut: '.',
      run: () => editor.chain().focus().toggleSuperscript().run(),
    },
    {
      labelKey: 'editor.slash.bulletList.title',
      icon: List,
      active: state.bulletList,
      shortcut: 'Shift+8',
      run: () => editor.chain().focus().toggleBulletList().run(),
      separatorBefore: true,
    },
    {
      labelKey: 'editor.slash.numberedList.title',
      icon: ListOrdered,
      active: state.orderedList,
      shortcut: 'Shift+7',
      run: () => editor.chain().focus().toggleOrderedList().run(),
    },
    {
      labelKey: 'editor.slash.todo.title',
      icon: ListTodo,
      active: state.taskList,
      shortcut: 'Shift+9',
      run: () => editor.chain().focus().toggleTaskList().run(),
    },
    {
      labelKey: 'editor.slash.quote.title',
      icon: Quote,
      active: state.blockquote,
      shortcut: 'Shift+B',
      run: () => editor.chain().focus().toggleBlockquote().run(),
    },
    {
      labelKey: 'editor.format.link',
      icon: LinkIcon,
      active: state.link,
      shortcut: 'K',
      run: () => setLinkOpen((open) => !open),
      expanded: linkOpen,
      separatorBefore: true,
    },
    {
      labelKey: 'editor.slash.table.title',
      icon: TableIcon,
      disabled: !state.canInsertTable,
      run: () => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
      separatorBefore: true,
    },
    {
      labelKey: 'editor.slash.codeBlock.title',
      icon: SquareCode,
      active: state.codeBlock,
      shortcut: 'Alt+C',
      run: () => editor.chain().focus().toggleCodeBlock().run(),
    },
  ];
  // Roving tabindex, as in the selection menu: the toolbar is one Tab stop, on the
  // button last focused (a disabled one is skipped), and the arrow keys move along it.
  const [rovingKey, setRovingKey] = useState<MessageKey | null>(null);
  const tabStop = actions.find((action) => action.labelKey === rovingKey && !action.disabled) ?? actions.find((action) => !action.disabled);
  const onToolbarKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-toolbar-item]:not(:disabled)'));
    const index = items.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    const rtl = event.currentTarget.closest('[dir]')?.getAttribute('dir') === 'rtl';
    const forward = rtl ? 'ArrowLeft' : 'ArrowRight';
    const backward = rtl ? 'ArrowRight' : 'ArrowLeft';
    let next: number;
    if (event.key === forward) next = (index + 1) % items.length;
    else if (event.key === backward) next = (index - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else if (event.key === 'Escape') {
      // Back to the text, where the writer was, closing the link field if open.
      event.preventDefault();
      setLinkOpen(false);
      editor.commands.focus();
      return;
    } else return;
    event.preventDefault();
    items[next]?.focus();
    items[next]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  };
  return (
    <div ref={containerRef} className="relative z-20 shrink-0 border-border border-b bg-background/95 px-2 py-1.5 backdrop-blur">
      <div
        aria-label={t('editor.mode.wysiwyg')}
        className="flex min-h-10 items-center gap-0.5 overflow-x-auto [scrollbar-width:thin]"
        onKeyDownCapture={onToolbarKeyDown}
        role="toolbar"
      >
        {actions.map(({ labelKey, icon: Icon, active = false, run, disabled, separatorBefore, expanded, shortcut }) => {
          const label = withShortcut(t(labelKey), shortcut);
          return (
            <span key={labelKey} className="flex shrink-0 items-center gap-0.5">
              {separatorBefore ? <span aria-hidden className="ms-1 me-0.5 h-5 w-px bg-border" /> : null}
              <Button
                aria-expanded={expanded}
                aria-label={label}
                aria-pressed={active}
                className="shrink-0"
                data-toolbar-item=""
                disabled={disabled}
                onFocus={() => setRovingKey(labelKey)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={run}
                size="icon-sm"
                tabIndex={labelKey === tabStop?.labelKey ? 0 : -1}
                title={label}
                type="button"
                variant={active ? 'secondary' : 'ghost'}
              >
                <Icon className="size-4" />
              </Button>
            </span>
          );
        })}
      </div>
      {/* Link popover — anchored under the toolbar (the row scrolls horizontally,
          so an in-row popover would be clipped by overflow-x). */}
      {linkOpen ? (
        <div className="absolute start-1 top-full mt-1 rounded-lg border border-border bg-card p-1 shadow-lg">
          <LinkEditorPanel editor={editor} initialUrl={state.href} onDone={() => setLinkOpen(false)} autoFocus />
        </div>
      ) : null}
    </div>
  );
}

/** Word + character count, pinned to the corner of the editor viewport. */
function EditorFooter({ editor, documentMode = false }: { editor: Editor; documentMode?: boolean }) {
  const t = useT();
  const counts = useEditorState({ editor, selector: ({ editor: current }) => getCounts(current) });
  return (
    <div
      className={cn(
        'pointer-events-none z-10 flex justify-end',
        documentMode ? 'shrink-0 border-border border-t bg-background/95 px-3 py-1.5' : 'sticky bottom-3 mt-auto',
      )}
    >
      <span className="pl-editor-word-count rounded-full border border-border bg-background/85 px-2.5 py-1 text-[11px] text-muted-foreground tabular-nums shadow-sm backdrop-blur">
        {t('editor.wordCount', { words: counts.words, characters: counts.characters })}
      </span>
    </div>
  );
}

/** The editor's unserialized edit, for the page that owns the draft (P2-ED-005). */
export interface EditorDraftHandle {
  /** Serialize a pending edit now; the Markdown reaches `onChange` before this returns. */
  flush: () => void;
  /** True while an edit has not been serialized yet. */
  pending: () => boolean;
}

/** How long typing pauses before a deferred edit is serialized for the page. */
const DEFERRED_EMIT_IDLE_MS = 300;

interface TiptapEditorProps {
  /** Markdown source — the single source of truth. */
  value: string;
  /** Called with updated Markdown on every editor change (with `onEdit`: when a
   *  pending edit is serialized). */
  onChange: (markdown: string) => void;
  /**
   * Defer serialization (P2-ED-005). Serializing a large page on every keystroke
   * made typing lag, so with `onEdit` a keystroke only calls it. The page is
   * serialized and sent to `onChange` once typing pauses
   * (`DEFERRED_EMIT_IDLE_MS`), when the editor loses focus, before the editor is
   * replaced or unmounted, and whenever the owner calls `draftRef.current.flush()`.
   */
  onEdit?: () => void;
  /** Called when the Markdown a save writes differently in blocks the writer did not
   *  edit changes; empty when all of it is kept (see source-splice.ts). */
  onSourceRewrite?: (parts: readonly RewrittenPart[]) => void;
  /** Set while the editor is mounted (see `EditorDraftHandle`). */
  draftRef?: MutableRefObject<EditorDraftHandle | null>;
  /** Upload a pasted/dropped/picked image, returning its hosted URL (or null). */
  onUpload?: ImageUploader;
  dir?: 'ltr' | 'rtl';
  /** BCP 47 language tag used to select the correct script font. */
  lang?: string;
  editable?: boolean;
  className?: string;
  /** Typography variables (typeset.css contract) so the editor mirrors the
   *  project's configured reading rhythm — see lib/typography.ts. */
  style?: CSSProperties;
  /** Comments anchored on this page — their quotes are highlighted in the body. */
  comments?: CommentMarker[];
  /** The focused comment id (drawn stronger). */
  activeCommentId?: string | null;
  /** Comment mode: clicking a block anchors a new comment to it (review mode). */
  commentMode?: boolean;
  /** Called when a block is clicked in comment mode, with the anchor to attach. */
  onAddComment?: (anchor: { quote: string; from: number; to: number }) => void;
  /** Notion-like block controls or a persistent document toolbar. */
  variant?: 'visual' | 'wysiwyg';
  /** Page title rendered inside the document sheet in rich-text mode. */
  titleSlot?: ReactNode;
}

/**
 * Markdown-controlled TipTap v3 WYSIWYG editor.
 *
 * Content is always Markdown (load-bearing for search/TOC/the live site): we seed
 * the editor via `setContent(markdown)` and emit `editor.storage.markdown.getMarkdown()`
 * on every update. We keep a ref of the last-emitted markdown so external value
 * changes (e.g. the AI assistant rewriting the doc) re-seed the editor, while the
 * user's own keystrokes don't cause a feedback loop / cursor reset.
 */
export function TiptapEditor({
  value,
  onChange,
  onUpload,
  dir = 'ltr',
  lang,
  editable = true,
  className,
  style,
  comments,
  activeCommentId,
  commentMode = false,
  onAddComment,
  variant = 'visual',
  titleSlot,
  onEdit,
  onSourceRewrite,
  draftRef,
}: TiptapEditorProps) {
  const lastEmitted = useRef<string>(value);
  // The page last seeded, for each editor instance: an edit emits its source for the blocks
  // the edit left alone. React's StrictMode makes a second editor that is never shown, and
  // it is seeded last; its document must not stand in for that of the one being edited.
  const loaded = useRef(new WeakMap<Editor, LoadedPage>());
  // Latest `value`, read inside deferred seeding so a re-seed queued before a
  // newer value arrived never re-applies the stale one.
  const valueRef = useRef(value);
  const onChangeRef = useRef(onChange);
  const onEditRef = useRef(onEdit);
  onEditRef.current = onEdit;
  // The editor instance holding an edit not serialized yet (deferred mode only).
  const pendingEdit = useRef<Editor | null>(null);
  const emitTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dropPendingEdit = useCallback(() => {
    clearTimeout(emitTimer.current);
    emitTimer.current = undefined;
    pendingEdit.current = null;
  }, []);
  const onSourceRewriteRef = useRef(onSourceRewrite);
  onSourceRewriteRef.current = onSourceRewrite;
  const rewritten = useRef<readonly RewrittenPart[]>([]);
  const reportRewritten = useCallback((parts: readonly RewrittenPart[]) => {
    const last = rewritten.current;
    if (parts.length === last.length && parts.every((part, index) => part.before === last[index]?.before && part.after === last[index]?.after))
      return;
    rewritten.current = parts;
    onSourceRewriteRef.current?.(parts);
  }, []);
  /** Serialize a deferred edit and hand it to `onChange`, as an eager edit is. */
  const emitPendingEdit = useCallback(() => {
    const pendingEditor = pendingEdit.current;
    dropPendingEdit();
    if (!pendingEditor) return;
    const { markdown, rewritten: parts } = emitPreservingSource(pendingEditor, loaded.current.get(pendingEditor) ?? null);
    lastEmitted.current = markdown;
    // An editor created before the owner re-renders seeds this, not the stale value.
    valueRef.current = markdown;
    onChangeRef.current(markdown);
    reportRewritten(parts);
  }, [dropPendingEdit, reportRewritten]);
  const onUploadRef = useRef(onUpload);
  const editorRef = useRef<Editor | null>(null);
  // Comment state read by the CommentDecorations plugin + the click handler.
  const commentsRef = useRef<CommentMarker[]>(comments ?? []);
  const activeCommentRef = useRef<string | null>(activeCommentId ?? null);
  const commentModeRef = useRef(commentMode);
  const editableRef = useRef(editable);
  const onAddCommentRef = useRef(onAddComment);
  // Read by the link click handler, so it always resolves against the current site.
  const links = useEditorLinks();
  const linksRef = useRef(links);
  useEffect(() => {
    linksRef.current = links;
  }, [links]);
  useEffect(() => {
    valueRef.current = value;
    onChangeRef.current = onChange;
    onUploadRef.current = onUpload;
    commentsRef.current = comments ?? [];
    activeCommentRef.current = activeCommentId ?? null;
    commentModeRef.current = commentMode;
    editableRef.current = editable;
    onAddCommentRef.current = onAddComment;
  }, [activeCommentId, commentMode, comments, editable, onAddComment, onChange, onUpload, value]);

  // Upload an image file and insert it at the current selection.
  const insertUploadedImage = (file: File, position?: number) => {
    const upload = onUploadRef.current;
    const ed = editorRef.current;
    if (!upload || !ed) {
      return;
    }
    void uploadEditorImage(ed, file, upload, position);
  };

  const editor = useEditor(
    {
      editable,
      extensions: buildEditorExtensions({
        getUpload: () => onUploadRef.current,
        // A read-only editor (Viewers) and review mode both refuse image uploads.
        canEdit: () => editableRef.current && !commentModeRef.current,
        // Whether an uploader exists is fixed when the editor is created; the
        // latest uploader is still read at call time.
        onUpload: onUpload
          ? (file: File, onProgress?: (percent: number) => void, signal?: AbortSignal, onFinishing?: () => void) =>
              onUploadRef.current?.(file, onProgress, signal, onFinishing) ?? Promise.resolve(null)
          : undefined,
        getComments: () => commentsRef.current,
        getActiveId: () => activeCommentRef.current,
        getLinks: () => linksRef.current,
        dir,
        locale: scaffoldLocaleOf({ lang, dir }),
      }),
      content: value,
      // The editor is about to be replaced (its direction, language or variant
      // changed): its deferred edit must reach the page before it goes.
      onDestroy: () => emitPendingEdit(),
      onBlur: () => emitPendingEdit(),
      onCreate: ({ editor }) => {
        editorRef.current = editor;
        // Seed once with the markdown source (StarterKit treats string content as HTML;
        // tiptap-markdown's setContent parses markdown). Defer to a microtask so the React
        // NodeViews (callout/mdx blocks) this mounts don't flushSync inside React's commit.
        queueMicrotask(() => {
          if (editor.isDestroyed) {
            return;
          }
          seedMarkdown(editor, valueRef.current);
          lastEmitted.current = getMarkdown(editor);
          loaded.current.set(editor, { source: valueRef.current, serialized: lastEmitted.current, doc: editor.state.doc });
          reportRewritten([]);
        });
      },
      onUpdate: ({ editor, transaction }) => {
        // Only the writer's own changes reach the draft (see editor-change-origin.ts).
        if (!isUserDocChange(transaction)) return;
        const notifyEdit = onEditRef.current;
        if (notifyEdit) {
          // Deferred: note the edit; it is serialized later (see `onEdit`).
          pendingEdit.current = editor;
          clearTimeout(emitTimer.current);
          emitTimer.current = setTimeout(emitPendingEdit, DEFERRED_EMIT_IDLE_MS);
          notifyEdit();
          return;
        }
        const { markdown, rewritten: parts } = emitPreservingSource(editor, loaded.current.get(editor) ?? null);
        lastEmitted.current = markdown;
        onChangeRef.current(markdown);
        reportRewritten(parts);
      },
      editorProps: {
        attributes: {
          // nibleaf-content: tables, code blocks and task lists styled like the
          // published page (content-blocks.css).
          class: 'nibleaf-content focus:outline-none',
          dir,
          // Ctrl/⌘+K here adds a link instead of opening the command palette (AUTH-10).
          [MOD_K_OWNER_ATTRIBUTE]: '',
        },
        handleTextInput: () => commentModeRef.current,
        handleKeyDown: (_view, event) => {
          if (!commentModeRef.current) return false;
          // Preserve selection/navigation shortcuts while preventing review mode
          // from mutating the document.
          if ((event.metaKey || event.ctrlKey) && ['a', 'c'].includes(event.key.toLowerCase())) return false;
          if (event.shiftKey && event.key.startsWith('Arrow')) return false;
          return !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Shift'].includes(event.key);
        },
        // Paste or drop an image file → upload and insert the hosted URL.
        handlePaste: (_view, event) => {
          if (commentModeRef.current) return true;
          const files = Array.from(event.clipboardData?.files ?? []);
          if (files.length === 0 || !onUploadRef.current) {
            return false;
          }
          event.preventDefault();
          for (const file of files) {
            insertUploadedImage(file);
          }
          return true;
        },
        handleDrop: (view, event) => {
          if (commentModeRef.current) return true;
          const files = Array.from((event as DragEvent).dataTransfer?.files ?? []);
          if (files.length === 0 || !onUploadRef.current) {
            return false;
          }
          event.preventDefault();
          for (const file of files) {
            const position = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
            insertUploadedImage(file, position);
          }
          return true;
        },
      },
    },
    // Rebuild the editor (and its extension set) when the page direction flips —
    // table resizability is baked into the Table extension configuration.
    [dir, lang, variant],
  );
  // The menus follow the page's own scroll box as it scrolls (see MenuScrollTargetContext).
  // They render once that box is known for this editor: a BubbleMenu takes its options
  // when its plugin starts, and @tiptap/react drops the first update after that.
  const [menuScroll, setMenuScroll] = useState<{ editor: Editor; target: HTMLElement | undefined } | null>(null);
  useEffect(() => {
    // An editor React shows late (inside `Suspense`) is already destroyed here: useEditor
    // destroys one not mounted at once. It then makes another, and this runs again for it.
    if (!editor || editor.isDestroyed) return;
    setMenuScroll({ editor, target: scrollParent(editor.view.dom) ?? undefined });
  }, [editor]);
  const menusReady = editor !== null && menuScroll?.editor === editor;

  // Re-seed when `value` changes externally (differs from what the editor last emitted).
  useEffect(() => {
    if (!editor) {
      return;
    }
    if (value !== lastEmitted.current) {
      lastEmitted.current = value;
      // A new value from outside replaces the document, edits included, as it did
      // when every edit was serialized at once.
      dropPendingEdit();
      // `emitUpdate: false` so re-seeding doesn't bounce back through onChange. Deferred
      // to a microtask so NodeView remounts don't flushSync inside React's commit.
      // Reads the latest value so an earlier queued re-seed can't win over a newer one.
      queueMicrotask(() => {
        if (!editor.isDestroyed) {
          seedMarkdown(editor, valueRef.current);
          loaded.current.set(editor, { source: valueRef.current, serialized: getMarkdown(editor), doc: editor.state.doc });
          reportRewritten([]);
        }
      });
    }
  }, [value, editor, dropPendingEdit, reportRewritten]);

  // The owner's handle on a deferred edit. Unmounting serializes it first: this
  // runs before the owner's own unmount effects, which save the draft.
  useLayoutEffect(() => {
    if (!draftRef) return;
    draftRef.current = { flush: emitPendingEdit, pending: () => pendingEdit.current !== null };
    return () => {
      emitPendingEdit();
      draftRef.current = null;
    };
  }, [draftRef, emitPendingEdit]);
  // Without a handle, still serialize a deferred edit when the editor unmounts. What it
  // reported goes with it: the next editor loads the page as it is then.
  useLayoutEffect(
    () => () => {
      emitPendingEdit();
      reportRewritten([]);
    },
    [emitPendingEdit, reportRewritten],
  );

  // Keep editability in sync. Review mode stays contenteditable so ProseMirror
  // receives exact text selections; mutation handlers above make it read-only.
  // setEditable() defaults to firing an `update` event, which would call onChange
  // with the editor's (possibly still-empty) markdown and clobber a freshly-seeded
  // value — toggling editability is not a content edit.
  useEffect(() => {
    editor?.setEditable(editable, false);
  }, [editable, editor]);

  // Re-run the comment highlight decorations when the comments / active id change
  // (no doc change occurs, so nudge ProseMirror with an empty transaction). Defer to
  // a microtask: dispatching synchronously here can nest a flushSync inside React's
  // commit once the doc has React NodeViews (mdx/callout blocks), which React warns on.
  // biome-ignore lint/correctness/useExhaustiveDependencies: comments/activeCommentId are intentional re-render triggers (read via refs inside the plugin).
  useEffect(() => {
    if (!editor) {
      return;
    }
    queueMicrotask(() => {
      if (!editor.isDestroyed) {
        editor.view.dispatch(redrawTransaction(editor.state.tr));
      }
    });
  }, [comments, activeCommentId, commentMode, editor]);

  // The selection menu's Comment starts the same flow as review mode's Comment.
  const startComment = useCallback((anchor: CommentAnchor) => onAddCommentRef.current?.(anchor), []);

  // Formatting menus and block controls only make sense while the page can change.
  const tools = editable && !commentMode;
  return (
    <div
      className={cn('pl-editor', variant === 'wysiwyg' && 'pl-editor-document', commentMode && 'is-comment-mode', className)}
      data-editor-variant={variant}
      dir={dir}
      lang={lang}
      style={style}
    >
      {editor && variant === 'wysiwyg' && tools ? <DocumentToolbar editor={editor} /> : null}
      {editor && menusReady ? (
        <MenuScrollTargetContext.Provider value={menuScroll?.target}>
          {tools ? <CalloutMenu editor={editor} /> : null}
          {tools ? <ImageControls editor={editor} dir={dir} /> : null}
          {tools ? <EditorBubbleMenu editor={editor} onComment={onAddComment ? startComment : undefined} /> : null}
          {tools ? <TableBubbleMenu editor={editor} dir={dir} /> : null}
          {tools ? <CodeBlockMenu editor={editor} /> : null}
          {commentMode && onAddComment ? <CommentSelectionMenu editor={editor} onAddComment={onAddComment} /> : null}
        </MenuScrollTargetContext.Provider>
      ) : null}
      {editor && tools && variant === 'visual' ? <BlockHandle editor={editor} dir={dir ?? 'ltr'} /> : null}
      {variant === 'wysiwyg' ? (
        <div className="pl-document-scroll">
          <div className="pl-document-page">
            {titleSlot ? <div className="pl-document-title">{titleSlot}</div> : null}
            <EditorContent editor={editor} />
          </div>
        </div>
      ) : (
        <EditorContent editor={editor} />
      )}
      {editor && tools ? <EditorFooter documentMode={variant === 'wysiwyg'} editor={editor} /> : null}
    </div>
  );
}

function CalloutMenu({ editor }: { editor: Editor }) {
  const t = useT();
  const variants = ['note', 'tip', 'info', 'check', 'warning', 'danger'] as const;
  const scrollTarget = useMenuScrollTarget();
  return (
    <BubbleMenu
      data-editor-bubble-menu=""
      editor={editor}
      pluginKey="callout-controls"
      options={{ placement: 'bottom', scrollTarget }}
      // Hidden once the writer types in the callout (see calloutMenuKey), so it
      // never covers the lines being written; a click in the callout brings it back.
      shouldShow={() =>
        editor.isFocused &&
        editor.isActive('callout') &&
        editor.state.selection.empty &&
        !isSlashMenuOpen(editor.state) &&
        !isCalloutMenuHidden(editor.state)
      }
    >
      {/* One scrollable row: on a phone it covers a single line, not two. */}
      <div className="flex max-w-[calc(100vw-2rem)] gap-1 overflow-x-auto rounded-lg border border-border bg-card p-1 shadow-lg">
        {variants.map((variant) => (
          <Button
            onMouseDown={(event) => event.preventDefault()}
            key={variant}
            variant="ghost"
            size="sm"
            className="shrink-0"
            onClick={() =>
              editor
                .chain()
                .focus()
                .updateAttributes('callout', calloutVariantAttributes(editor.getAttributes('callout'), variant))
                // Choosing a type is not typing: keep the menu open to compare types.
                .command(({ tr }) => {
                  keepCalloutMenu(tr);
                  return true;
                })
                .run()
            }
          >
            {t(`editor.slash.${variant}.title`)}
          </Button>
        ))}
        <Button
          onMouseDown={(event) => event.preventDefault()}
          variant="ghost"
          size="sm"
          className="shrink-0"
          onClick={() => editor.chain().focus().unsetCallout().run()}
        >
          {t('editor.callout.remove')}
        </Button>
      </div>
    </BubbleMenu>
  );
}
