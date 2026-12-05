/**
 * REDTEAM runtime reproductions of type-promise breaks. `it.fails` marks a
 * runtime bug (it starts failing — i.e. passing — when fixed); plain `it`
 * documents the runtime consequence of a type hole in
 * types-contract-holes.test-d.ts.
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

describe('REDTEAM types: runtime', () => {
  // REDTEAM (high): the child's `$/connect` id is `<epoch>:<attempt>` and its
  // call ids are `<epoch>:<seq>` (seq from 0), so the 2nd call (seq 1) has the
  // id of the 1st $/connect. Its response is taken as an invalid $/connect
  // result (onProtocolError 'invalidConnectResult') and the call times out.
  // Every call from a child-role peer should resolve.
  // https://github.com/yukiyokotani/inter-window-procedure-call/issues/38
  // Fixed (#38): `$/connect` ids are `<epoch>:c<attempt>` (R16).
  it('a child-role peer can make two calls in a row', async () => {
    const c = defineContract({ a: { result: z.number() } });
    const peer = await pair(c, implement(c, { a: () => 1 }), 'child');
    await expect(peer.call.a()).resolves.toBe(1);
    await expect(peer.call.a()).resolves.toBe(1);
  });

  // REDTEAM (T6): a literal `__proto__` key vanishes from the contract.
  // https://github.com/yukiyokotani/inter-window-procedure-call/issues/45
  it.fails('a contract method written as { __proto__: … } can be called', async () => {
    const c = defineContract({ __proto__: { result: z.number() } });
    expect(Object.keys(c)).toEqual([]); // the method is gone at run time
    const peer = await pair(c, { contract: c, handlers: {} });
    await expect(peer.call.__proto__()).resolves.toBe(7); // TypeError: not a function
  });

  // REDTEAM (T6): implement(c, { __proto__: fn }) passes implement's checks
  // (typeof handlers.__proto__ === 'function') but is not an own property.
  // https://github.com/yukiyokotani/inter-window-procedure-call/issues/45
  it.fails('a handler written as { __proto__: fn } is served', async () => {
    const c = defineContract({ ['__proto__']: { result: z.number() } });
    const peer = await pair(c, implement(c, { __proto__: () => 7 }));
    await expect(peer.call.__proto__()).resolves.toBe(7); // IwpcMethodNotFoundError
  });

  // REDTEAM (T5): the call type-checks; it should not.
  // https://github.com/yukiyokotani/inter-window-procedure-call/issues/45
  it('z.any() params accept a number that the wire rejects', async () => {
    const c = defineContract({ a: { params: z.any(), result: z.number() } });
    const peer = await pair(c, implement(c, { a: () => 1 }));
    await expect(peer.call.a(5)).rejects.toThrow(
      /params must be an array or object/
    );
    await expect(peer.call.a(() => 1)).rejects.toThrow(/could not be sent/);
  });

  // REDTEAM (T7): raw contracts skip CheckDefinition.
  // https://github.com/yukiyokotani/inter-window-procedure-call/issues/45
  it('a raw contract with string params type-checks and fails on the wire', async () => {
    const c = { a: { params: v.string(), result: v.number() } };
    const peer = await pair(c, implement(c, { a: (s) => s.length }));
    await expect(peer.call.a('xx')).rejects.toThrow(
      /params must be an array or object/
    );
  });

  // REDTEAM (T4, T8): accepted by the types, rejected by implement.
  // https://github.com/yukiyokotani/inter-window-procedure-call/issues/51
  it('implement throws for type-accepted handler objects', () => {
    const numC = defineContract({ 0: { result: z.number() } });
    expect(() => implement(numC, {})).toThrow(
      "Missing handler for contract method '0'"
    );
    const A = defineContract({ add: { result: z.number() } });
    const handlers = { add: () => 1, extra: () => 2 };
    expect(() => implement(A, handlers)).toThrow(
      "Handler 'extra' is not in the contract"
    );
  });

  // REDTEAM (T9): a `then` method makes peer.call a thenable.
  // https://github.com/yukiyokotani/inter-window-procedure-call/issues/45
  it('Promise.resolve(peer.call) never settles and sends a `then` request', async () => {
    const c = defineContract({ then: { result: z.number() } });
    let served = 0;
    const peer = await pair(c, implement(c, { then: () => (served++, 1) }));
    const outcome = await Promise.race([
      Promise.resolve(peer.call).then(() => 'settled'),
      new Promise((r) => setTimeout(() => r('pending'), 100))
    ]);
    expect(outcome).toBe('pending');
    expect(served).toBe(1);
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
    await expect(peer.call.uk()).resolves.toBeUndefined();
    await expect(peer.call.constructor()).resolves.toBe(1);
    // oxlint-disable-next-line no-base-to-string -- a contract method named toString
    await expect(peer.call.toString()).resolves.toBe('s');
    await expect(peer.call.hasOwnProperty()).resolves.toBe(2);
  });
});
