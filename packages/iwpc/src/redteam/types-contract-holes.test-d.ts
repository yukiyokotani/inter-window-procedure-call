/**
 * REDTEAM type-level findings (compiled by tsc, never executed). Each block
 * documents CURRENT behaviour; a `// REDTEAM:` comment says what should
 * happen. Constructs are chosen so that fixing the bug breaks `pnpm
 * typecheck` here (an unused @ts-expect-error, or a line that stops
 * compiling), which flags the test for update.
 */
import * as v from 'valibot';
import { z } from 'zod';

import { defineContract, implement } from '../index';
import type { ContractDefinition, Implementation, Iwpc, Peer } from '../index';

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;
declare function assertType<T extends true>(): T;

const A = defineContract({
  add: { params: v.object({ a: v.number() }), result: v.number() }
});

// https://github.com/yukiyokotani/inter-window-procedure-call/issues/44
// --- T1: generic helpers over a contract lose every method -----------------
// REDTEAM: `p.call.add` should be available when C is constrained to a
// contract that has `add` (CallApi<C> over a generic C resolves to {}).
export async function callAddGeneric<C extends typeof A>(
  p: Peer<C>
): Promise<unknown> {
  // @ts-expect-error REDTEAM: should compile (Property 'add' does not exist on type 'CallApi<C, CallOptions>')
  return p.call.add({ a: 1 });
}

// https://github.com/yukiyokotani/inter-window-procedure-call/issues/44
// --- T2: Implementation<C> is not assignable to Implementation<ContractDefinition>
// REDTEAM: a concrete implementation should widen to the base type (the
// library's own integration.test.ts needs `as unknown as` for this).
const implA = implement(A, { add: ({ a }) => a });
// @ts-expect-error REDTEAM: should compile (handler params are contravariant against `undefined`)
export const widened: Implementation<ContractDefinition> = implA;

// https://github.com/yukiyokotani/inter-window-procedure-call/issues/51
// --- T3: notification handlers may not return a value -----------------------
// REDTEAM: the return value of a notification handler is ignored at run
// time, so `() => arr.push(x)` (or a reused `(p) => number` function)
// should be accepted like any `=> void` callback.
const nC = defineContract({ n: { params: v.object({ x: v.number() }) } });
const arr: number[] = [];
// @ts-expect-error REDTEAM: should compile (Type 'number' is not assignable to type 'void | Promise<void>')
implement(nC, { n: ({ x }) => arr.push(x) });

// https://github.com/yukiyokotani/inter-window-procedure-call/issues/45
// --- T4: numeric method names are accepted but unreachable ------------------
// REDTEAM: defineContract should reject numeric keys, or MethodNames should
// include them. Today: implement(numC, {}) compiles (and throws at run time:
// "Missing handler for contract method '0'"), and call[0] is not typed.
const numC = defineContract({ 0: { result: z.number() } });
export const numImpl = (): unknown => implement(numC, {}); // compiles today; REDTEAM: should be a compile error
declare const numPeer: Peer<typeof numC>;
// @ts-expect-error REDTEAM: should compile (expression of type '0' can't be used to index type 'CallApi<...>')
void numPeer.call[0]();

// https://github.com/yukiyokotani/inter-window-procedure-call/issues/45
// --- T5: params schemas whose input is `any` / a function pass CheckEntry ---
// REDTEAM: `z.any()` params (input `any`) and `z.function()` params should be
// rejected like `z.unknown()`; today call.a(5) / call.f(fn) compile and fail at
// run time (IwpcProtocolError -32600 / IwpcTransportError).
const anyC = defineContract({
  a: { params: z.any(), result: z.number() },
  f: { params: z.function(), result: z.number() }
});
declare const anyPeer: Peer<typeof anyC>;
void anyPeer.call.a(5); // compiles today; REDTEAM: should be a compile error
void anyPeer.call.f(() => 1); // compiles today; REDTEAM: should be a compile error

// https://github.com/yukiyokotani/inter-window-procedure-call/issues/45
// --- T6: `__proto__` in an object literal ----------------------------------
// REDTEAM: `{ __proto__: … }` sets the prototype at run time; the method is
// not in the contract (Object.keys(c) is []) but the type says it is.
// defineContract / implement should reject a literal `__proto__` key.
const protoC = defineContract({ __proto__: { result: z.number() } });
declare const protoPeer: Peer<typeof protoC>;
void protoPeer.call.__proto__(); // compiles today; throws "not a function" at run time
const protoC2 = defineContract({ ['__proto__']: { result: z.number() } });
implement(protoC2, { __proto__: () => 7 }); // compiles today; remote gets IwpcMethodNotFoundError

// https://github.com/yukiyokotani/inter-window-procedure-call/issues/45
// --- T7: contract checks only run in defineContract -------------------------
// REDTEAM: implement / open / attach / connect / parent / bus accept raw
// contract objects that defineContract would reject (string params, '$/'
// names), so the compile-time guarantees are opt-in.
const rawC = { a: { params: v.string(), result: v.number() } };
implement(rawC, { a: (s) => s.length }); // compiles today
declare const iw: Iwpc;
export const rawOpen = (): Promise<unknown> =>
  iw
    .open('/x', {
      remote: {
        a: { params: v.string(), result: v.number() },
        '$/cancel': { result: v.number() }
      }
    })
    .then((p) => p.call.a('x')); // compiles today; rejects with -32600 at run time
export const rawBus = (): void =>
  iw.bus('b', { a: { params: v.string() } }).emit.a('x'); // compiles today; receivers drop it

// https://github.com/yukiyokotani/inter-window-procedure-call/issues/51
// --- T8: extra handlers through a variable ---------------------------------
// REDTEAM: implement throws "Handler 'extra' is not in the contract" at run
// time; the type should reject extra keys regardless of freshness.
const handlers = { add: ({ a }: { a: number }) => a, extra: () => 1 };
export const extraImpl = (): unknown => implement(A, handlers); // compiles today

// https://github.com/yukiyokotani/inter-window-procedure-call/issues/45
// --- T9: a method named `then` makes peer.call a thenable -------------------
// REDTEAM: defineContract should reject `then` (or call/notify should not be
// thenable): Promise.resolve(peer.call) is typed Promise<never>, never
// settles at run time, and sends a `then` request.
const thenC = defineContract({ then: { result: z.number() } });
declare const thenPeer: Peer<typeof thenC>;
const resolved = Promise.resolve(thenPeer.call); // compiles today
assertType<Equal<Awaited<typeof resolved>, never>>();

// https://github.com/yukiyokotani/inter-window-procedure-call/issues/51
// --- T10: bare `Peer` exposes an any-name notify index signature -----------
// REDTEAM: `Peer` (default R) has notify: { [x: string]: () => void }, and
// Peer<A> is assignable to it, so a function taking `Peer` can "notify" any
// name. Under noUncheckedIndexedAccess `?.()` silently does nothing.
declare const peerA: Peer<typeof A>;
const bare: Peer = peerA;
bare.notify.anything?.(); // compiles today; no-op at run time
