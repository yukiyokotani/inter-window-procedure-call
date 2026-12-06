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
 * The first `subscribe` calls `iwpc.parent(options)`; `options` are read
 * then, once. The connection belongs to `iwpc` and ends when that is
 * disposed: unsubscribing only stops listening. Subscribing again later
 * calls `iwpc.parent()` again, which returns the same connection while it is
 * live and connects anew once it is over. `get()` is true at any time: with
 * no subscriber it still reports the state the last peer has now.
 */
export function parentSource<R extends ContractDefinition>(
  iwpc: Pick<Iwpc, 'parent'>,
  options: ParentOptions<R>
): Source<ParentConnection<R>> {
  let current: ParentConnection<R> = CONNECTING;
  const listeners = new Set<() => void>();
  /** Stops the attempt in flight, or the subscription to its peer. */
  let stop: (() => void) | undefined;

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
    iwpc.parent(options).then(
      (peer) => {
        if (!active) return;
        // Listen first: a listener of this source may unsubscribe (and so
        // call the function returned below) while `set` announces the peer.
        offState = peer.onStateChange((state) => {
          if (active) set({ peer, state, error: null });
        });
        set({ peer, state: peer.state, error: null });
      },
      (error: unknown) => {
        if (active) set({ peer: null, state: 'closed', error });
      }
    );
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
        // one if the last is over; until it does, the snapshot is the last
        // peer with the state it has now.
        refresh();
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
