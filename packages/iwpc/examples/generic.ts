import { createIwpc, defineContract, implement } from '@silurus/iwpc';
import type {
  CallArgs,
  CallOptions,
  ContractDefinition,
  Implementation,
  IwpcOptions,
  Peer,
  RequestNames,
  ResultOutput
} from '@silurus/iwpc';
import * as v from 'valibot';

const api = defineContract({
  add: {
    params: v.object({ a: v.number(), b: v.number() }),
    result: v.number()
  },
  log: { params: v.object({ line: v.string() }) }
});

// A peer of any contract that has `add`: members resolve on the constraint.
export async function sum<C extends typeof api>(peer: Peer<C>) {
  peer.notify.log({ line: 'adding' });
  return peer.call.add({ a: 1, b: 2 }, { timeout: 1_000 });
}

// Generic over the method. The compiler cannot look up `peer.call[method]`
// for an unknown contract, so the helper states the signature it relies on.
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
  const request = peer.call[method] as unknown as RequestFn<C, M>;
  for (let attempt = 1; ; attempt++) {
    try {
      return await request(...args);
    } catch (error) {
      if (attempt === 3) throw error;
    }
  }
}

// `Implementation<C>` widens to `Implementation<ContractDefinition>`, so
// helpers and wrappers can take any implementation.
export function serveWithDefaults(
  host: Window,
  serve: Implementation<ContractDefinition>,
  options: IwpcOptions = {}
) {
  return createIwpc(host, { timeout: 5_000, ...options, serve });
}

export const iwpc = serveWithDefaults(
  window,
  implement(api, { add: ({ a, b }) => a + b, log: () => {} })
);
