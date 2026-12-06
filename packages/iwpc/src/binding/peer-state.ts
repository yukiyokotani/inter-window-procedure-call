import type { Peer, PeerStatus } from '../peer';
import type { Source } from './source';

/** The part of a `Peer` its connection state is read from. */
export type ObservablePeer = Pick<Peer, 'state' | 'onStateChange'>;

/**
 * The connection state of a peer. A parent's peer for a child is the same
 * object across reloads of the child, so this is what shows
 * `'reconnecting'` and then `'connected'` again.
 */
export function peerStateSource(peer: ObservablePeer): Source<PeerStatus> {
  return {
    get: () => peer.state,
    subscribe: (onChange) => peer.onStateChange(() => onChange())
  };
}
