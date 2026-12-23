/** What `embed.js` and the panel page call each other's messages (src/embed/help-panel.js). */
const MESSAGE_SOURCE = 'nibleaf-help';

/** The ordinary docs address of the page a help panel shows, for a link the reader keeps. */
export function withoutEmbedParams(href: string): string {
  const url = new URL(href);
  url.searchParams.delete('embed');
  url.searchParams.delete('section');
  return url.href;
}

/** The product's own origin, as far as this browser tells a framed page. */
const embedderOrigin = (): string | null => {
  if (typeof window === 'undefined' || window.parent === window) return null;
  const ancestor = window.location.ancestorOrigins?.[0];
  if (ancestor) return ancestor;
  try {
    return new URL(document.referrer).origin;
  } catch {
    return null;
  }
};

/** Whether the panel is in a website on this list. True where it isn't framed, or the browser doesn't say. */
export function isListedEmbedder(allowedOrigins: readonly string[]): boolean {
  if (!allowedOrigins.length) return false;
  const embedder = embedderOrigin();
  return !embedder || embedder === window.location.origin || allowedOrigins.includes(embedder);
}

/**
 * Tell the product's page that the panel is showing docs, or asks to close.
 * Only a website the site's Admin listed can receive it: the message names its
 * exact receiver, never `*`. It carries nothing about the page or the reader
 * but which way the docs read, so the product's close button never covers them.
 */
export function postToProduct(message: { type: 'ready'; dir: 'ltr' | 'rtl' } | { type: 'close' }, allowedOrigins: readonly string[]): void {
  if (window.parent === window) return;
  const receivers = [window.location.origin, ...allowedOrigins];
  const embedder = embedderOrigin();
  for (const origin of embedder && receivers.includes(embedder) ? [embedder] : receivers) {
    window.parent.postMessage({ source: MESSAGE_SOURCE, ...message }, origin);
  }
}
