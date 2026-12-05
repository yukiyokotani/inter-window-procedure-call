'use client';

import { useEffect, useMemo, useRef, useState } from 'react';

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
 * Write `options` (and an inline `defineContract(...)`) in the component
 * body without memoising: `remote` is read when the connection is made and
 * object identities never reconnect. `iwpc.parent()` is memoized per `iwpc`
 * while it is connecting or connected, so changing options then has no
 * effect; after a failed handshake a change of `origin`, `channel`, `timeout`,
 * `handshakeTimeout` or the heartbeat numbers tries again. Safe under
 * StrictMode.
 *
 * The connection ends when `iwpc` is disposed (when the component that
 * called `useIwpc` unmounts), not when this component does.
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
  const latestOptions = useRef(options);
  useEffect(() => {
    latestOptions.current = options;
  });
  // The primitive options re-run the effect: once a handshake has failed,
  // `parent()` connects anew, so a corrected `channel` or timeout is tried.
  // `remote` (usually an inline object) and the `heartbeat` object are not
  // dependencies: a changed identity must not reconnect.
  const { origin, channel, timeout, handshakeTimeout } = options;
  const heartbeatInterval = options.heartbeat?.interval;
  const heartbeatTimeout = options.heartbeat?.timeout;

  useEffect(() => {
    if (iwpc === null) return;
    let active = true;
    const { remote, origin, channel, timeout, handshakeTimeout, heartbeat } =
      latestOptions.current;
    iwpc
      .parent({
        remote,
        origin,
        channel,
        timeout,
        handshakeTimeout,
        heartbeat:
          heartbeat === undefined
            ? undefined
            : { interval: heartbeat.interval, timeout: heartbeat.timeout }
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
  const status = state ?? (error === null ? 'connecting' : 'closed');
  return useMemo(() => ({ peer, state: status, error }), [peer, status, error]);
}
