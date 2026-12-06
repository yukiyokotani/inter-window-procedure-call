import type { Accessor } from 'solid-js';

import { childrenSource, closeGuardSource, windowTreeSource } from '../binding';
import type { WindowTreeOptions } from '../binding';
import type { Iwpc } from '../iwpc';
import type { ChildInfo, CloseGuard, WindowNode } from '../tree/types';
import { fromSource } from './source';
import type { MaybeAccessor } from './source';

const NONE: readonly ChildInfo[] = Object.freeze([]);

/**
 * This window's connected children (`iwpc.children`): `[]` while there is
 * no instance (and on the server). `iwpc` may be an instance or an
 * accessor of one.
 */
export function createChildren(
  iwpc: MaybeAccessor<Iwpc | null | undefined>
): Accessor<readonly ChildInfo[]> {
  return fromSource<Iwpc, readonly ChildInfo[]>(iwpc, childrenSource, NONE);
}

/**
 * The window tree below this window (`iwpc.tree()`): `undefined` until the
 * first answer, then asked again when this window's children change and
 * every `interval` ms if given.
 */
export function createWindowTree(
  iwpc: MaybeAccessor<Iwpc | null | undefined>,
  options: WindowTreeOptions = {}
): Accessor<WindowNode | undefined> {
  return fromSource<Iwpc, WindowNode | undefined>(
    iwpc,
    (instance) => windowTreeSource(instance, options),
    undefined
  );
}

/**
 * Refuses close requests while `guard` says so, for as long as the owner
 * lives (`iwpc.addCloseGuard`).
 */
export function createCloseGuard(
  iwpc: MaybeAccessor<Iwpc | null | undefined>,
  guard: CloseGuard
): void {
  fromSource<Iwpc, boolean>(
    iwpc,
    (instance) => closeGuardSource(instance, guard),
    false
  );
}
