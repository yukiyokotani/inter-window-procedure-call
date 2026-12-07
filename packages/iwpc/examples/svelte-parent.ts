import type { Peer } from '@silurus/iwpc';
import { iwpcStore, peerStateStore } from '@silurus/iwpc/svelte';
import { get, writable } from 'svelte/store';

import { childApi } from './contract';

export const iwpc = iwpcStore();

// The parent opens windows from event handlers, so it keeps the peer in a
// store of its own.
export const child = writable<Peer<typeof childApi> | null>(null);
export const childState = peerStateStore(child); // undefined until there is a peer

// Call it from a click handler of a component that uses `$childState` (or
// `$iwpc`): that subscription is what keeps the instance alive.
export async function open() {
  const instance = get(iwpc);
  if (instance !== null) {
    child.set(await instance.open('/child/', { remote: childApi }));
  }
}
