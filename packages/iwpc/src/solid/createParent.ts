import { createMemo } from 'solid-js';
import type { Accessor } from 'solid-js';

import { CONNECTING, parentSource } from '../binding';
import type { ParentConnection } from '../binding';
import type { ContractDefinition } from '../contract';
import type { Iwpc, ParentOptions } from '../iwpc';
import type { Peer, PeerStatus } from '../peer';
import { fromSource } from './source';
import type { MaybeAccessor } from './source';

export interface ParentAccessors<R extends ContractDefinition> {
  /** The connection to the parent; `null` until it is connected, or if it failed. */
  readonly peer: Accessor<Peer<R> | null>;
  /**
   * The peer's state; `'connecting'` while there is no peer yet and
   * `'closed'` if connecting failed.
   */
  readonly state: Accessor<PeerStatus>;
  /** Why connecting failed (an `IwpcHandshakeError`, typically); `null` otherwise. */
  readonly error: Accessor<unknown>;
}

/**
 * Connects this window to the window that opened or embeds it
 * (`iwpc.parent(options)`), once `iwpc` returns an instance. `peer` is set
 * when the parent has connected and stays the same object across reloads of
 * either window; `state` follows its connection state.
 *
 * `options` are read once, when the connection is made; they are not
 * reactive. The connection ends when the instance is disposed (when the
 * owner that called `createWindowIwpc` is), not when this owner is.
 */
export function createParent<R extends ContractDefinition>(
  iwpc: MaybeAccessor<Iwpc | null | undefined>,
  options: ParentOptions<R>
): ParentAccessors<R> {
  const connection = fromSource<Iwpc, ParentConnection<R>>(
    iwpc,
    (instance) => parentSource(instance, options),
    CONNECTING
  );
  return {
    peer: createMemo(() => connection().peer),
    state: createMemo(() => connection().state),
    error: createMemo(() => connection().error)
  };
}
