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
 * live.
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

  const start = (): (() => void) => {
    let active = true;
    let offState: (() => void) | undefined;
    iwpc.parent(options).then(
      (peer) => {
        if (!active) return;
        set({ peer, state: peer.state, error: null });
        offState = peer.onStateChange((state) => {
          set({ peer, state, error: null });
        });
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
    get: () => current,
    subscribe: (onChange) => {
      listeners.add(onChange);
      if (stop === undefined) {
        // A peer that connected while nobody listened is picked up again by
        // `iwpc.parent()`; until it answers, the last snapshot stands.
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
