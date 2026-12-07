import type { Readable } from 'svelte/store';

import { childrenSource, closeGuardSource, windowTreeSource } from '../binding';
import type {
  ChildrenHost,
  GuardHost,
  TreeHost,
  WindowTreeOptions
} from '../binding';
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
  iwpc: MaybeReadable<ChildrenHost | null | undefined>
): Readable<readonly ChildInfo[]> {
  return sourceStore<ChildrenHost, readonly ChildInfo[]>(
    iwpc,
    childrenSource,
    NONE
  );
}

/**
 * A store of the window tree below this window (`iwpc.tree()`):
 * `undefined` until the first answer, then asked again when this window's
 * children change and every `interval` ms if given. The options are read
 * once: make a new store to change them.
 */
export function windowTreeStore(
  iwpc: MaybeReadable<TreeHost | null | undefined>,
  options: WindowTreeOptions = {}
): Readable<WindowNode | undefined> {
  return sourceStore<TreeHost, WindowNode | undefined>(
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
  iwpc: MaybeReadable<GuardHost | null | undefined>,
  guard: CloseGuard
): Readable<boolean> {
  return sourceStore<GuardHost, boolean>(
    iwpc,
    (instance) => closeGuardSource(instance, guard),
    false
  );
}
