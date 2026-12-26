import type { LanguageFn } from 'highlight.js';
import type { LazyHighlightLanguage } from '@/lib/highlight-languages';
import { HYDRATION_MODULE_ATTRIBUTE, type HydrationModule, hydrationModule, loadServerRenderedModules } from '@/lib/hydration-modules';

/*
 * The reader's code-split renderers whose markup is server-rendered. The router
 * loads the ones a page was rendered with before hydrating, and the reader's
 * loaders load an article's renderers before navigating to it. Each one's
 * `HydrationIsland` carries its marker. It loads with the reader's page code,
 * so keep it to these declarations.
 */

/** The article renderer (Markdown, GFM, code highlighting): pages with an
 *  article, not the API reference or a not-found page. */
export const articleMarkdownModule = hydrationModule('markdown', () => import('@/components/markdown').then((module) => module.Markdown));

/** Raw HTML/MDX components and math (parse5, KaTeX): only pages that use them.
 *  It loads through the article renderer, which it builds on: its preload list
 *  then stays in that chunk, out of every page's first load. */
export const richMarkdownModule = hydrationModule('markdown-rich', () => import('@/components/markdown').then((module) => module.loadRichMarkdown()));

/** KaTeX and the math syntax: only pages with math (PUB-017). It loads through
 *  the article renderer too, for the same reason. */
export const mathMarkdownModule = hydrationModule('markdown-math', () => import('@/components/markdown').then((module) => module.loadMathMarkdown()));

/** The reader inside a product's help panel: only pages with `?embed=panel`. */
export const helpPanelModule = hydrationModule('help-panel', () =>
  import('@/components/site/help-panel/help-panel-shell').then((module) => module.default),
);

const HIGHLIGHT_KEY_PREFIX = 'hljs-';
const highlightModules = new Map<string, HydrationModule<Record<string, LanguageFn>>>();

/** A highlight.js grammar outside the article renderer's core set (and the
 *  grammars it embeds): only articles with code in that language load it. */
export const highlightLanguageModule = (name: LazyHighlightLanguage): HydrationModule<Record<string, LanguageFn>> => {
  let module = highlightModules.get(name);
  if (!module) {
    module = hydrationModule(`${HIGHLIGHT_KEY_PREFIX}${name}`, () =>
      import('@/components/site/highlight-grammars').then((grammars) => grammars.loadHighlightGrammars(name)),
    );
    highlightModules.set(name, module);
  }
  return module;
};

/** The renderer modules beyond the article's own that a page needs: the rich
 *  renderer for raw HTML/MDX or math, and KaTeX only with it (the plain
 *  renderer has no math syntax, so a code-only page never fetches KaTeX). */
export const articleRendererModules = async (content: string) => {
  const { needsMathMarkdown, needsRichMarkdown } = await import('@nibleaf/shared/reader-rich');
  return needsRichMarkdown(content) ? [richMarkdownModule, ...(needsMathMarkdown(content) ? [mathMarkdownModule] : [])] : [];
};

/** Loads the renderers an article needs before it renders, so navigating to it
 *  never shows a fallback first. Never rejects: a failed download is left to
 *  the article's island, which retries and says so inline (not the route's
 *  error page). */
export const loadArticleRenderer = async (source: string): Promise<void> => {
  const article = articleMarkdownModule.load().catch(() => undefined);
  // Only article navigation needs the budget scanner. This module also loads
  // with the eager page shell, before the article renderer is requested.
  const budget =
    typeof source === 'string'
      ? await import('@nibleaf/shared/page-limits').then(({ markdownParseBudget }) => markdownParseBudget(source)).catch(() => null)
      : null;
  if (!budget || budget.whole) {
    await article;
    return;
  }
  // What the renderer reads: blocks over the parse budget are plain text.
  const { content } = budget;
  const grammars = import('@/lib/highlight-languages')
    .then((languages) => Promise.all(languages.lazyHighlightLanguages(content).map((name) => highlightLanguageModule(name).load())))
    .catch(() => undefined);
  const guessed = articleRendererModules(content)
    .then((modules) => Promise.allSettled(modules.map((module) => module.load())))
    .catch(() => undefined);
  // The line scan's guess starts at once; then, with the article module (which
  // holds the parser) loaded, the renderer's own decision is awaited too, so
  // the island never falls back to the plain renderer after navigating.
  const decided = article
    .then(async (loaded) => {
      if (!loaded) return;
      const { rendererModulesFor } = await import('@/components/markdown');
      await Promise.allSettled(rendererModulesFor(content).map((module) => module.load()));
    })
    .catch(() => undefined);
  await Promise.all([guessed, decided, grammars]);
};

/** Loads the reader modules whose markup is in the server HTML under `root`
 *  (the router's `hydrate` hook). */
export const loadServerRenderedReaderModules = (root: ParentNode) => {
  const languages = new Set<string>();
  for (const node of root.querySelectorAll(`[${HYDRATION_MODULE_ATTRIBUTE}]`)) {
    for (const key of node.getAttribute(HYDRATION_MODULE_ATTRIBUTE)?.split(/\s+/) ?? []) {
      if (key.startsWith(HIGHLIGHT_KEY_PREFIX)) languages.add(key.slice(HIGHLIGHT_KEY_PREFIX.length));
    }
  }
  // Keys come from the server's own markup, and only name lazy languages.
  const grammars = [...languages].map((name) => highlightLanguageModule(name as LazyHighlightLanguage));
  return loadServerRenderedModules(root, [helpPanelModule, articleMarkdownModule, richMarkdownModule, mathMarkdownModule, ...grammars]);
};
