/**
 * Contracts that type-check must work at run time (#45, #51); what the
 * types now reject is rejected at run time too. The compile-time half is in
 * holes.test-d.ts.
 */
import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  createIwpc,
  defineContract,
  implement,
  type ContractDefinition,
  type Implementation
} from '../index';
import { createMemoryTransportPair } from '../testing';

/** Connects a client (role `clientRole`) to a server serving `serve`. */
async function pair<R extends ContractDefinition>(
  remote: R,
  serve: unknown,
  clientRole: 'parent' | 'child' = 'parent'
) {
  const [a, b] = createMemoryTransportPair();
  const server = createIwpc(window, {
    serve: serve as Implementation<ContractDefinition>
  });
  const client = createIwpc(window);
  const [, peer] = await Promise.all([
    server.connect(a, {
      remote: defineContract({}),
      role: clientRole === 'parent' ? 'child' : 'parent'
    }),
    client.connect(b, { remote, role: clientRole, timeout: 300 })
  ]);
  return peer;
}

describe('contracts that used to compile and fail', () => {
  // https://github.com/yukiyokotani/inter-window-procedure-call/issues/45
  // A literal `__proto__` key sets the prototype instead of defining a
  // method, so the contract is silently empty: rejected at definition time.
  it('a contract method named __proto__ is rejected', () => {
    // @ts-expect-error `__proto__` cannot be a method
    expect(() => defineContract({ __proto__: { result: z.number() } })).toThrow(
      /plain object/
    );
    expect(() =>
      // @ts-expect-error `__proto__` cannot be a method
      defineContract({ ['__proto__']: { result: z.number() } })
    ).toThrow(/'__proto__'/);
  });

  // https://github.com/yukiyokotani/inter-window-procedure-call/issues/45
  // Defense in depth: `any` / function params no longer compile, and the wire
  // still answers them with a clean error if a cast gets one through.
  it('z.any() params are rejected by the types and by the wire', async () => {
    const c = defineContract({
      // @ts-expect-error `any` is not an object or an array
      a: { params: z.any(), result: z.number() }
    });
    const peer = await pair(c, implement(c, { a: () => 1 }));
    await expect(peer.call.a(5)).rejects.toThrow(
      /params must be an array or object/
    );
    await expect(peer.call.a(() => 1)).rejects.toThrow(/could not be sent/);
  });

  // https://github.com/yukiyokotani/inter-window-procedure-call/issues/45
  // Raw (hand-written) contracts are a type error everywhere a contract is
  // accepted; `implement` also re-validates its contract at run time.
  it('a raw contract is a type error, and implement re-validates it', async () => {
    const c = { a: { params: v.string(), result: v.number() } };
    // @ts-expect-error not made by defineContract
    const impl = implement(c, { a: (s: string) => s.length });
    // string params cannot be told apart from valid ones at run time: the wire answers
    const peer = (await pair(
      c as unknown as ContractDefinition,
      impl
    )) as unknown as {
      call: { a(s: string): Promise<number> };
    };
    await expect(peer.call.a('xx')).rejects.toThrow(
      /params must be an array or object/
    );
    expect(() =>
      // @ts-expect-error not made by defineContract
      implement({ '$/cancel': { result: v.number() } }, {})
    ).toThrow(/reserved/);
    expect(() =>
      // @ts-expect-error not made by defineContract
      implement({ then: { result: v.number() } }, { then: () => 1 })
    ).toThrow(/thenable/);
    expect(() =>
      // @ts-expect-error not made by defineContract
      implement({ a: { params: 'x' } }, { a: () => {} })
    ).toThrow(/Standard Schema/);
  });

  // https://github.com/yukiyokotani/inter-window-procedure-call/issues/45
  // Numeric method names, and `then` (which would make `peer.call` thenable).
  it('numeric names and `then` are rejected; call / notify stay plain values', async () => {
    // @ts-expect-error method names must be strings
    expect(() => defineContract({ 0: { result: z.number() } })).toThrow(
      /read as numbers/
    );
    // @ts-expect-error `then` is reserved
    expect(() => defineContract({ then: { result: z.number() } })).toThrow(
      /thenable/
    );
    const c = defineContract({
      a: { result: z.number() },
      n: {},
      thenable: { result: z.number() }
    });
    const peer = await pair(
      c,
      implement(c, { a: () => 1, n: () => {}, thenable: () => 2 })
    );
    // Awaiting the API objects settles at once with the objects themselves.
    expect(await Promise.resolve(peer.call)).toBe(peer.call);
    expect(await Promise.resolve(peer.notify)).toBe(peer.notify);
    const viaAsync = async () => peer.call;
    expect(await viaAsync()).toBe(peer.call);
    await expect(peer.call.thenable()).resolves.toBe(2);
  });

  // https://github.com/yukiyokotani/inter-window-procedure-call/issues/51
  // Handlers are checked against the contract at run time too (a cast or a
  // JavaScript caller can get past the types).
  it('implement throws for missing and extra handlers', () => {
    const A = defineContract({ add: { result: z.number() } });
    const handlers = { add: () => 1, extra: () => 2 };
    // @ts-expect-error `extra` is not in the contract
    expect(() => implement(A, handlers)).toThrow(
      "Handler 'extra' is not in the contract"
    );
    // @ts-expect-error missing handler
    expect(() => implement(A, {})).toThrow(
      "Missing handler for contract method 'add'"
    );
  });

  // HELD UP: transforms (params input -> handler output; result input -> caller output),
  // void / undefined / unknown results, and Object.prototype method names.
  it('held up: transforms, void results, builtin names', async () => {
    const c = defineContract({
      t: {
        params: z.object({ n: z.string().transform(Number) }),
        result: z.number().transform(String)
      },
      vd: { result: z.void() },
      ud: { result: z.undefined() },
      uk: { result: z.unknown() },
      constructor: { result: z.number() },
      toString: { result: z.string() },
      hasOwnProperty: { result: z.number() }
    });
    const peer = await pair(
      c,
      implement(c, {
        t: ({ n }) => n * 2,
        vd: () => {},
        ud: () => undefined,
        uk: () => undefined,
        constructor: () => 1,
        toString: () => 's',
        hasOwnProperty: () => 2
      })
    );
    await expect(peer.call.t({ n: '2' })).resolves.toBe('4');
    await expect(peer.call.vd()).resolves.toBeUndefined();
    await expect(peer.call.ud()).resolves.toBeUndefined();
    // A handler that returns nothing answers `result: null` (#40). `void`
    // and `undefined` schemas refuse `null`, so those calls resolve with
    // `undefined`; `unknown` takes `null`, so the caller sees `null`.
    await expect(peer.call.uk()).resolves.toBeNull();
    await expect(peer.call.constructor()).resolves.toBe(1);
    // oxlint-disable-next-line no-base-to-string -- a contract method named toString
    await expect(peer.call.toString()).resolves.toBe('s');
    await expect(peer.call.hasOwnProperty()).resolves.toBe(2);
  });
});
