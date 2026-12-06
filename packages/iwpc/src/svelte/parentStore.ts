import type { Readable } from 'svelte/store';

import { CONNECTING, parentSource } from '../binding';
import type { ParentConnection } from '../binding';
import type { ContractDefinition } from '../contract';
import type { Iwpc, ParentOptions } from '../iwpc';
import { sourceStore } from './source';
import type { MaybeReadable } from './source';

/**
 * A store of this window's connection to the window that opened or embeds
 * it: `{ peer, state, error }`. While it has a subscriber it holds a
 * subscription to `iwpc` (keeping that instance alive) and, once there is an
 * instance, calls `iwpc.parent(options)`.
 *
 * `peer` is set when the parent has connected; `state` is `'connecting'`
 * before there is a peer and `'closed'` (with `error`) if connecting failed.
 *
 * `peer` is the same object for as long as the parent page stays. When the
 * parent page reloads or goes away, that peer closes for good and a new
 * connection is started: `{ peer: null, state: 'connecting' }`, then a new
 * `peer` once the new page has attached this window, or `state: 'closed'`
 * with `error` if nothing answers within the handshake timeout. A first
 * subscriber that finds the last peer closed starts a new connection too.
 *
 * `options` are read when a connection is made. The
 * connection ends when the instance is disposed (when `iwpc` loses its last
 * subscriber), not when this store does.
 */
export function parentStore<R extends ContractDefinition>(
  iwpc: MaybeReadable<Iwpc | null | undefined>,
  options: ParentOptions<R>
): Readable<ParentConnection<R>> {
  return sourceStore<Iwpc, ParentConnection<R>>(
    iwpc,
    (instance) => parentSource(instance, options),
    CONNECTING
  );
}
