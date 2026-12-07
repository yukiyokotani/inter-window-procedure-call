/**
 * Liveness helpers for the parent of a window it holds a reference to.
 * Browsers do not report that a popup or iframe went away, so the parent
 * polls `closed`. (`$/bye` on `pagehide` usually arrives first; this covers
 * crashes and windows closed before iwpc loaded.)
 */
export interface ClosableWindow {
  readonly closed: boolean;
}

export const CLOSED_POLL_INTERVAL = 250;

/** Calls `onClosed` once when `target.closed` becomes true. Returns a stop function. */
export function watchClosed(
  target: ClosableWindow,
  onClosed: () => void,
  interval: number = CLOSED_POLL_INTERVAL
): () => void {
  const isClosed = (): boolean => {
    try {
      return target.closed;
    } catch {
      return true;
    }
  };
  const handle = setInterval(() => {
    if (!isClosed()) return;
    clearInterval(handle);
    onClosed();
  }, interval);
  return () => clearInterval(handle);
}
