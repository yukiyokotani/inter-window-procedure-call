/**
 * Generic code over contracts: the helpers a library-style user writes must
 * type-check (#44). Compiled by tsc, never executed.
 */
import * as v from 'valibot';

import { createIwpc, defineContract, implement } from '../index';
import type {
  CallOptions,
  ContractDefinition,
  Implementation,
  Iwpc,
  IwpcOptions,
  Peer
} from '../index';
import { useParent } from '../react';
import type {
  CallArgs,
  ParamsInput,
  RequestNames,
  ResultOutput
} from './index';

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;
declare function assertType<T extends true>(): T;

const A = defineContract({
  add: { params: v.object({ a: v.number() }), result: v.number() },
  ping: { result: v.literal('pong') },
  note: { params: v.object({ text: v.string() }) },
  tick: {}
});
const B = defineContract({
  add: { params: v.object({ a: v.number() }), result: v.number() },
  other: { result: v.string() }
});

// --- A peer of a contract that is only known to include `add` --------------
export async function callAdd<C extends typeof A>(p: Peer<C>) {
  const sum = await p.call.add({ a: 1 }, { timeout: 5 });
  assertType<Equal<typeof sum, number>>();
  const pong = await p.call.ping();
  assertType<Equal<typeof pong, 'pong'>>();
  p.notify.note({ text: 'x' });
  p.notify.tick();
  // @ts-expect-error add takes `{ a: number }`
  void p.call.add({ a: 'x' });
  // @ts-expect-error a notification is not a request
  void p.call.note({ text: 'x' });
  // @ts-expect-error a request is not a notification
  p.notify.add({ a: 1 });
  return sum;
}
// ... and it accepts every peer whose contract has them.
declare const peerA: Peer<typeof A>;
declare const peerB: Peer<typeof B>;
void callAdd(peerA);
// @ts-expect-error `B` has no `ping`
void callAdd(peerB);

// --- Generic over the method: `withRetry(peer, method, params)` ------------
// `peer.call[method]` for a generic `method` cannot be resolved by the
// compiler (the contract is not known), so the helper states the one
// signature it relies on, here with a single cast.
type RequestFn<C extends ContractDefinition, M extends RequestNames<C>> = (
  ...args: CallArgs<C, M, CallOptions>
) => Promise<ResultOutput<C, M>>;

export async function withRetry<
  C extends ContractDefinition,
  M extends RequestNames<C>
>(
  peer: Peer<C>,
  method: M,
  ...args: CallArgs<C, M, CallOptions>
): Promise<ResultOutput<C, M>> {
  const fn = peer.call[method] as unknown as RequestFn<C, M>;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn(...args);
    } catch (error) {
      if (attempt >= 2) throw error;
    }
  }
}
export async function withRetryParams<
  C extends ContractDefinition,
  M extends RequestNames<C>
>(
  peer: Peer<C>,
  method: M,
  params: ParamsInput<C, M>
): Promise<ResultOutput<C, M>> {
  const fn = peer.call[method] as unknown as (
    params: ParamsInput<C, M>
  ) => Promise<ResultOutput<C, M>>;
  return fn(params);
}
export async function useWithRetry() {
  const sum = await withRetry(peerA, 'add', { a: 1 }, { timeout: 1 });
  assertType<Equal<typeof sum, number>>();
  const pong = await withRetry(peerA, 'ping');
  assertType<Equal<typeof pong, 'pong'>>();
  const text = await withRetryParams(peerB, 'other', undefined);
  assertType<Equal<typeof text, string>>();
  // @ts-expect-error wrong params
  await withRetry(peerA, 'add', { a: 'x' });
  // @ts-expect-error a notification is not a request
  await withRetry(peerA, 'note', { text: 'x' });
  // @ts-expect-error not in the contract
  await withRetry(peerA, 'other');
}

// --- Any implementation, any contract --------------------------------------
const implA = implement(A, {
  add: ({ a }) => a,
  ping: () => 'pong',
  note: () => {},
  tick: () => {}
});
const implB = implement(B, { add: ({ a }) => a, other: () => 'x' });

export function register(impl: Implementation<ContractDefinition>): number {
  return Object.keys(impl.handlers).length;
}
register(implA);
register(implB);

export function registerGeneric<C extends ContractDefinition>(
  impl: Implementation<C>
): C {
  return impl.contract;
}
assertType<Equal<ReturnType<typeof registerGeneric<typeof A>>, typeof A>>();
registerGeneric(implA);

// A wrapper that forwards the options of `createIwpc`.
export const createWrapped = (...args: Parameters<typeof createIwpc>): Iwpc =>
  createIwpc(...args);
createWrapped(window, { serve: implA });
export function withDefaults(options: IwpcOptions): Iwpc {
  return createIwpc(window, { timeout: 5_000, ...options });
}
withDefaults({ serve: implA });

// --- A wrapper (hook / component) generic over a contract -------------------
export function useRemote<C extends typeof A>(iwpc: Iwpc | null, remote: C) {
  const { peer, state } = useParent(iwpc, { remote });
  assertType<Equal<typeof peer, Peer<C> | null>>();
  return { sum: () => peer?.call.add({ a: 1 }), state };
}
