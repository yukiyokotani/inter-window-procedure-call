/**
 * Contracts that compile must work at run time (#45, #51): each case here
 * used to type-check and fail on the wire (or never be reachable). Compiled
 * by tsc, never executed.
 */
import * as v from 'valibot';
import { z } from 'zod';

import { defineContract, implement } from '../index';
import type { ContractDefinition, Implementation, Iwpc, Peer } from '../index';

declare function assertType<T extends true>(): T;
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;

const A = defineContract({
  add: { params: v.object({ a: v.number() }), result: v.number() }
});
declare const iw: Iwpc;
declare const peerA: Peer<typeof A>;

// --- #45 numeric method names ----------------------------------------------
defineContract({
  // @ts-expect-error method names must be strings
  0: { result: z.number() }
});
defineContract({
  // @ts-expect-error names that read as numbers are rejected
  '12': { result: z.number() }
});

// --- #45 params whose input is `any` or a function --------------------------
defineContract({
  // @ts-expect-error `any` is not an object or an array
  a: { params: z.any(), result: z.number() }
});
defineContract({
  // @ts-expect-error a function is not JSON
  f: { params: z.function(), result: z.number() }
});
defineContract({
  // @ts-expect-error still rejected: unknown
  u: { params: z.unknown() }
});
defineContract({
  ok: { params: z.object({ a: z.number() }) },
  tuple: { params: z.tuple([z.string()]) },
  record: { params: z.record(z.string(), z.number()) }
});

// --- #45 `__proto__` ------------------------------------------------------
defineContract({
  // @ts-expect-error `__proto__` cannot be a method
  __proto__: { result: z.number() }
});
defineContract({
  // @ts-expect-error `__proto__` cannot be a method
  ['__proto__']: { result: z.number() }
});

// --- #82 finding 25: names the language calls without being asked ---------
defineContract({
  // @ts-expect-error `String()` and templates call `toString`
  toString: { result: z.string() }
});
defineContract({
  // @ts-expect-error `+x` and comparisons call `valueOf`
  valueOf: { result: z.number() }
});
defineContract({
  // @ts-expect-error `JSON.stringify` calls `toJSON`
  toJSON: { result: z.unknown() }
});
// `constructor` is read, never called, by plain-object checks: allowed.
defineContract({ constructor: { result: z.number() } });

// --- #45 `then`: peer.call / peer.notify / bus.emit must not be thenable ----
defineContract({
  // @ts-expect-error `then` would make `peer.call` thenable
  then: { result: z.number() }
});
async function awaitingTheCallApiIsAnOrdinaryValue() {
  const call = await Promise.resolve(peerA.call);
  assertType<Equal<typeof call, typeof peerA.call>>();
  const notify = await Promise.resolve(peerA.notify);
  assertType<Equal<typeof notify, typeof peerA.notify>>();
}
void awaitingTheCallApiIsAnOrdinaryValue;
// A name that merely contains `then` is fine.
defineContract({ thenable: { result: z.number() }, Then: {} });

// --- #45 raw (hand-written) contracts are not contracts ----------------------
const raw = { a: { params: v.string(), result: v.number() } };
// @ts-expect-error not made by defineContract
implement(raw, { a: (s: string) => s.length });
void iw.open('/x', {
  // @ts-expect-error not made by defineContract
  remote: raw
});
void iw.open('/x', {
  remote: {
    // @ts-expect-error not made by defineContract
    '$/cancel': { result: v.number() }
  }
});
// @ts-expect-error not made by defineContract
void iw.bus('b', { a: { params: v.string() } });
// An empty contract has nothing to get wrong.
void iw.open('/x', { remote: {} });

// A procedure taken from another contract is fine.
const reused = defineContract({ add: A.add, extra: { result: z.string() } });
void reused;

// --- #51 notification handlers may return a value ---------------------------
const notifications = defineContract({
  n: { params: v.object({ x: v.number() }) }
});
const seen: number[] = [];
implement(notifications, { n: ({ x }) => seen.push(x) });
implement(notifications, { n: async ({ x }) => seen.push(x) });
// ... requests still check their return type
const requests = defineContract({ r: { result: v.number() } });
// @ts-expect-error a request must return its result
implement(requests, { r: () => 'x' });

// --- #51 extra handlers are rejected even when not fresh ----------------------
const handlers = { add: ({ a }: { a: number }) => a, extra: () => 1 };
// @ts-expect-error `extra` is not in the contract
implement(A, handlers);
const exact = { add: ({ a }: { a: number }) => a };
implement(A, exact);
// @ts-expect-error missing handler
implement(A, {});

// --- #51 the bare Peer type has no members of its own ---------------------------
const bare: Peer = peerA;
// @ts-expect-error nothing is known about the remote contract
bare.notify.anything();
// @ts-expect-error nothing is known about the remote contract
void bare.call.anything();
assertType<Equal<keyof Peer['call'], string>>();
bare.close();
void bare.state;

// An implementation widens to the base type.
export const widened: Implementation<ContractDefinition> = implement(A, {
  add: ({ a }) => a
});
