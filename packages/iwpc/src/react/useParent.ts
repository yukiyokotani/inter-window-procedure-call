'use client';

import { useEffect, useState } from 'react';

import type { ContractDefinition } from '../contract';
import type { Iwpc, ParentOptions } from '../iwpc';
import type { Peer, PeerStatus } from '../peer';
import { usePeerState } from './usePeerState';

export interface ParentConnection<R extends ContractDefinition> {
  /** The connection to the parent; `null` until it is connected, or if it failed. */
  readonly peer: Peer<R> | null;
  /**
   * The peer's state; `'connecting'` while there is no peer yet and
   * `'closed'` if connecting failed.
   */
  readonly state: PeerStatus;
  /** Why connecting failed (an `IwpcHandshakeError`, typically); `null` otherwise. */
  readonly error: unknown;
}

/**
 * Connects this window to the window that opened or embeds it
 * (`iwpc.parent()`), once `iwpc` is available. `peer` is set when the parent
 * has connected and stays the same object across reloads of either window;
 * `state` follows its connection state.
 *
 * `iwpc.parent()` is memoized, so this is safe under StrictMode and
 * re-renders. The connection ends when `iwpc` is disposed (when the
 * component that called `useIwpc` unmounts), not when this component does.
 * Only the first set of options takes effect for a given `iwpc`.
 */
export function useParent<R extends ContractDefinition>(
  iwpc: Iwpc | null,
  options: ParentOptions<R>
): ParentConnection<R> {
  const [result, setResult] = useState<{
    readonly iwpc: Iwpc;
    readonly peer: Peer<R> | null;
    readonly error: unknown;
  } | null>(null);
  const { remote, origin, channel, timeout, handshakeTimeout, heartbeat } =
    options;
  const heartbeatInterval = heartbeat?.interval;
  const heartbeatTimeout = heartbeat?.timeout;

  useEffect(() => {
    if (iwpc === null) return;
    let active = true;
    iwpc
      .parent({
        remote,
        origin,
        channel,
        timeout,
        handshakeTimeout,
        heartbeat:
          heartbeatInterval === undefined || heartbeatTimeout === undefined
            ? undefined
            : { interval: heartbeatInterval, timeout: heartbeatTimeout }
      })
      .then(
        (peer) => {
          if (active) setResult({ iwpc, peer, error: null });
        },
        (error: unknown) => {
          if (active) setResult({ iwpc, peer: null, error });
        }
      );
    return () => {
      active = false;
    };
  }, [
    iwpc,
    remote,
    origin,
    channel,
    timeout,
    handshakeTimeout,
    heartbeatInterval,
    heartbeatTimeout
  ]);

  // A result belongs to the `iwpc` that produced it.
  const current = result !== null && result.iwpc === iwpc ? result : null;
  const peer = current?.peer ?? null;
  const error = current?.error ?? null;
  const state = usePeerState(peer);
  return {
    peer,
    state: state ?? (error === null ? 'connecting' : 'closed'),
    error
  };
}
