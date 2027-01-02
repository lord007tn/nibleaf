import { findMainContent } from '@nibleaf/design-system/lib/main-content';
import { useT } from '@nibleaf/i18n/react';

export { findMainContent };

/** Moves focus to the main content so keyboard and screen-reader users skip the sidebar and header. */
export function skipToMainContent(root: ParentNode = document): boolean {
  const target = findMainContent(root);
  if (!target) return false;
  // Make a non-interactive region focusable without adding it to the tab order.
  if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
  target.focus();
  target.scrollIntoView?.({ block: 'start' });
  return true;
}

/** Keyboard users jump past the sidebar. The first focusable control on every signed-in screen. */
export function SkipToContent() {
  const t = useT();
  return (
    <button
      className="sr-only rounded-md bg-background px-3 py-2 font-medium text-sm shadow-md outline-none ring-3 ring-ring/50 focus:not-sr-only focus:fixed focus:start-3 focus:top-3 focus:z-[100]"
      onClick={() => skipToMainContent()}
      type="button"
    >
      {t('nav.skipToContent')}
    </button>
  );
}
