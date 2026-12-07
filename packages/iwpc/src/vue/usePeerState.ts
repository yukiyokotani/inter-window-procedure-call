import type { MaybeRefOrGetter, ShallowRef } from 'vue';

import { peerStateSource } from '../binding';
import type { ObservablePeer } from '../binding';
import type { PeerStatus } from '../peer';
import { useSource } from './source';

/**
 * The connection state of a peer: `'connecting' | 'connected' |
 * 'reconnecting' | 'closed'`, or `undefined` while there is no peer (and on
 * the server). `peer` may be a peer, a ref or a getter.
 *
 * The peer object is stable across reloads of the other window, so this is
 * how a component shows "the child reloaded and is back".
 */
export function usePeerState(
  peer: MaybeRefOrGetter<ObservablePeer | null | undefined>
): Readonly<ShallowRef<PeerStatus | undefined>> {
  return useSource<ObservablePeer, PeerStatus | undefined>(
    peer,
    peerStateSource,
    undefined
  );
}
