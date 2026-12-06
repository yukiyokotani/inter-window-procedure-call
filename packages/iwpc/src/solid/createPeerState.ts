import type { Accessor } from 'solid-js';

import { peerStateSource } from '../binding';
import type { ObservablePeer } from '../binding';
import type { PeerStatus } from '../peer';
import { fromSource } from './source';
import type { MaybeAccessor } from './source';

/**
 * The connection state of a peer: `'connecting' | 'connected' |
 * 'reconnecting' | 'closed'`, or `undefined` while there is no peer (and on
 * the server). `peer` may be a peer or an accessor of one.
 *
 * The peer object is stable across reloads of the other window, so this is
 * how a component shows "the child reloaded and is back".
 */
export function createPeerState(
  peer: MaybeAccessor<ObservablePeer | null | undefined>
): Accessor<PeerStatus | undefined> {
  return fromSource<ObservablePeer, PeerStatus | undefined>(
    peer,
    peerStateSource,
    undefined
  );
}
