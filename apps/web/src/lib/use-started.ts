import { useEffect, useRef, useState } from 'react';

/** Wraps a view callback so that it does nothing once its module is stopped. */
export type Guard = <A extends unknown[]>(
  callback: (...args: A) => void
) => (...args: A) => void;

/**
 * Runs a demo's plain TypeScript module (`src/snippets/<demo>/*.ts`) for as
 * long as the component is mounted: `start` on mount, `dispose()` on unmount.
 * The module knows nothing about React; this hook is the only glue. It is
 * `null` until the first effect has run.
 */
export function useStarted<T extends { dispose(): void }>(
  start: (guard: Guard) => T
): T | null {
  const [started, setStarted] = useState<T | null>(null);
  const startRef = useRef(start);
  useEffect(() => {
    let live = true;
    const instance = startRef.current((callback) => (...args) => {
      if (live) callback(...args);
    });
    setStarted(instance);
    return () => {
      live = false;
      instance.dispose();
      setStarted(null);
    };
  }, []);
  return started;
}
