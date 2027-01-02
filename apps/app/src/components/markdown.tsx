import { cn } from '@nibleaf/design-system/lib/utils';
import { PUBLIC_FILES } from '@nibleaf/shared/asset-path';
import { type FolderLinkScope, folderDocumentLink } from '@nibleaf/shared/folder-links';
import { MARKDOWN_PLAIN_LANGUAGE, markdownParseBudget } from '@nibleaf/shared/page-limits';
import { rehypeReaderHeadingIds } from '@nibleaf/shared/reader-heading-ids';
import { readerRenderMode } from '@nibleaf/shared/reader-render-mode';
import type { PathLanguage } from '@nibleaf/shared/site-language';
import type { LanguageFn } from 'highlight.js';
import { type ComponentProps, createContext, type ReactNode, Suspense, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import ReactMarkdown, { type Components, type Options as ReactMarkdownOptions } from 'react-markdown';
import rehypeAutolinkHeadings from 'rehype-autolink-headings';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import { rehypeImageLoading } from '@/components/site/image-loading';
import { Callout } from '@/components/site/mdx/callout';
import { type DocumentationComponents, str } from '@/components/site/mdx/props';
import {
  normalizeMdxBlocks,
  rehypeAuthoredComponentProps,
  rehypeBlockDirection,
  rehypeMermaid,
  remarkCallouts,
  remarkCodeMeta,
  sanitizeSchema,
} from '@/components/site/mdx-config';
import { MermaidBlock } from '@/components/site/mermaid-block';
import { Pre } from '@/components/site/reader-code-block';
import { ContentImage, SectionLink } from '@/components/site/reader-content-controls';
import { CORE_HIGHLIGHT_GRAMMARS, rehypeReaderHighlight } from '@/components/site/reader-highlight';
import { ScrollTable, TableCell, TableHeaderCell } from '@/components/site/scroll-region';
import { lazyHighlightLanguages, lazyHighlightLanguagesNamed } from '@/lib/highlight-languages';
import { HYDRATION_MODULE_ATTRIBUTE, HydrationIsland } from '@/lib/hydration-modules';
import { highlightLanguageModule, mathMarkdownModule, richMarkdownModule } from '@/lib/reader-hydration-modules';
import { authoredSiteHref } from '@/lib/site-authored-paths';
import { isCustomDomainSite, siteHref, siteLanguageParam } from '@/lib/site-paths';

/** Link context for a published site: lets the renderer rewrite authored
 *  root-relative doc links (`/guide`) to the site's base path so they don't
 *  break when the site is served under `/sites/:id` (or a custom domain). */
export interface SiteLinkContext {
  projectId: string;
  lang?: string;
  defaultLanguage?: string;
  version?: string;
  path?: string;
  folderLinks?: boolean;
  folderScope?: FolderLinkScope;
  origin?: string;
  languages?: readonly PathLanguage[];
  /** Changes to the sanitized article, for a view that loads its files elsewhere (a pull request preview). */
  rehypePlugins?: NonNullable<ReactMarkdownOptions['rehypePlugins']>;
}

export interface MarkdownProps {
  content: string;
  imageDimensions?: Record<string, { width: number; height: number }>;
  className?: string;
  site?: SiteLinkContext;
  /** Grammars beyond the core set, loaded for this content (see `Markdown`). */
  highlightGrammars?: Readonly<Record<string, LanguageFn>>;
  /** Set when `content` is already a parse budget's output (`markdownParseBudget(...).content`):
   *  the fence language of its plain-text regions. Otherwise the renderer reads the budget itself. */
  plainLanguage?: string;
}

/** The rich renderer's chunk (see richMarkdownModule). */
export const loadRichMarkdown = () => import('./markdown-rich').then((module) => module.default);
/** KaTeX for pages with math (see mathMarkdownModule). */
export const loadMathMarkdown = () => import('./markdown-math').then((module) => module.mathPlugins);

const RICH_MODULES = [richMarkdownModule];
const RICH_MATH_MODULES = [richMarkdownModule, mathMarkdownModule];
const RICH_MATH_MARKER = { [HYDRATION_MODULE_ATTRIBUTE]: RICH_MATH_MODULES.map((module) => module.key).join(' ') };

/** The modules this page's article island waits on, by the renderer's own
 *  decision (readerRenderMode). The reader's navigation loader awaits them, so
 *  a navigation never shows the island's plain pending body, even where the
 *  line-scan guess before it missed (math that only normalization reveals). */
export const rendererModulesFor = (content: string) => {
  const { rich, math } = readerRenderMode(content);
  if (!rich) return [];
  return math ? RICH_MATH_MODULES : RICH_MODULES;
};

/** Rewrite a root-relative internal doc link to the site base. External URLs,
 *  in-page anchors, mailto/tel, and protocol-relative links are left untouched. */
export function resolveDocHref(href: string | undefined, site: SiteLinkContext | undefined): string | undefined {
  if (!href || !site || href.startsWith(PUBLIC_FILES)) {
    return href;
  }
  if (href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:') || href.startsWith('//')) return href;
  let internal = href;
  const authored = /^[a-z][\w+.-]*:/i.test(href);
  if (authored) {
    try {
      const url = new URL(href);
      if (url.pathname.startsWith(PUBLIC_FILES)) return href;
      if (url.origin !== site.origin && (typeof window === 'undefined' || url.origin !== window.location.origin)) return href;
      const platform = !isCustomDomainSite(site.projectId);
      const project = /^\/sites\/([^/]+)(?:\/|$)/.exec(url.pathname)?.[1];
      if (platform && project !== site.projectId) return href;
      const pathname = platform ? url.pathname.slice(`/sites/${site.projectId}`.length) || '/' : url.pathname;
      internal = `${pathname}${url.search}${url.hash}`;
    } catch {
      return href;
    }
  }
  const basePath = site.path ?? '';
  if (!authored) internal = folderDocumentLink(internal, basePath, site.folderLinks, site.folderScope ?? site)?.href ?? internal;
  const url = new URL(internal, `https://site.invalid/${basePath}`);
  return (authored ? authoredSiteHref : siteHref)(site.projectId, `${url.pathname}${url.search}${url.hash}`, {
    lang: siteLanguageParam(site.lang, site.defaultLanguage),
    version: site.version,
    defaultLanguage: site.defaultLanguage,
    languages: site.languages,
  });
}

// Base document typography (sizes, spacing, rhythm) is owned by typeset.css —
// the reader-configurable engine driven by --typeset-size/-leading/-flow, with
// tables, code blocks and task lists in content-blocks.css, shared with the
// editor. Only behavioural concerns live here: sticky-header scroll margins,
// the table scroll container, the code-block controls, and image borders. typeset
// uses zero-specificity :where() selectors, so any class added here wins.
// Heading scroll margins track the site chrome's sticky header height via
// --content-scroll-mt (set on the chrome wrapper); the 6rem fallback keeps
// editor preview and changelog offsets sane.
// react-markdown passes its hast `node` to custom components; it must not reach
// the DOM (it would render as `node="[object Object]"`).
const htmlComponents: Components = {
  h1: ({ node: _node, ...props }) => <h1 className="scroll-mt-[var(--content-scroll-mt,6rem)]" {...props} />,
  h2: ({ node: _node, ...props }) => <h2 className="scroll-mt-[var(--content-scroll-mt,6rem)]" {...props} />,
  h3: ({ node: _node, ...props }) => <h3 className="scroll-mt-[var(--content-scroll-mt,6rem)]" {...props} />,
  h4: ({ node: _node, ...props }) => <h4 className="scroll-mt-[var(--content-scroll-mt,6rem)]" {...props} />,
  pre: Pre,
  li: TaskListItem,
  input: TaskCheckbox,
  // Authored classes (light/dark image pairs) add to the default frame, and an
  // image without alt text is marked decorative instead of losing the attribute.
  img: ({ node: _node, ...props }) => <img {...props} alt={props.alt ?? ''} className={cn('rounded-xl border border-border', props.className)} />,
};

/** Text of a hast node, without nested lists (a sub-task names its own box).
 *  An image counts as its alt text, so an image-only task is named too. */
function itemText(
  node: { type: string; value?: string; tagName?: string; properties?: { alt?: unknown }; children?: unknown[] } | undefined,
): string {
  if (!node) return '';
  if (node.type === 'text') return node.value ?? '';
  if (node.tagName === 'img') return typeof node.properties?.alt === 'string' ? ` ${node.properties.alt} ` : '';
  if (node.tagName === 'ul' || node.tagName === 'ol' || node.tagName === 'input') return '';
  return ((node.children ?? []) as (typeof node)[]).map(itemText).join('');
}

/** The name for the checkbox of the nearest task item. Every list item sets it
 *  (a plain item to nothing), so a sub-item never borrows its parent's name. */
const TaskItemLabel = createContext<string | undefined>(undefined);

/** GFM task items: the read-only checkbox is named by the item's text, so a
 *  screen reader says "Sandbox shipment booked, checkbox, checked" rather than
 *  an unnamed checkbox (P3-PUB-025; axe `label`). Other items pass through. */
function TaskListItem({ node, children, ...props }: ComponentProps<'li'> & { node?: { children?: unknown[] } }) {
  const isTask = props.className?.split(/\s+/).includes('task-list-item');
  const label = isTask
    ? itemText(node as Parameters<typeof itemText>[0])
        .replace(/\s+/g, ' ')
        .trim() || undefined
    : undefined;
  return (
    <li {...props}>
      <TaskItemLabel.Provider value={label}>{children}</TaskItemLabel.Provider>
    </li>
  );
}

/** A task item's checkbox, wherever it sits in the item: a tight list puts it
 *  directly in the <li>, a loose one inside the item's first paragraph. A box
 *  that already has a name of its own (an authored `title`, `aria-label` or
 *  `aria-labelledby` in raw HTML) keeps it. */
function TaskCheckbox({ node: _node, ...props }: ComponentProps<'input'> & { node?: unknown }) {
  const label = useContext(TaskItemLabel);
  const named = Boolean(props['aria-label'] || props['aria-labelledby'] || props.title);
  return <input {...props} aria-label={named || props.type !== 'checkbox' ? props['aria-label'] : label} />;
}

/** Anchor renderer, built per site-context. Heading self-links (added by
 *  rehype-autolink-headings with the `heading-anchor` class) keep the heading's
 *  own styling — not link color/underline — so headings don't look like broken
 *  hyperlinks. Everything else gets normal link styling and internal doc links
 *  are rewritten to the site base. */
function anchorRenderer(site: SiteLinkContext | undefined) {
  return function Anchor({ className, href, node: _node, ...props }: ComponentProps<'a'> & { node?: unknown }) {
    const isHeadingAnchor = className?.split(/\s+/).includes('heading-anchor');
    if (isHeadingAnchor) {
      return <a className={cn('font-[inherit] text-inherit no-underline hover:no-underline', className)} href={href} {...props} />;
    }
    return (
      <a
        className={cn('font-medium text-primary underline underline-offset-4 hover:decoration-2', className)}
        href={resolveDocHref(href, site)}
        {...props}
      />
    );
  };
}

/** The only component elements reachable without raw HTML: `callout` from
 *  `> [!NOTE]` admonitions (remarkCallouts) and `mermaid` from ```mermaid fences
 *  (rehypeMermaid). Every authored component tag needs raw HTML, so its renderer
 *  ships with the lazy rich renderer (see site/mdx/component-map.tsx). */
export const baseMdxComponents: Pick<DocumentationComponents, 'callout' | 'mermaid'> = {
  callout: ({ type, dir, children }) => (
    <Callout type={str(type)} dir={str(dir)}>
      {children}
    </Callout>
  ),
  mermaid: ({ children }) => <MermaidBlock>{children}</MermaidBlock>,
};

/** The content to show. A client update to content that newly needs KaTeX
 *  (switching pages in a preview, which has no navigation loader) keeps the
 *  current content on screen until the math module is in, rather than the
 *  island's plain pending body, which would show raw TeX. Before the split the
 *  rich module carried KaTeX, so such a switch typeset at once. The first
 *  render (server, hydration) always shows the content as given. */
function useShownContent(content: string): string {
  const [shown, setShown] = useState(content);
  const waitsForMath = content !== shown && mathMarkdownModule.status() !== 'loaded' && rendererModulesFor(content).includes(mathMarkdownModule);
  useEffect(() => {
    if (content === shown) return;
    if (!waitsForMath) {
      setShown(content);
      return;
    }
    let current = true;
    // A failed download shows the content anyway: the island retries and says so.
    mathMarkdownModule
      .load()
      .catch(() => undefined)
      .finally(() => {
        if (current) setShown(content);
      });
    return () => {
      current = false;
    };
  }, [content, shown, waitsForMath]);
  return waitsForMath ? shown : content;
}

/** Whether content can mount without waiting on KaTeX: false only while a
 *  rich page with math waits for the math module on the client. A view that
 *  mounts a freshly fetched page (the dashboard preview, between its loading
 *  skeleton and the page) keeps its own loading state meanwhile, so the article
 *  never appears with raw TeX. A failed download counts as settled: the
 *  island then retries and says so, as everywhere else. */
export function useMathReady(content: string | undefined): boolean {
  const needsMath = useMemo(() => {
    if (typeof content !== 'string') return false;
    const { rich, math } = readerRenderMode(content);
    return rich && math;
  }, [content]);
  const loaded = mathMarkdownModule.status() === 'loaded';
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!needsMath || loaded) return;
    let current = true;
    mathMarkdownModule
      .load()
      .catch(() => undefined)
      .finally(() => {
        if (current) setSettled(true);
      });
    return () => {
      current = false;
    };
  }, [needsMath, loaded]);
  return !needsMath || loaded || settled;
}

/** Render Markdown + MDX-style components (Cards, Tabs, Steps, Callouts…) with
 *  GFM, admonitions, heading anchors, sanitized raw HTML, and code highlighting.
 *  Pass `site` on a published site so internal links resolve to the site base. */
export function Markdown(props: MarkdownProps) {
  // Mounted fresh on the client, not rendered on the server or hydrating its
  // markup: the server snapshot answers during SSR and hydration, and the
  // first render's answer is kept.
  const hydrating = useSyncExternalStore(subscribeNever, notHydrating, isHydrating);
  const [freshMount] = useState(() => !hydrating);
  const content = useShownContent(props.content);
  const mathReady = useMathReady(content);
  // A fresh client mount of a rich page with math (any view that mounts a page
  // after loading it, or after showing nothing) waits for KaTeX, rather than
  // the island's plain pending body, which would show raw TeX. Before the split
  // the rich module carried KaTeX. Server rendering and hydration are unchanged.
  if (freshMount && !mathReady) return <div aria-busy="true" className={props.className} data-markdown-pending="" />;
  return <MarkdownContent {...props} content={content} />;
}

const subscribeNever = () => () => undefined;
const notHydrating = () => false;
const isHydrating = () => true;

/** A page over the parse budget's size cap: all of its source as text. */
function PlainMarkdown({ content, className }: Pick<MarkdownProps, 'content' | 'className'>) {
  return (
    <div className={cn('typeset nibleaf-content', className)}>
      <pre className="whitespace-pre-wrap wrap-anywhere" dir="auto">
        {content}
      </pre>
    </div>
  );
}

/** The text of rendered children (strings, and the elements around them). */
function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  const element = node as { props?: { children?: ReactNode } } | null;
  return element?.props ? textOf(element.props.children) : '';
}

/** A block over the parse budget (a `nibleaf-plain` fence, see `markdownParseBudget`):
 *  its text exactly as written, as text, wrapped like prose in its own direction. */
function PlainRegion({ children }: { children: ReactNode }) {
  return (
    <div className="mt-(--typeset-flow) whitespace-pre-wrap wrap-anywhere" data-markdown-plain="" dir="auto">
      {textOf(children).replace(/\n$/, '')}
    </div>
  );
}

/** Whether a `pre`'s code is a region's fence: its language is the budget's own (`language`), never an authored one. */
const isPlainRegion = (children: ReactNode, language: string): boolean => {
  const code = children as { props?: { className?: unknown } } | null;
  return typeof code?.props?.className === 'string' && code.props.className.split(/\s+/).includes(`language-${language}`);
};

function MarkdownContent(props: MarkdownProps) {
  // Read with the renderer's own Markdown semantics (nested fences, container
  // ends, `r&#117;st`), the same on the server and in the browser, so the
  // modules the server marked are the ones hydration expects. Past the parser's
  // safety bounds, the line-based checks decide, erring towards loading.
  // Blocks over the parse budget arrive as plain-text fences (`budget.content`).
  const { rich, math, usage, budget } = readerRenderMode(props.content);
  if (budget.whole) return <PlainMarkdown content={props.content} className={props.className} />;
  const content = budget.content;
  const languages = usage ? lazyHighlightLanguagesNamed(usage.languages, content) : lazyHighlightLanguages(content);
  if (languages.length === 0) return <MarkdownBody {...props} content={content} plainLanguage={budget.plainLanguage} rich={rich} math={math} />;
  // Code in a language outside the core grammars: its grammars load like the
  // rich renderer (before hydrating, and in the reader's loaders), and until
  // they have, the plain body keeps those blocks readable, unhighlighted.
  const modules = languages.map(highlightLanguageModule);
  const plain = <MarkdownBody {...props} content={content} plainLanguage={budget.plainLanguage} rich={rich} math={math} />;
  const marker = { [HYDRATION_MODULE_ATTRIBUTE]: modules.map((module) => module.key).join(' ') };
  return (
    <Suspense fallback={plain}>
      <HydrationIsland className="contents" {...marker} modules={modules} pending={plain} failed={() => plain}>
        {() => (
          <MarkdownBody
            {...props}
            content={content}
            plainLanguage={budget.plainLanguage}
            rich={rich}
            math={math}
            highlightGrammars={Object.assign({}, ...modules.map((module) => module.read()))}
          />
        )}
      </HydrationIsland>
    </Suspense>
  );
}

function MarkdownBody({
  content,
  imageDimensions,
  className,
  site,
  highlightGrammars,
  plainLanguage,
  rich,
  math,
}: MarkdownProps & { rich: boolean; math: boolean }) {
  if (rich) {
    // The router loads the rich chunk before hydrating markup it rendered, and
    // the reader's loaders before navigating. Until it loads, hydrating keeps
    // the server's markup and a client render shows the plain renderer, which
    // keeps the text readable; so does a chunk that never loads. Only the
    // server render suspends, waiting for the chunk.
    const plain = (
      <MarkdownRenderer
        content={content}
        imageDimensions={imageDimensions}
        className={className}
        site={site}
        highlightGrammars={highlightGrammars}
        plainLanguage={plainLanguage}
      />
    );
    return (
      <Suspense fallback={plain}>
        <HydrationIsland
          className="contents"
          {...(math ? RICH_MATH_MARKER : richMarkdownModule.marker)}
          modules={math ? RICH_MATH_MODULES : RICH_MODULES}
          pending={plain}
          failed={() => plain}
        >
          {() => {
            const Rich = richMarkdownModule.read();
            return (
              <Rich
                content={content}
                plainLanguage={plainLanguage}
                imageDimensions={imageDimensions}
                className={className}
                site={site}
                highlightGrammars={highlightGrammars}
                math={math ? mathMarkdownModule.read() : undefined}
              />
            );
          }}
        </HydrationIsland>
      </Suspense>
    );
  }
  return (
    <MarkdownRenderer
      content={content}
      imageDimensions={imageDimensions}
      className={className}
      site={site}
      highlightGrammars={highlightGrammars}
      plainLanguage={plainLanguage}
    />
  );
}

export function MarkdownRenderer({
  content,
  imageDimensions,
  className,
  site,
  highlightGrammars,
  extraRemarkPlugins = [],
  extraRehypePlugins = [],
  afterSanitizePlugins = [],
  mdxComponents,
  plainLanguage,
}: MarkdownProps & {
  extraRemarkPlugins?: NonNullable<ReactMarkdownOptions['remarkPlugins']>;
  extraRehypePlugins?: NonNullable<ReactMarkdownOptions['rehypePlugins']>;
  /** Internal trusted renderers only: authored HTML must be sanitized first. */
  afterSanitizePlugins?: NonNullable<ReactMarkdownOptions['rehypePlugins']>;
  /** Renderers for authored component tags, supplied by the rich renderer. */
  mdxComponents?: Components;
}) {
  // Content from MarkdownContent arrives as its budget left it (`plainLanguage` set); anything else is read here.
  const budget = plainLanguage === undefined ? markdownParseBudget(content) : null;
  const regionLanguage = budget?.plainLanguage ?? plainLanguage ?? MARKDOWN_PLAIN_LANGUAGE;
  const components = useMemo(() => {
    const mergedComponents: Components = {
      ...htmlComponents,
      ...(site
        ? ({
            h2: ({ node: _node, ...props }) => (
              <div className="reader-heading">
                <h2 className="scroll-mt-[var(--content-scroll-mt,6rem)]" {...props} />
                {props.id && <SectionLink id={props.id} language={site.lang} />}
              </div>
            ),
            h3: ({ node: _node, ...props }) => (
              <div className="reader-heading">
                <h3 className="scroll-mt-[var(--content-scroll-mt,6rem)]" {...props} />
                {props.id && <SectionLink id={props.id} language={site.lang} />}
              </div>
            ),
            h4: ({ node: _node, ...props }) => (
              <div className="reader-heading">
                <h4 className="scroll-mt-[var(--content-scroll-mt,6rem)]" {...props} />
                {props.id && <SectionLink id={props.id} language={site.lang} />}
              </div>
            ),
            // Authored classes (e.g. light/dark image pairs) must keep winning over the default frame.
            img: ({ node: _node, ...props }) => (
              <ContentImage {...props} className={cn('rounded-xl border border-border', props.className)} language={site.lang} />
            ),
          } satisfies Components)
        : {}),
      pre: (props: ComponentProps<'pre'>) =>
        isPlainRegion(props.children, regionLanguage) ? <PlainRegion>{props.children}</PlainRegion> : <Pre {...props} locale={site?.lang} />,
      table: (props: ComponentProps<'table'>) => <ScrollTable {...props} locale={site?.lang} />,
      td: TableCell,
      th: TableHeaderCell,
      a: anchorRenderer(site),
      ...baseMdxComponents,
      ...mdxComponents,
    };
    return mergedComponents;
  }, [site, mdxComponents, regionLanguage]);
  if (budget?.whole) return <PlainMarkdown content={content} className={className} />;
  return (
    // nibleaf-content: the tables, code blocks and task lists styled the same
    // in the editor (content-blocks.css).
    <div className={cn('typeset nibleaf-content', className)}>
      <ReactMarkdown
        components={components}
        remarkPlugins={[remarkGfm, ...extraRemarkPlugins, remarkCallouts, remarkCodeMeta]}
        rehypePlugins={[
          ...extraRehypePlugins,
          rehypeAuthoredComponentProps,
          // Before the sanitizer: it reads authored sizes and light/dark classes
          // to pick the image that loads at once; the rest load as the reader scrolls.
          [rehypeImageLoading, imageDimensions],
          [rehypeSanitize, sanitizeSchema],
          ...afterSanitizePlugins,
          ...(site?.rehypePlugins ?? []),
          rehypeMermaid,
          // Each block lays out by its own script; code stays left to right.
          rehypeBlockDirection,
          // The reader's heading ids, the same ones the search indexer records and
          // the chat's citations are checked against (@nibleaf/shared/reader-headings).
          rehypeReaderHeadingIds,
          // `heading-anchor` class lets the anchor renderer keep heading styling
          // (not link color/underline); tabIndex -1 keeps it out of the tab order.
          [rehypeAutolinkHeadings, { behavior: 'wrap', properties: { className: 'heading-anchor', tabIndex: -1 } }],
          [rehypeReaderHighlight, { grammars: highlightGrammars ? { ...CORE_HIGHLIGHT_GRAMMARS, ...highlightGrammars } : CORE_HIGHLIGHT_GRAMMARS }],
        ]}
      >
        {normalizeMdxBlocks(budget ? budget.content : content)}
      </ReactMarkdown>
    </div>
  );
}
