import { computed } from '@angular/core';
import type { Signal } from '@angular/core';

import { CONNECTING, parentSource } from '../binding';
import type { ParentConnection } from '../binding';
import type { ContractDefinition } from '../contract';
import type { Iwpc, ParentOptions } from '../iwpc';
import type { Peer, PeerStatus } from '../peer';
import { injectSource } from './source';
import type { MaybeSignal } from './source';

export interface ParentSignals<R extends ContractDefinition> {
  /** The connection to the parent; `null` until it is connected, or if it failed. */
  readonly peer: Signal<Peer<R> | null>;
  /**
   * The peer's state; `'connecting'` while there is no peer yet and
   * `'closed'` if connecting failed.
   */
  readonly state: Signal<PeerStatus>;
  /** Why connecting failed (an `IwpcHandshakeError`, typically); `null` otherwise. */
  readonly error: Signal<unknown>;
}

/**
 * Connects this window to the window that opened or embeds it
 * (`iwpc.parent(options)`), once `iwpc` returns an instance. `peer` is set
 * when the parent has connected and stays the same object across reloads of
 * either window; `state` follows its connection state.
 *
 * `options` are read once, when the connection is made; they are not
 * reactive. The connection ends when the instance is disposed (when the
 * context that called `injectIwpc` is destroyed), not when this one is.
 */
export function injectParent<R extends ContractDefinition>(
  iwpc: MaybeSignal<Iwpc | null | undefined>,
  options: ParentOptions<R>
): ParentSignals<R> {
  const connection = injectSource<Iwpc, ParentConnection<R>>(
    iwpc,
    (instance) => parentSource(instance, options),
    CONNECTING
  );
  return {
    peer: computed(() => connection().peer),
    state: computed(() => connection().state),
    error: computed(() => connection().error)
  };
}
