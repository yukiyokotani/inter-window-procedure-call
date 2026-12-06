import type { MaybeRefOrGetter, ShallowRef } from 'vue';

import { childrenSource, closeGuardSource, windowTreeSource } from '../binding';
import type { WindowTreeOptions } from '../binding';
import type { Iwpc } from '../iwpc';
import type { ChildInfo, CloseGuard, WindowNode } from '../tree/types';
import { useSource } from './source';

const NONE: readonly ChildInfo[] = Object.freeze([]);

/**
 * This window's connected children (`iwpc.children`): `[]` while there is
 * no instance (and on the server). `iwpc` may be an instance, a ref or a
 * getter.
 */
export function useChildren(
  iwpc: MaybeRefOrGetter<Iwpc | null | undefined>
): Readonly<ShallowRef<readonly ChildInfo[]>> {
  return useSource<Iwpc, readonly ChildInfo[]>(iwpc, childrenSource, NONE);
}

/**
 * The window tree below this window (`iwpc.tree()`): `undefined` until the
 * first answer, then asked again when this window's children change and
 * every `interval` ms if given.
 */
export function useWindowTree(
  iwpc: MaybeRefOrGetter<Iwpc | null | undefined>,
  options: WindowTreeOptions = {}
): Readonly<ShallowRef<WindowNode | undefined>> {
  return useSource<Iwpc, WindowNode | undefined>(
    iwpc,
    (instance) => windowTreeSource(instance, options),
    undefined
  );
}

/**
 * Refuses close requests while `guard` says so, for as long as the scope
 * lives (`iwpc.addCloseGuard`).
 */
export function useCloseGuard(
  iwpc: MaybeRefOrGetter<Iwpc | null | undefined>,
  guard: CloseGuard
): void {
  useSource<Iwpc, boolean>(
    iwpc,
    (instance) => closeGuardSource(instance, guard),
    false
  );
}
