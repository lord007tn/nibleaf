/**
 * Where "Skip to main content" lands, most specific first:
 * 1. `#main-content` — the dashboard and site layouts' content wrapper;
 * 2. `[data-main-content]` — a screen that renders without those layouts (the
 *    editor canvas, preview) marks its own content region;
 * 3. the page's `<main>` / `role="main"` landmark.
 * Hidden matches (e.g. a closed layout kept mounted) are skipped.
 */
const MAIN_CONTENT_SELECTORS = ['#main-content', '[data-main-content]', 'main', '[role="main"]'];

const isRendered = (element: HTMLElement) => !element.closest('[hidden], [inert], [aria-hidden="true"]');

export function findMainContent(root: ParentNode = document): HTMLElement | null {
  for (const selector of MAIN_CONTENT_SELECTORS) {
    const match = [...root.querySelectorAll<HTMLElement>(selector)].find(isRendered);
    if (match) return match;
  }
  return null;
}
