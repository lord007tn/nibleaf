export function revision(value: string | null | undefined) {
  const id = value?.trim();
  return id && !/^(?:dev|development|unknown|undefined|null|local|latest|0+)$/i.test(id) ? id : null;
}

// Keep responses that arrive before the dashboard mounts. An older, slower
// request must not clear a newer notice or undo a rollback.
let started = 0;
let applied = 0;
let latest: string | null = null;
const listeners = new Set<(id: string) => void>();

export function subscribeToRevision(listener: (id: string) => void) {
  listeners.add(listener);
  if (latest) listener(latest);
  return () => listeners.delete(listener);
}

export function beginRevisionCheck() {
  const request = ++started;
  return (value: string | null) => {
    const id = revision(value);
    if (!id || request < applied) return;
    applied = request;
    if (latest === id) return;
    latest = id;
    for (const listener of listeners) listener(id);
  };
}
