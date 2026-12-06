/**
 * Type-level tests of the v1 public surface (`src/index.ts`), compiled by tsc
 * and never executed. Positive checks use `satisfies` / `assertType`;
 * negative ones use `@ts-expect-error`.
 */
import * as v from 'valibot';

import {
  createIwpc,
  defineContract,
  implement,
  type Bus,
  type CloseReason,
  type HandlerContext,
  type Iwpc,
  type Peer,
  type PeerStatus
} from './index';
import { createMemoryTransportPair } from './testing';

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;
declare function assertType<T extends true>(): T;

const parentApi = defineContract({
  increment: { params: v.object({ by: v.number() }), result: v.number() },
  log: { params: v.object({ line: v.string() }) }
});
const childApi = defineContract({
  read: { result: v.number() },
  reset: {}
});
const events = defineContract({
  counterChanged: { params: v.object({ value: v.number() }) }
});

// The parent page.
const iwpc = createIwpc(window, {
  serve: implement(parentApi, {
    increment: ({ by }, ctx) => {
      assertType<Equal<typeof by, number>>();
      assertType<Equal<typeof ctx, HandlerContext>>();
      ctx.signal satisfies AbortSignal;
      ctx.peer.state satisfies PeerStatus;
      return by;
    },
    log: ({ line }) => void line
  }),
  timeout: 5_000,
  onProtocolError: (error) => void error.reason
});
iwpc satisfies Iwpc;

async function parentPage(): Promise<void> {
  const child = await iwpc.open('/child/', {
    remote: childApi,
    width: 400,
    height: 300
  });
  assertType<Equal<typeof child, Peer<typeof childApi>>>();
  const n = await child.call.read();
  assertType<Equal<typeof n, number>>();
  await child.call.read({
    timeout: 1_000,
    signal: new AbortController().signal
  });
  child.notify.reset();
  // @ts-expect-error notifications are not calls
  void child.call.reset();
  // @ts-expect-error requests are not notifications
  void child.notify.read();
  // @ts-expect-error not in the contract
  void child.call.missing;
  // @ts-expect-error read takes no params
  void child.call.read({ by: 1 });
  child.state satisfies PeerStatus;
  const off = child.onStateChange((state, reason) => {
    state satisfies PeerStatus;
    reason satisfies CloseReason | undefined;
  });
  off satisfies () => void;
  child.close();

  // The identity a handler sees is the peer it was given.
  const same: boolean = child === (null as unknown as HandlerContext['peer']);
  void same;

  await iwpc.open('/child/', {
    remote: childApi,
    noopener: true,
    channel: 'app'
  });
  const frame = await iwpc.attach(window, {
    remote: childApi,
    origin: 'https://embed.example'
  });
  frame satisfies Peer<typeof childApi>;
  const [port] = createMemoryTransportPair();
  const custom = await iwpc.connect(port, { remote: childApi, role: 'parent' });
  custom satisfies Peer<typeof childApi>;
  // @ts-expect-error connect needs a role
  void iwpc.connect(port, { remote: childApi });
  // @ts-expect-error open needs the remote contract
  void iwpc.open('/child/', {});
}

// The child page.
async function childPage(): Promise<void> {
  const own = createIwpc(window, {
    serve: implement(childApi, { read: () => 1, reset: () => {} })
  });
  const parent = await own.parent({ remote: parentApi });
  const value = await parent.call.increment({ by: 1 });
  assertType<Equal<typeof value, number>>();
  // @ts-expect-error wrong params
  void parent.call.increment({ by: '1' });
  parent.notify.log({ line: 'hi' });

  // A bus carries notifications only.
  const bus = own.bus('app-events', events);
  bus satisfies Bus<typeof events>;
  bus.emit.counterChanged({ value: 3 });
  const off = bus.on.counterChanged(({ value: v2 }) => {
    assertType<Equal<typeof v2, number>>();
  });
  off();
  // @ts-expect-error a bus contract cannot have requests
  own.bus('x', childApi);
}

void parentPage;
void childPage;

// A serve implementation must match its contract.
createIwpc(window, {
  serve: implement(childApi, {
    // @ts-expect-error read must return a number
    read: () => 'x',
    reset: () => {}
  })
});

// `CallerPeer` (declared in `contract`) states the peer's states itself.
assertType<Equal<HandlerContext['peer']['state'], PeerStatus>>();
