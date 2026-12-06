import type { Accessor } from 'solid-js';

import { childrenSource, closeGuardSource, windowTreeSource } from '../binding';
import type {
  ChildrenHost,
  GuardHost,
  TreeHost,
  WindowTreeOptions
} from '../binding';
import type { ChildInfo, CloseGuard, WindowNode } from '../tree/types';
import { fromSource, read } from './source';
import type { MaybeAccessor } from './source';

const NONE: readonly ChildInfo[] = Object.freeze([]);

/**
 * This window's connected children (`iwpc.children`): `[]` while there is
 * no instance (and on the server). `iwpc` may be an instance or an
 * accessor of one.
 */
export function createChildren(
  iwpc: MaybeAccessor<ChildrenHost | null | undefined>
): Accessor<readonly ChildInfo[]> {
  return fromSource<ChildrenHost, readonly ChildInfo[]>(
    iwpc,
    childrenSource,
    NONE
  );
}

/**
 * The window tree below this window (`iwpc.tree()`): `undefined` until the
 * first answer, then asked again when this window's children change and
 * every `interval` ms if given. `options` may be an accessor: a
 * change starts asking anew.
 */
export function createWindowTree(
  iwpc: MaybeAccessor<TreeHost | null | undefined>,
  options: MaybeAccessor<WindowTreeOptions> = {}
): Accessor<WindowNode | undefined> {
  return fromSource<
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
 * Refuses close requests while `guard` says so, for as long as the owner
 * lives (`iwpc.addCloseGuard`).
 */
export function createCloseGuard(
  iwpc: MaybeAccessor<GuardHost | null | undefined>,
  guard: CloseGuard
): void {
  fromSource<GuardHost, boolean>(
    iwpc,
    (instance) => closeGuardSource(instance, guard),
    false
  );
}
