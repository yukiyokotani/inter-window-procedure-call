import { readable } from 'svelte/store';
import type { Readable } from 'svelte/store';

import { createHostIwpc } from '../binding';
import type { HostIwpcOptions } from '../binding';
import type { ContractDefinition } from '../contract';
import type { Iwpc } from '../iwpc';
import { isServer } from './source';

export type IwpcStoreOptions<
  S extends ContractDefinition = ContractDefinition
> = HostIwpcOptions<S>;

/**
 * A store of this window's `Iwpc`. The instance exists while the store has
 * a subscriber: it is created a microtask after the first one arrives and
 * disposed when the last one leaves. The value is `null` before that, after
 * it, and always on the server.
 *
 * In a component, `$iwpc` (or passing the store to `parentStore` /
 * `busStore` and using those) subscribes for the life of the component, so
 * the instance lives as long as the component does. The store itself may be
 * created anywhere, a module included: creating it does nothing.
 *
 * Because of the microtask, the first render on the client sees `null`, as
 * the server render does, and a subscriber that leaves at once (`get(store)`
 * on a store nobody else subscribes to) creates nothing and reads `null`.
 *
 * The options are read once per instance, when it is created. Use one store
 * per window.
 *
 * ```ts
 * export const iwpc = iwpcStore({ serve: implement(childApi, handlers) });
 * export const parent = parentStore(iwpc, { remote: parentApi });
 * // in a component: {$parent.state}
 * ```
 */
export function iwpcStore<S extends ContractDefinition = ContractDefinition>(
  options: IwpcStoreOptions<S> = {}
): Readable<Iwpc | null> {
  return readable<Iwpc | null>(null, (set) => {
    // No global `window`: a server. Nothing is created, whatever `host` is.
    if (isServer()) return;
    let instance: Iwpc | null = null;
    let stopped = false;
    queueMicrotask(() => {
      if (stopped) return;
      instance = createHostIwpc(options);
      set(instance);
    });
    return () => {
      stopped = true;
      set(null);
      instance?.dispose();
    };
  });
}
