'use client';

import { useSyncExternalStore } from 'react';

import type { Peer, PeerStatus } from '../peer';

const noopSubscribe = (): (() => void) => () => {};

/**
 * The connection state of a peer: `'connecting' | 'connected' |
 * 'reconnecting' | 'closed'`, or `undefined` while there is no peer yet.
 * Re-renders on every change, and on the server renders `undefined`.
 *
 * The peer object is stable across reloads of the other window, so this is
 * how a component shows "the child reloaded and is back".
 */
export function usePeerState(
  peer: Pick<Peer, 'state' | 'onStateChange'> | null | undefined
): PeerStatus | undefined {
  return useSyncExternalStore(
    peer === null || peer === undefined
      ? noopSubscribe
      : (listener) => peer.onStateChange(listener),
    () => peer?.state,
    () => undefined
  );
}
