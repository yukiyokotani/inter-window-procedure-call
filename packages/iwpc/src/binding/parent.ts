import type { ContractDefinition } from '../contract';
import type { Iwpc, ParentOptions } from '../iwpc';
import type { Peer, PeerStatus } from '../peer';
import type { Source } from './source';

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

/** The connection before `iwpc.parent()` settled, and without an `Iwpc`. */
export const CONNECTING: ParentConnection<never> = Object.freeze({
  peer: null,
  state: 'connecting',
  error: null
});

/**
 * This window's connection to the window that opened or embeds it
 * (`iwpc.parent(options)`), as one value: `{ peer, state, error }`.
 *
 * The first `subscribe` calls `iwpc.parent(options)`. `options` (an object,
 * or a function that returns one) are read at every call. The connection
 * belongs to `iwpc` and ends when that is disposed: unsubscribing only
 * stops listening.
 *
 * `peer` is the same object while the page of the other window stays. When
 * the peer closes for another reason than being disposed (the parent page
 * reloaded or went away, which ends its children for good), the source
 * calls `iwpc.parent()` again: the snapshot goes back to `CONNECTING`, then
 * holds the new peer, or `state: 'closed'` with the `error` if nothing
 * answered within the handshake timeout. After a failed attempt it does not
 * try again by itself.
 *
 * Subscribing again after the last unsubscribe calls `iwpc.parent()` again
 * too: that returns the same connection while it is live, and connects anew
 * (starting from `CONNECTING`) once it is over. `get()` is true at any time:
 * with no subscriber it still reports the state the last peer has now.
 */
export function parentSource<R extends ContractDefinition>(
  iwpc: Pick<Iwpc, 'parent'>,
  options: ParentOptions<R> | (() => ParentOptions<R>)
): Source<ParentConnection<R>> {
  let current: ParentConnection<R> = CONNECTING;
  const listeners = new Set<() => void>();
  /** Stops the attempt in flight, or the subscription to its peer. */
  let stop: (() => void) | undefined;
  const readOptions =
    typeof options === 'function' ? options : (): ParentOptions<R> => options;

  const set = (next: ParentConnection<R>): void => {
    current = next;
    for (const listener of [...listeners]) listener();
  };

  /**
   * The peer's state is read from the peer, so the snapshot is true even
   * when the peer changed while nobody was subscribed (and no listener was
   * on it). The snapshot object changes only when the state did.
   */
  const refresh = (): ParentConnection<R> => {
    const { peer } = current;
    if (peer !== null && peer.state !== current.state) {
      current = { peer, state: peer.state, error: null };
    }
    return current;
  };

  const start = (): (() => void) => {
    let active = true;
    let offState: (() => void) | undefined;
    const connect = (): void => {
      iwpc.parent(readOptions()).then(
        (peer) => {
          if (!active) return;
          // Listen first: a listener of this source may unsubscribe (and so
          // call the function returned below) while `set` announces the peer.
          offState = peer.onStateChange((state, reason) => {
            if (!active) return;
            // Closed, and not by this page (`dispose()`, `peer.close()`):
            // the other page is gone. `iwpc.parent()` now starts a new
            // connection (the instance marked this one as over before this
            // listener ran).
            if (
              state === 'closed' &&
              reason !== undefined &&
              reason !== 'disposed'
            ) {
              offState?.();
              offState = undefined;
              set(CONNECTING);
              connect();
              return;
            }
            set({ peer, state, error: null });
          });
          set({ peer, state: peer.state, error: null });
        },
        (error: unknown) => {
          if (active) set({ peer: null, state: 'closed', error });
        }
      );
    };
    connect();
    return () => {
      active = false;
      offState?.();
    };
  };

  return {
    get: refresh,
    subscribe: (onChange) => {
      listeners.add(onChange);
      if (stop === undefined) {
        // `iwpc.parent()` answers with the live connection, or starts a new
        // one if the last is over (its peer closed, or it failed): then the
        // snapshot is `CONNECTING` again, not the closed peer.
        if (refresh().state === 'closed') current = CONNECTING;
        stop = start();
      }
      return () => {
        if (!listeners.delete(onChange) || listeners.size > 0) return;
        stop?.();
        stop = undefined;
      };
    }
  };
}
