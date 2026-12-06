import type { Readable } from 'svelte/store';

import { peerStateSource } from '../binding';
import type { ObservablePeer } from '../binding';
import type { PeerStatus } from '../peer';
import { sourceStore } from './source';
import type { MaybeReadable } from './source';

/**
 * A store of a peer's connection state: `'connecting' | 'connected' |
 * 'reconnecting' | 'closed'`, or `undefined` while there is no peer (and on
 * the server). `peer` may be a peer or a store of one.
 *
 * The peer object is stable across reloads of the other window, so this is
 * how a component shows "the child reloaded and is back".
 */
export function peerStateStore(
  peer: MaybeReadable<ObservablePeer | null | undefined>
): Readable<PeerStatus | undefined> {
  return sourceStore<ObservablePeer, PeerStatus | undefined>(
    peer,
    peerStateSource,
    undefined
  );
}
