import type { Iwpc } from '../iwpc';
import { checkDuration } from '../peer';
import type { ChildInfo, CloseGuard, WindowNode } from '../tree/types';
import type { Source } from './source';

/** What `childrenSource` needs of an instance. */
export type ChildrenHost = Pick<Iwpc, 'children' | 'onChildrenChange'>;
/** What `closeGuardSource` needs of an instance. */
export type GuardHost = Pick<Iwpc, 'addCloseGuard'>;

/** This window's connected children, in the order they joined. */
export function childrenSource(
  iwpc: ChildrenHost
): Source<readonly ChildInfo[]> {
  return {
    get: () => iwpc.children,
    subscribe: (onChange) => iwpc.onChildrenChange(() => onChange())
  };
}

export interface WindowTreeOptions {
  /** Ask again every `interval` ms as well (deeper windows change unseen). */
  readonly interval?: number | undefined;
  /** How long each window may take to answer `tree()`. */
  readonly timeout?: number | undefined;
  /**
   * Called when `iwpc.tree()` rejects (the instance was disposed, an
   * invalid timeout). The value stays the last answer. Without it the
   * error is ignored.
   */
  readonly onError?: ((error: unknown) => void) | undefined;
}

/** What the tree bindings need of an instance. */
export type TreeHost = Pick<Iwpc, 'tree' | 'onChildrenChange'>;

/**
 * `iwpc.tree()` while subscribed: `undefined` until the first answer, then
 * the latest. Asked again whenever this window's children change, and
 * every `interval` ms if given. One question at a time: a change while
 * one is out asks once more when it is answered, so a slow tree is never
 * starved. Back to `undefined` when the last subscriber leaves.
 * `interval` and `timeout` must be positive (`RangeError`).
 */
export function windowTreeSource(
  iwpc: TreeHost,
  options: WindowTreeOptions = {}
): Source<WindowNode | undefined> {
  checkDuration(options.interval, 'interval');
  checkDuration(options.timeout, 'timeout');
  let value: WindowNode | undefined;
  const listeners = new Set<() => void>();
  let stop: (() => void) | undefined;
  /** Subscriptions so far: an answer for an earlier one is dropped. */
  let epoch = 0;
  let pending = false;
  let again = false;
  const ask = (): void => {
    if (pending) {
      again = true;
      return;
    }
    pending = true;
    again = false;
    const asked = epoch;
    const settle = (): void => {
      pending = false;
      if (again && stop !== undefined) ask();
    };
    iwpc
      .tree(options.timeout === undefined ? {} : { timeout: options.timeout })
      .then(
        (node) => {
          if (asked === epoch && stop !== undefined) {
            value = node;
            for (const listener of [...listeners]) listener();
          }
          settle();
        },
        (error: unknown) => {
          if (asked === epoch && stop !== undefined) options.onError?.(error);
          settle();
        }
      );
  };
  const start = (): (() => void) => {
    const offChildren = iwpc.onChildrenChange(ask);
    const timer =
      options.interval === undefined
        ? undefined
        : setInterval(ask, options.interval);
    return () => {
      offChildren();
      clearInterval(timer);
    };
  };
  return {
    get: () => value,
    subscribe(onChange) {
      const entry = (): void => onChange();
      listeners.add(entry);
      if (stop === undefined) {
        stop = start();
        ask();
      }
      return () => {
        listeners.delete(entry);
        if (listeners.size > 0 || stop === undefined) return;
        stop();
        stop = undefined;
        epoch += 1;
        again = false;
        value = undefined;
      };
    }
  };
}

/**
 * Adds `guard` (`iwpc.addCloseGuard`) while subscribed: a binding keeps it
 * for as long as its owner lives. The snapshot says whether it is added.
 */
export function closeGuardSource(
  iwpc: GuardHost,
  guard: CloseGuard
): Source<boolean> {
  let remove: (() => void) | undefined;
  let count = 0;
  return {
    get: () => remove !== undefined,
    subscribe(onChange) {
      count += 1;
      if (remove === undefined) {
        remove = iwpc.addCloseGuard(guard);
        onChange();
      }
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        count -= 1;
        if (count > 0 || remove === undefined) return;
        remove();
        remove = undefined;
      };
    }
  };
}
