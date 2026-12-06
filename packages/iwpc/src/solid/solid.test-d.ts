/**
 * Type-level tests of `@silurus/iwpc/solid`, compiled by tsc and never
 * executed: contracts flow through the primitives as through the core API.
 */
import { createSignal } from 'solid-js';
import type { Accessor } from 'solid-js';
import * as v from 'valibot';

import {
  createBus,
  createBusListener,
  createParent,
  createPeerState,
  createWindowIwpc
} from '.';
import { createIwpc, defineContract, implement } from '..';
import type { Bus, Iwpc, Peer, PeerStatus } from '..';

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;
declare function assertType<T extends true>(): T;

const parentApi = defineContract({
  increment: { params: v.object({ by: v.number() }), result: v.number() },
  log: { params: v.object({ line: v.string() }) }
});
const childApi = defineContract({ read: { result: v.number() } });
const events = defineContract({
  counterChanged: { params: v.object({ value: v.number() }) }
});
declare const coreIwpc: Iwpc;

// createWindowIwpc: the options of createIwpc plus `host`; handlers are inferred.
const iwpc = createWindowIwpc({
  host: window,
  timeout: 1_000,
  serve: implement(childApi, {
    read: (params, ctx) => {
      assertType<Equal<typeof params, undefined>>();
      ctx.signal satisfies AbortSignal;
      return 1;
    }
  })
});
assertType<Equal<typeof iwpc, Accessor<Iwpc | null>>>();
// @ts-expect-error a handler must return what the contract says
createWindowIwpc({ serve: implement(childApi, { read: () => 'one' }) });

// createParent: the peer is typed by `remote`, exactly as `iwpc.parent()` is.
const parent = createParent(iwpc, { remote: parentApi, channel: 'x' });
assertType<
  Equal<typeof parent.peer, Accessor<Peer<typeof parentApi> | null>>
>();
assertType<Equal<typeof parent.state, Accessor<PeerStatus>>>();
assertType<Equal<typeof parent.error, Accessor<unknown>>>();
const corePeer = coreIwpc.parent({ remote: parentApi });
assertType<
  Equal<NonNullable<ReturnType<typeof parent.peer>>, Awaited<typeof corePeer>>
>();
async function calls(): Promise<void> {
  const peer = parent.peer();
  if (peer === null) return;
  assertType<Equal<Awaited<ReturnType<typeof peer.call.increment>>, number>>();
  await peer.call.increment({ by: 1 });
  peer.notify.log({ line: 'x' });
  // @ts-expect-error wrong params
  await peer.call.increment({ by: '1' });
  // @ts-expect-error not in the contract
  await peer.call.nope();
  // @ts-expect-error a notification is not callable
  await peer.call.log({ line: 'x' });
}
void calls;
// A plain instance is accepted too.
createParent(createIwpc(window), { remote: parentApi });
// @ts-expect-error `remote` is required
createParent(iwpc, {});

// createPeerState
const state = createPeerState(parent.peer);
assertType<Equal<typeof state, Accessor<PeerStatus | undefined>>>();
createPeerState(null);
const [held] = createSignal<Peer<typeof childApi> | null>(null);
createPeerState(held);
// @ts-expect-error not a peer
createPeerState(() => 1);

// createBus / createBusListener
const bus = createBus(iwpc, 'events', events);
assertType<Equal<typeof bus, Accessor<Bus<typeof events> | null>>>();
const coreBus = coreIwpc.bus('events', events);
assertType<Equal<NonNullable<ReturnType<typeof bus>>, typeof coreBus>>();
createBus(iwpc, () => 'events', events);
bus()?.emit.counterChanged({ value: 1 });
// @ts-expect-error wrong params
bus()?.emit.counterChanged({ value: '1' });
createBusListener(bus, 'counterChanged', (params) => {
  assertType<Equal<typeof params, { value: number }>>();
});
// @ts-expect-error not a notification of the contract
createBusListener(bus, 'nope', () => {});
// @ts-expect-error a request contract is not a bus contract
createBus(iwpc, 'events', parentApi);
