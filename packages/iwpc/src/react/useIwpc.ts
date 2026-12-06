'use client';

import { useState, useSyncExternalStore } from 'react';

import type { ContractDefinition } from '../contract';
import { createIwpc } from '../iwpc';
import type { Iwpc, IwpcOptions } from '../iwpc';
import { createLifecycleStore, getNull } from './lifecycle';

export interface UseIwpcOptions<
  S extends ContractDefinition = ContractDefinition
> extends IwpcOptions<S> {
  /** The window to serve from. Default: the global `window`. */
  readonly host?: Window | undefined;
}

/**
 * Creates this component's `Iwpc` once it is mounted and disposes it when it
 * unmounts. Returns `null` on the server and during the first render, so
 * gate whatever needs it on `iwpc !== null`.
 *
 * The options are read once, when the component first renders: pass stable
 * handlers (state setters, or functions that read refs), not closures over
 * render state. Use one `useIwpc` per window (and put it high in the tree,
 * or share it through context).
 *
 * Safe under StrictMode: the instance made for the discarded first mount is
 * disposed before the second one is created, and no component ever sees a
 * disposed instance.
 *
 * ```tsx
 * const iwpc = useIwpc({ serve: implement(childApi, handlers) });
 * const { peer } = useParent(iwpc, { remote: parentApi });
 * ```
 */
export function useIwpc<S extends ContractDefinition = ContractDefinition>(
  options: UseIwpcOptions<S> = {}
): Iwpc | null {
  const [store] = useState(() => {
    const { host, ...iwpcOptions } = options;
    return createLifecycleStore<Iwpc>(
      () => createIwpc(host ?? window, iwpcOptions),
      (iwpc) => iwpc.dispose()
    );
  });
  return useSyncExternalStore(store.subscribe, store.getSnapshot, getNull);
}
