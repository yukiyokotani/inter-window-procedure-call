import type { Signal } from '@angular/core';

import { childrenSource, closeGuardSource, windowTreeSource } from '../binding';
import type { WindowTreeOptions } from '../binding';
import type { Iwpc } from '../iwpc';
import type { ChildInfo, CloseGuard, WindowNode } from '../tree/types';
import { injectSource } from './source';
import type { MaybeSignal } from './source';

const NONE: readonly ChildInfo[] = Object.freeze([]);

/**
 * This window's connected children (`iwpc.children`): `[]` while there is
 * no instance (and on the server). `iwpc` may be an instance or a signal
 * of one.
 */
export function injectChildren(
  iwpc: MaybeSignal<Iwpc | null | undefined>
): Signal<readonly ChildInfo[]> {
  return injectSource<Iwpc, readonly ChildInfo[]>(iwpc, childrenSource, NONE);
}

/**
 * The window tree below this window (`iwpc.tree()`): `undefined` until the
 * first answer, then asked again when this window's children change and
 * every `interval` ms if given.
 */
export function injectWindowTree(
  iwpc: MaybeSignal<Iwpc | null | undefined>,
  options: WindowTreeOptions = {}
): Signal<WindowNode | undefined> {
  return injectSource<Iwpc, WindowNode | undefined>(
    iwpc,
    (instance) => windowTreeSource(instance, options),
    undefined
  );
}

/**
 * Refuses close requests while `guard` says so, for as long as the
 * injection context lives (`iwpc.addCloseGuard`).
 */
export function injectCloseGuard(
  iwpc: MaybeSignal<Iwpc | null | undefined>,
  guard: CloseGuard
): void {
  // The returned signal is not read: its effect holds the guard.
  injectSource<Iwpc, boolean>(
    iwpc,
    (instance) => closeGuardSource(instance, guard),
    false
  );
}
