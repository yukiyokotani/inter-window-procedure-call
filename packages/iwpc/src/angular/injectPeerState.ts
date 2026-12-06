import type { Signal } from '@angular/core';

import { peerStateSource } from '../binding';
import type { ObservablePeer } from '../binding';
import type { PeerStatus } from '../peer';
import { injectSource } from './source';
import type { MaybeSignal } from './source';

/**
 * The connection state of a peer: `'connecting' | 'connected' |
 * 'reconnecting' | 'closed'`, or `undefined` while there is no peer (and on
 * the server). `peer` may be a peer or a signal of one.
 *
 * The peer object is stable across reloads of the other window, so this is
 * how a component shows "the child reloaded and is back".
 */
export function injectPeerState(
  peer: MaybeSignal<ObservablePeer | null | undefined>
): Signal<PeerStatus | undefined> {
  return injectSource<ObservablePeer, PeerStatus | undefined>(
    peer,
    peerStateSource,
    undefined
  );
}
