/**
 * Type-level tests of `@silurus/iwpc/angular`, compiled by tsc and never
 * executed: contracts flow through the functions as through the core API.
 */
import { signal } from '@angular/core';
import type { Signal } from '@angular/core';
import * as v from 'valibot';

import {
  injectBus,
  injectBusListener,
  injectIwpc,
  injectParent,
  injectPeerState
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

// injectIwpc: the options of createIwpc plus `host`; handlers are inferred.
const iwpc = injectIwpc({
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
assertType<Equal<typeof iwpc, Signal<Iwpc | null>>>();
// @ts-expect-error the signal is read-only
iwpc.set(null);
// @ts-expect-error a handler must return what the contract says
injectIwpc({ serve: implement(childApi, { read: () => 'one' }) });

// injectParent: the peer is typed by `remote`, exactly as `iwpc.parent()` is.
const parent = injectParent(iwpc, { remote: parentApi, channel: 'x' });
assertType<Equal<typeof parent.peer, Signal<Peer<typeof parentApi> | null>>>();
assertType<Equal<typeof parent.state, Signal<PeerStatus>>>();
assertType<Equal<typeof parent.error, Signal<unknown>>>();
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
injectParent(createIwpc(window), { remote: parentApi });
// @ts-expect-error `remote` is required
injectParent(iwpc, {});

// injectPeerState
const state = injectPeerState(parent.peer);
assertType<Equal<typeof state, Signal<PeerStatus | undefined>>>();
injectPeerState(null);
injectPeerState(signal<Peer<typeof childApi> | null>(null));
// @ts-expect-error not a peer
injectPeerState(signal(1));

// injectBus / injectBusListener
const bus = injectBus(iwpc, 'events', events);
assertType<Equal<typeof bus, Signal<Bus<typeof events> | null>>>();
const coreBus = coreIwpc.bus('events', events);
assertType<Equal<NonNullable<ReturnType<typeof bus>>, typeof coreBus>>();
injectBus(iwpc, signal('events'), events);
bus()?.emit.counterChanged({ value: 1 });
// @ts-expect-error wrong params
bus()?.emit.counterChanged({ value: '1' });
injectBusListener(bus, 'counterChanged', (params) => {
  assertType<Equal<typeof params, { value: number }>>();
});
// @ts-expect-error not a notification of the contract
injectBusListener(bus, 'nope', () => {});
// @ts-expect-error a request contract is not a bus contract
injectBus(iwpc, 'events', parentApi);
