'use client';

import { useMemo, useSyncExternalStore } from 'react';

import type { Peer, PeerStatus } from '../peer';

const noopSubscribe = (): (() => void) => () => {};

/**
 * The connection state of a peer: `'connecting' | 'connected' |
 * 'reconnecting' | 'closed'`, or `undefined` while there is no peer yet.
 * Re-renders on every change, and on the server renders `undefined`.
 *
 * Subscribes once per peer object (not once per render), however often the
 * component re-renders.
 *
 * The peer object is stable across reloads of the other window, so this is
 * how a component shows "the child reloaded and is back".
 */
export function usePeerState(
  peer: Pick<Peer, 'state' | 'onStateChange'> | null | undefined
): PeerStatus | undefined {
  const subscribe = useMemo(
    () =>
      peer === null || peer === undefined
        ? noopSubscribe
        : (listener: () => void) => peer.onStateChange(listener),
    [peer]
  );
  return useSyncExternalStore(
    subscribe,
    () => peer?.state,
    () => undefined
  );
}
