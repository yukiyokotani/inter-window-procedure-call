import type { Readable } from 'svelte/store';

import { childrenSource, closeGuardSource, windowTreeSource } from '../binding';
import type { WindowTreeOptions } from '../binding';
import type { Iwpc } from '../iwpc';
import type { ChildInfo, CloseGuard, WindowNode } from '../tree/types';
import { sourceStore } from './source';
import type { MaybeReadable } from './source';

const NONE: readonly ChildInfo[] = Object.freeze([]);

/**
 * A store of this window's connected children (`iwpc.children`): `[]`
 * while there is no instance (and on the server). `iwpc` may be an
 * instance or a store of one.
 */
export function childrenStore(
  iwpc: MaybeReadable<Iwpc | null | undefined>
): Readable<readonly ChildInfo[]> {
  return sourceStore<Iwpc, readonly ChildInfo[]>(iwpc, childrenSource, NONE);
}

/**
 * A store of the window tree below this window (`iwpc.tree()`):
 * `undefined` until the first answer, then asked again when this window's
 * children change and every `interval` ms if given.
 */
export function windowTreeStore(
  iwpc: MaybeReadable<Iwpc | null | undefined>,
  options: WindowTreeOptions = {}
): Readable<WindowNode | undefined> {
  return sourceStore<Iwpc, WindowNode | undefined>(
    iwpc,
    (instance) => windowTreeSource(instance, options),
    undefined
  );
}

/**
 * Refuses close requests while `guard` says so, while the store has a
 * subscriber (`iwpc.addCloseGuard`); its value says whether the guard is
 * in place. `$guard` in a component keeps it for the component's life.
 */
export function closeGuardStore(
  iwpc: MaybeReadable<Iwpc | null | undefined>,
  guard: CloseGuard
): Readable<boolean> {
  return sourceStore<Iwpc, boolean>(
    iwpc,
    (instance) => closeGuardSource(instance, guard),
    false
  );
}
