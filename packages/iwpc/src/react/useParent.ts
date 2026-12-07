'use client';

import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';

import { CONNECTING, constantSource, parentSource } from '../binding';
import type { ParentConnection, Source } from '../binding';
import type { ContractDefinition } from '../contract';
import type { Iwpc, ParentOptions } from '../iwpc';

export type { ParentConnection };

/** Without an `Iwpc` (and on the server). */
const IDLE: Source<ParentConnection<never>> = constantSource(CONNECTING);
const getConnecting = (): ParentConnection<never> => CONNECTING;

/**
 * Connects this window to the window that opened or embeds it
 * (`iwpc.parent()`), once `iwpc` is available. `peer` is set when the parent
 * has connected; `state` follows its connection state.
 *
 * `peer` is the same object for as long as the parent page stays. When the
 * parent page reloads or goes away, that peer closes for good and the hook
 * connects anew: `{ peer: null, state: 'connecting' }`, then a new `peer`
 * once the new page has attached this window, or `state: 'closed'` with
 * `error` if nothing answers within the handshake timeout.
 *
 * Write `options` (and an inline `defineContract(...)`) in the component
 * body without memoising: they are read when a connection is made and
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
  const latestRemote = useRef(options.remote);
  useEffect(() => {
    latestRemote.current = options.remote;
  });
  // The primitive options make a new source: once a handshake has failed,
  // `parent()` connects anew, so a corrected `channel` or timeout is tried.
  // `remote` (usually an inline object) and the `heartbeat` object are not
  // dependencies: a changed identity must not reconnect.
  const { origin, channel, timeout, handshakeTimeout } = options;
  const heartbeatInterval = options.heartbeat?.interval;
  const heartbeatTimeout = options.heartbeat?.timeout;
  const source = useMemo<Source<ParentConnection<R>>>(
    () =>
      iwpc === null
        ? IDLE
        : // The source calls this function when it connects (from an effect
          // or later), never during render.
          // oxlint-disable-next-line react/refs -- not read during render
          parentSource(iwpc, () => ({
            remote: latestRemote.current,
            origin,
            channel,
            timeout,
            handshakeTimeout,
            heartbeat:
              heartbeatInterval === undefined || heartbeatTimeout === undefined
                ? undefined
                : { interval: heartbeatInterval, timeout: heartbeatTimeout }
          })),
    [
      iwpc,
      origin,
      channel,
      timeout,
      handshakeTimeout,
      heartbeatInterval,
      heartbeatTimeout
    ]
  );
  return useSyncExternalStore(source.subscribe, source.get, getConnecting);
}
