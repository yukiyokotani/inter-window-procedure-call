import { computed } from 'vue';
import type { ComputedRef, MaybeRefOrGetter } from 'vue';

import { CONNECTING, parentSource } from '../binding';
import type { ParentConnection } from '../binding';
import type { ContractDefinition } from '../contract';
import type { Iwpc, ParentOptions } from '../iwpc';
import type { Peer, PeerStatus } from '../peer';
import { useSource } from './source';

export interface UseParentReturn<R extends ContractDefinition> {
  /** The connection to the parent; `null` until it is connected, or if it failed. */
  readonly peer: ComputedRef<Peer<R> | null>;
  /**
   * The peer's state; `'connecting'` while there is no peer yet and
   * `'closed'` if connecting failed.
   */
  readonly state: ComputedRef<PeerStatus>;
  /** Why connecting failed (an `IwpcHandshakeError`, typically); `null` otherwise. */
  readonly error: ComputedRef<unknown>;
}

/**
 * Connects this window to the window that opened or embeds it
 * (`iwpc.parent(options)`), once `iwpc` holds an instance. `peer` is set
 * when the parent has connected; `state` follows its connection state.
 *
 * `peer` is the same object for as long as the parent page stays. When the
 * parent page reloads or goes away, that peer closes for good and a new
 * connection is started: `peer` is `null` and `state` is `'connecting'`,
 * then there is a new `peer` once the new page has attached this window, or
 * `state` is `'closed'` with `error` if nothing answers within the
 * handshake timeout.
 *
 * `options` are read when a connection is made; they are not reactive. The connection ends when the instance is disposed (when the
 * scope that called `useIwpc` ends), not when this scope does.
 */
export function useParent<R extends ContractDefinition>(
  iwpc: MaybeRefOrGetter<Iwpc | null | undefined>,
  options: ParentOptions<R>
): UseParentReturn<R> {
  const connection = useSource<Iwpc, ParentConnection<R>>(
    iwpc,
    (instance) => parentSource(instance, options),
    CONNECTING
  );
  return {
    peer: computed(() => connection.value.peer),
    state: computed(() => connection.value.state),
    error: computed(() => connection.value.error)
  };
}
