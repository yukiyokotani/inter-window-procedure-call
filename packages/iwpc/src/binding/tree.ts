import type { Iwpc } from '../iwpc';
import type { ChildInfo, CloseGuard, WindowNode } from '../tree/types';
import type { Source } from './source';

/** This window's connected children, in the order they joined. */
export function childrenSource(
  iwpc: Pick<Iwpc, 'children' | 'onChildrenChange'>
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
}

/**
 * `iwpc.tree()` while subscribed: `undefined` until the first answer, then
 * the latest. Asked again whenever this window's children change, and
 * every `interval` ms if given.
 */
export function windowTreeSource(
  iwpc: Pick<Iwpc, 'tree' | 'onChildrenChange'>,
  options: WindowTreeOptions = {}
): Source<WindowNode | undefined> {
  let value: WindowNode | undefined;
  const listeners = new Set<() => void>();
  let stop: (() => void) | undefined;
  let asked = 0;
  const ask = (): void => {
    const n = ++asked;
    iwpc
      .tree(options.timeout === undefined ? {} : { timeout: options.timeout })
      .then(
        (node) => {
          // Only the latest question, and only while someone listens.
          if (n !== asked || stop === undefined) return;
          value = node;
          for (const listener of [...listeners]) listener();
        },
        () => {}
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
      };
    }
  };
}

/**
 * Adds `guard` (`iwpc.addCloseGuard`) while subscribed: a binding keeps it
 * for as long as its owner lives. The snapshot says whether it is added.
 */
export function closeGuardSource(
  iwpc: Pick<Iwpc, 'addCloseGuard'>,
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
