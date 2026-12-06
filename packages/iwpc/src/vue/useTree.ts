import { toValue } from 'vue';
import type { MaybeRefOrGetter, ShallowRef } from 'vue';

import { childrenSource, closeGuardSource, windowTreeSource } from '../binding';
import type {
  ChildrenHost,
  GuardHost,
  TreeHost,
  WindowTreeOptions
} from '../binding';
import type { ChildInfo, CloseGuard, WindowNode } from '../tree/types';
import { useSource } from './source';

const NONE: readonly ChildInfo[] = Object.freeze([]);

/**
 * This window's connected children (`iwpc.children`): `[]` while there is
 * no instance (and on the server). `iwpc` may be an instance, a ref or a
 * getter.
 */
export function useChildren(
  iwpc: MaybeRefOrGetter<ChildrenHost | null | undefined>
): Readonly<ShallowRef<readonly ChildInfo[]>> {
  return useSource<ChildrenHost, readonly ChildInfo[]>(
    iwpc,
    childrenSource,
    NONE
  );
}

/**
 * The window tree below this window (`iwpc.tree()`): `undefined` until the
 * first answer, then asked again when this window's children change and
 * every `interval` ms if given. `options` may be a ref or a getter: a
 * change starts asking anew.
 */
export function useWindowTree(
  iwpc: MaybeRefOrGetter<TreeHost | null | undefined>,
  options: MaybeRefOrGetter<WindowTreeOptions> = {}
): Readonly<ShallowRef<WindowNode | undefined>> {
  return useSource<
    { readonly host: TreeHost; readonly options: WindowTreeOptions },
    WindowNode | undefined
  >(
    () => {
      const host = toValue(iwpc);
      if (host === null || host === undefined) return host;
      const { interval, timeout, onError } = toValue(options);
      return { host, options: { interval, timeout, onError } };
    },
    ({ host, options: current }) => windowTreeSource(host, current),
    undefined
  );
}

/**
 * Refuses close requests while `guard` says so, for as long as the scope
 * lives (`iwpc.addCloseGuard`).
 */
export function useCloseGuard(
  iwpc: MaybeRefOrGetter<GuardHost | null | undefined>,
  guard: CloseGuard
): void {
  useSource<GuardHost, boolean>(
    iwpc,
    (instance) => closeGuardSource(instance, guard),
    false
  );
}
