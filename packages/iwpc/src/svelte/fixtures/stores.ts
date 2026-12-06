import { writable } from 'svelte/store';
import type { Writable } from 'svelte/store';

import { busStore, iwpcStore, parentStore, peerStateStore } from '..';
import type { IwpcStoreOptions } from '..';
import type { ObservablePeer } from '../../binding';
import { events, parentApi } from '../../test-helpers/binding';

/**
 * The stores of one "app", as a module of an application would export them.
 * `App.svelte` uses them with `$store`.
 */
export function createAppStores(
  options: IwpcStoreOptions = {},
  busName = 'svelte-app'
) {
  const iwpc = iwpcStore(options);
  const child: Writable<ObservablePeer | null> = writable(null);
  return {
    iwpc,
    parent: parentStore(iwpc, { remote: parentApi }),
    bus: busStore(iwpc, busName, events),
    child,
    childState: peerStateStore(child)
  };
}

export type AppStores = ReturnType<typeof createAppStores>;
