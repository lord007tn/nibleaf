import { createContext } from 'react';

/** A surrounding shell can move its recovery action into the failed route. */
export const RouteErrorTarget = createContext<((node: HTMLDivElement | null) => void) | null>(null);

const DASHBOARD_CHUNK = 'Dashboard chunk: ';

export function isChunkFailure(error: unknown) {
  return error instanceof Error && error.message.startsWith(DASHBOARD_CHUNK);
}

// Vite rethrows this same object. Preserve the URL and stack, but prevent
// lazyRouteComponent from reloading the page based on the browser's prefix.
export function markChunkFailure(event: Event) {
  const payload = (event as Event & { payload?: unknown }).payload;
  if (payload instanceof Error && !isChunkFailure(payload)) payload.message = DASHBOARD_CHUNK + payload.message;
}
