/**
 * A resource that exists only while something is subscribed to it: created
 * by the first `subscribe`, released by the last unsubscribe. With
 * `useSyncExternalStore` this gives React-correct lifecycle management with
 * no `setState` in an effect: StrictMode's mount → unmount → mount cycle
 * simply releases the first resource and creates a second one, and render
 * never sees a resource that was already released.
 */
export interface LifecycleStore<T> {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => T | null;
}

export function createLifecycleStore<T>(
  create: () => T,
  release: (resource: T) => void
): LifecycleStore<T> {
  let current: T | null = null;
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener) => {
      if (current === null) current = create();
      listeners.add(listener);
      // The snapshot was `null` when this component rendered.
      listener();
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0 || current === null) return;
        const resource = current;
        current = null;
        release(resource);
      };
    },
    getSnapshot: () => current
  };
}

export const noopSubscribe = (): (() => void) => () => {};
export const getNull = (): null => null;
