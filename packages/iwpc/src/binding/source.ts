/**
 * An observable value: the current snapshot, and a way to hear that it
 * changed. `get()` returns the same value (the same object) until a change
 * was announced, so a framework may compare snapshots by identity.
 *
 * A source that owns something (a connection attempt, a subscription to a
 * peer) acquires it on the first `subscribe` and lets go on the last
 * unsubscribe; a binding subscribes for as long as its owner lives.
 */
export interface Source<T> {
  readonly get: () => T;
  /** Calls `onChange` after every change; returns an unsubscribe function. */
  readonly subscribe: (onChange: () => void) => () => void;
}

const never = (): (() => void) => () => {};

/** A source that never changes. */
export function constantSource<T>(value: T): Source<T> {
  return { get: () => value, subscribe: never };
}
