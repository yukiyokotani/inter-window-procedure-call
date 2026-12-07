/**
 * Type-level tests of `@silurus/iwpc/vue`, compiled by tsc and never
 * executed: contracts flow through the composables as through the core API.
 */
import * as v from 'valibot';
import { ref, shallowRef } from 'vue';
import type { ComputedRef, ShallowRef } from 'vue';

import { useBus, useBusListener, useIwpc, useParent, usePeerState } from '.';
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

// useIwpc: the options of createIwpc plus `host`; handlers are inferred.
const iwpc = useIwpc({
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
assertType<Equal<typeof iwpc, Readonly<ShallowRef<Iwpc | null>>>>();
// @ts-expect-error the ref is read-only
iwpc.value = null;
// @ts-expect-error a handler must return what the contract says
useIwpc({ serve: implement(childApi, { read: () => 'one' }) });

// useParent: the peer is typed by `remote`, exactly as `iwpc.parent()` is.
const parent = useParent(iwpc, { remote: parentApi, channel: 'x' });
assertType<
  Equal<typeof parent.peer, ComputedRef<Peer<typeof parentApi> | null>>
>();
assertType<Equal<typeof parent.state, ComputedRef<PeerStatus>>>();
assertType<Equal<typeof parent.error, ComputedRef<unknown>>>();
declare const coreIwpc: Iwpc;
const corePeer = coreIwpc.parent({ remote: parentApi });
assertType<
  Equal<NonNullable<typeof parent.peer.value>, Awaited<typeof corePeer>>
>();
async function calls(): Promise<void> {
  const peer = parent.peer.value;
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
// A getter and a plain instance are accepted too.
useParent(() => iwpc.value, { remote: parentApi });
useParent(createIwpc(window), { remote: parentApi });
// @ts-expect-error `remote` is required
useParent(iwpc, {});

// usePeerState
const state = usePeerState(parent.peer);
assertType<Equal<typeof state, Readonly<ShallowRef<PeerStatus | undefined>>>>();
usePeerState(null);
usePeerState(() => parent.peer.value);
// @ts-expect-error not a peer
usePeerState(ref(1));

// useBus / useBusListener
const bus = useBus(iwpc, 'events', events);
assertType<
  Equal<typeof bus, Readonly<ShallowRef<Bus<typeof events> | null>>>
>();
const coreBus = coreIwpc.bus('events', events);
assertType<Equal<NonNullable<typeof bus.value>, typeof coreBus>>();
useBus(iwpc, ref('events'), events);
useBus(iwpc, () => 'events', events);
bus.value?.emit.counterChanged({ value: 1 });
// @ts-expect-error wrong params
bus.value?.emit.counterChanged({ value: '1' });
useBusListener(bus, 'counterChanged', (params) => {
  assertType<Equal<typeof params, { value: number }>>();
});
// @ts-expect-error not a notification of the contract
useBusListener(bus, 'nope', () => {});
// @ts-expect-error a request contract is not a bus contract
useBus(iwpc, 'events', parentApi);
useBusListener(
  shallowRef<Bus<typeof events> | null>(null),
  'counterChanged',
  () => {}
);
