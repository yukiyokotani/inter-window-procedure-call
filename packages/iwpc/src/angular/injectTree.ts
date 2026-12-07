import type { Signal } from '@angular/core';

import { childrenSource, closeGuardSource, windowTreeSource } from '../binding';
import type {
  ChildrenHost,
  GuardHost,
  TreeHost,
  WindowTreeOptions
} from '../binding';
import type { ChildInfo, CloseGuard, WindowNode } from '../tree/types';
import { injectSource, read } from './source';
import type { MaybeSignal } from './source';

const NONE: readonly ChildInfo[] = Object.freeze([]);

/**
 * This window's connected children (`iwpc.children`): `[]` while there is
 * no instance (and on the server). `iwpc` may be an instance or a signal
 * of one.
 */
export function injectChildren(
  iwpc: MaybeSignal<ChildrenHost | null | undefined>
): Signal<readonly ChildInfo[]> {
  return injectSource<ChildrenHost, readonly ChildInfo[]>(
    iwpc,
    childrenSource,
    NONE
  );
}

/**
 * The window tree below this window (`iwpc.tree()`): `undefined` until the
 * first answer, then asked again when this window's children change and
 * every `interval` ms if given. `options` may be a signal: a
 * change starts asking anew.
 */
export function injectWindowTree(
  iwpc: MaybeSignal<TreeHost | null | undefined>,
  options: MaybeSignal<WindowTreeOptions> = {}
): Signal<WindowNode | undefined> {
  return injectSource<
    { readonly host: TreeHost; readonly options: WindowTreeOptions },
    WindowNode | undefined
  >(
    () => {
      const host = read(iwpc);
      if (host === null || host === undefined) return host;
      const { interval, timeout, onError } = read(options);
      return { host, options: { interval, timeout, onError } };
    },
    ({ host, options: current }) => windowTreeSource(host, current),
    undefined
  );
}

/**
 * Refuses close requests while `guard` says so, for as long as the
 * injection context lives (`iwpc.addCloseGuard`).
 */
export function injectCloseGuard(
  iwpc: MaybeSignal<GuardHost | null | undefined>,
  guard: CloseGuard
): void {
  // The returned signal is not read: its effect holds the guard.
  injectSource<GuardHost, boolean>(
    iwpc,
    (instance) => closeGuardSource(instance, guard),
    false
  );
}
