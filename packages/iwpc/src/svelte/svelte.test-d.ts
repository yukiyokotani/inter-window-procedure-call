/**
 * Type-level tests of `@silurus/iwpc/svelte`, compiled by tsc and never
 * executed: contracts flow through the stores as through the core API.
 */
import { writable } from 'svelte/store';
import type { Readable } from 'svelte/store';
import * as v from 'valibot';

import { busStore, iwpcStore, onBus, parentStore, peerStateStore } from '.';
import type { ParentConnection } from '.';
import { createIwpc, defineContract, implement } from '..';
import type { Bus, Iwpc, Peer, PeerStatus } from '..';

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;
declare function assertType<T extends true>(): T;
type Value<S> = S extends Readable<infer T> ? T : never;

const parentApi = defineContract({
  increment: { params: v.object({ by: v.number() }), result: v.number() },
  log: { params: v.object({ line: v.string() }) }
});
const childApi = defineContract({ read: { result: v.number() } });
const events = defineContract({
  counterChanged: { params: v.object({ value: v.number() }) }
});
declare const coreIwpc: Iwpc;

// iwpcStore: the options of createIwpc plus `host`; handlers are inferred.
const iwpc = iwpcStore({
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
assertType<Equal<typeof iwpc, Readable<Iwpc | null>>>();
// @ts-expect-error a handler must return what the contract says
iwpcStore({ serve: implement(childApi, { read: () => 'one' }) });
// @ts-expect-error the store is read-only
iwpc.set(null);

// parentStore: the peer is typed by `remote`, exactly as `iwpc.parent()` is.
const parent = parentStore(iwpc, { remote: parentApi, channel: 'x' });
assertType<
  Equal<typeof parent, Readable<ParentConnection<typeof parentApi>>>
>();
type Connection = Value<typeof parent>;
assertType<Equal<Connection['peer'], Peer<typeof parentApi> | null>>();
assertType<Equal<Connection['state'], PeerStatus>>();
assertType<Equal<Connection['error'], unknown>>();
const corePeer = coreIwpc.parent({ remote: parentApi });
assertType<Equal<NonNullable<Connection['peer']>, Awaited<typeof corePeer>>>();
parent.subscribe(({ peer }) => {
  if (peer === null) return;
  assertType<Equal<Awaited<ReturnType<typeof peer.call.increment>>, number>>();
  void peer.call.increment({ by: 1 });
  peer.notify.log({ line: 'x' });
  // @ts-expect-error wrong params
  void peer.call.increment({ by: '1' });
  // @ts-expect-error not in the contract
  void peer.call.nope();
  // @ts-expect-error a notification is not callable
  void peer.call.log({ line: 'x' });
});
// A plain instance is accepted too.
parentStore(createIwpc(window), { remote: parentApi });
// @ts-expect-error `remote` is required
parentStore(iwpc, {});

// peerStateStore
const held = writable<Peer<typeof childApi> | null>(null);
const state = peerStateStore(held);
assertType<Equal<typeof state, Readable<PeerStatus | undefined>>>();
peerStateStore(null);
declare const somePeer: Peer<typeof childApi>;
peerStateStore(somePeer);
// @ts-expect-error not a peer
peerStateStore(writable(1));

// busStore / onBus
const bus = busStore(iwpc, 'events', events);
assertType<Equal<typeof bus, Readable<Bus<typeof events> | null>>>();
const coreBus = coreIwpc.bus('events', events);
assertType<Equal<NonNullable<Value<typeof bus>>, typeof coreBus>>();
busStore(iwpc, writable('events'), events);
bus.subscribe((current) => {
  current?.emit.counterChanged({ value: 1 });
  // @ts-expect-error wrong params
  current?.emit.counterChanged({ value: '1' });
});
const off = onBus(bus, 'counterChanged', (params) => {
  assertType<Equal<typeof params, { value: number }>>();
});
off satisfies () => void;
// @ts-expect-error not a notification of the contract
onBus(bus, 'nope', () => {});
// @ts-expect-error a request contract is not a bus contract
busStore(iwpc, 'events', parentApi);
