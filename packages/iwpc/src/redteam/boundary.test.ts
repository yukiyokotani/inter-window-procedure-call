import * as v from 'valibot';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createIwpc, defineContract, implement } from '..';
import type {
  ContractDefinition,
  Handlers,
  Iwpc,
  IwpcOptions,
  StandardSchemaV1,
  Transport
} from '..';
import { createMemoryTransportPair } from '../testing';

/**
 * Red-team reproductions (#32) at the validation boundary: a hostile peer
 * speaking raw JSON-RPC to a real iwpc over an in-memory transport, and
 * custom transports. `it.fails` = an open issue (linked); plain `it` = an
 * attack that held up.
 */

const instances: Iwpc[] = [];
afterEach(() => {
  for (const i of instances.splice(0)) i.dispose();
});
// Generic on purpose: `Parameters<typeof createIwpc>` would widen `serve`
// to `Implementation<ContractDefinition>`, which a concrete implementation
// is not assignable to (see the types findings).
const make = <S extends ContractDefinition>(
  host: Window,
  options?: IwpcOptions<S>
): Iwpc => {
  const i = createIwpc(host, options);
  instances.push(i);
  return i;
};

const api = defineContract({
  add: {
    params: v.object({ a: v.number(), b: v.number() }),
    result: v.number()
  },
  fail: { result: v.number() },
  ping: { params: v.object({ n: v.number() }) }
});
const noApi = defineContract({});

/**
 * A real iwpc parent serving `api` on one end; the other end is driven by
 * the test as a hostile child that sends whatever it likes.
 */
async function hostileChild(handlers: Partial<Handlers<typeof api>> = {}) {
  const [parentEnd, raw] = createMemoryTransportPair();
  const seen: { method: string; params: unknown }[] = [];
  const protocolErrors: string[] = [];
  const server = make(window, {
    serve: implement(api, {
      add: (p) => {
        seen.push({ method: 'add', params: p });
        return p.a + p.b;
      },
      fail: () => {
        throw new Error('secret: db password is hunter2');
      },
      ping: (p) => {
        seen.push({ method: 'ping', params: p });
      },
      ...handlers
    }),
    onProtocolError: (e) => protocolErrors.push(e.reason)
  });
  const inbox: Record<string, unknown>[] = [];
  raw.onMessage((d) => inbox.push(d as Record<string, unknown>));
  const peer = server.connect(parentEnd, { remote: noApi, role: 'parent' });
  raw.send({
    jsonrpc: '2.0',
    id: 'c1',
    method: '$/connect',
    params: { protocol: 1, epoch: 'evil' }
  });
  raw.send({ jsonrpc: '2.0', method: '$/ready' });
  await peer;
  inbox.length = 0;
  const response = async (id: string) => {
    for (let i = 0; i < 50; i++) {
      const found = inbox.find((m) => m['id'] === id);
      if (found !== undefined) return found;
      await new Promise((r) => setTimeout(r, 1));
    }
    return undefined;
  };
  return { raw, seen, inbox, protocolErrors, response };
}

describe('hostile peer: method names and lookup', () => {
  for (const method of [
    '__proto__',
    'constructor',
    'toString',
    'hasOwnProperty',
    'valueOf',
    '__defineGetter__',
    '$/x',
    ''
  ]) {
    it(`a request for '${method}' is refused without running anything`, async () => {
      const h = await hostileChild();
      h.raw.send({ jsonrpc: '2.0', id: 'r', method, params: { a: 1, b: 2 } });
      const res = await h.response('r');
      expect(res).toMatchObject({ error: { code: expect.any(Number) } });
      expect((res?.['error'] as { code: number } | undefined)?.code).not.toBe(
        -32000
      );
      expect(h.seen).toEqual([]);
    });
  }

  it('invalid params never reach the handler; extra keys are stripped by the schema', async () => {
    const h = await hostileChild();
    h.raw.send({
      jsonrpc: '2.0',
      id: 'p1',
      method: 'add',
      params: { a: 1, b: '2' }
    });
    h.raw.send({ jsonrpc: '2.0', id: 'p2', method: 'add', params: [1, 2] });
    h.raw.send({
      jsonrpc: '2.0',
      id: 'p3',
      method: 'add',
      params: { a: 1, b: 2, ['__proto__']: { polluted: true }, extra: 1 }
    });
    expect((await h.response('p1'))?.['error']).toMatchObject({
      code: -32602
    });
    expect((await h.response('p2'))?.['error']).toMatchObject({
      code: -32602
    });
    expect((await h.response('p3'))?.['result']).toBe(3);
    expect(h.seen).toEqual([{ method: 'add', params: { a: 1, b: 2 } }]);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it('a notification sent as a request, and a request sent as a notification, run nothing', async () => {
    const h = await hostileChild();
    h.raw.send({ jsonrpc: '2.0', id: 'n1', method: 'ping', params: { n: 1 } });
    h.raw.send({ jsonrpc: '2.0', method: 'add', params: { a: 1, b: 2 } });
    expect((await h.response('n1'))?.['error']).toMatchObject({
      code: -32601
    });
    await new Promise((r) => setTimeout(r, 5));
    expect(h.seen).toEqual([]);
    expect(h.protocolErrors).toContain('unknownNotification');
  });

  it('a thrown error crosses as name and message only: no stack, no cause, no own properties', async () => {
    const h = await hostileChild({
      fail: () => {
        const e = new Error('boom', { cause: { token: 'abc' } });
        (e as Error & { extra: string }).extra = 'internal';
        throw e;
      }
    });
    h.raw.send({ jsonrpc: '2.0', id: 'f', method: 'fail' });
    const res = await h.response('f');
    const text = JSON.stringify(res);
    expect(text).not.toMatch(/stack|at |token|internal/);
    expect(res?.['error']).toEqual({
      code: -32000,
      message: 'boom',
      data: { name: 'Error' }
    });
  });
});

describe('hostile peer: forged responses and ids', () => {
  it('a response to an id that was never asked, or a duplicated response, settles nothing twice', async () => {
    const [a, b] = createMemoryTransportPair();
    const callee = make(window, {
      serve: implement(api, {
        add: ({ a: x, b: y }) => x + y,
        fail: () => 1,
        ping: () => {}
      })
    });
    const caller = make(window);
    const [peer] = await Promise.all([
      caller.connect(a, { remote: api, role: 'parent' }),
      callee.connect(b, { remote: noApi, role: 'child' })
    ]);
    // Inject forged responses directly into the caller's end as if the callee sent them.
    const forged = [
      { jsonrpc: '2.0', id: 'nope', result: 99 },
      { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'x' } }
    ];
    for (const message of forged) {
      (b as Transport).send(message);
    }
    await expect(peer.call.add({ a: 2, b: 2 })).resolves.toBe(4);
  });

  it('a result that fails the caller’s schema rejects with IwpcInvalidResultError, not the raw value', async () => {
    const [a, b] = createMemoryTransportPair();
    // The callee lies: its contract says string, the caller's says number.
    const liar = defineContract({ add: { result: v.string() } });
    const honest = defineContract({ add: { result: v.number() } });
    const callee = make(window, {
      serve: implement(liar, { add: () => 'not a number' })
    });
    const caller = make(window);
    const [peer] = await Promise.all([
      caller.connect(a, { remote: honest, role: 'parent' }),
      callee.connect(b, { remote: noApi, role: 'child' })
    ]);
    await expect(peer.call.add()).rejects.toMatchObject({
      name: 'IwpcInvalidResultError'
    });
  });

  it('schemas that throw, or validate asynchronously and reject, fail validation instead of crashing', async () => {
    const throwing = {
      '~standard': {
        version: 1 as const,
        vendor: 'evil',
        validate: () => {
          throw new Error('schema exploded');
        }
      }
    } as unknown as StandardSchemaV1<object, object>;
    const rejecting = {
      '~standard': {
        version: 1 as const,
        vendor: 'evil',
        validate: () => Promise.reject(new Error('async boom'))
      }
    } as unknown as StandardSchemaV1<object, object>;
    const c = defineContract({
      t: { params: throwing, result: v.number() },
      r: { params: rejecting, result: v.number() }
    });
    const [a, b] = createMemoryTransportPair();
    const callee = make(window, {
      serve: implement(c, { t: () => 1, r: () => 1 })
    });
    const caller = make(window);
    const [peer] = await Promise.all([
      caller.connect(a, { remote: c, role: 'parent' }),
      callee.connect(b, { remote: noApi, role: 'child' })
    ]);
    await expect(peer.call.t({})).rejects.toMatchObject({
      name: 'IwpcInvalidParamsError'
    });
    await expect(peer.call.r({})).rejects.toMatchObject({
      name: 'IwpcInvalidParamsError'
    });
  });
});

/**
 * A `Transport` that serializes with JSON, as a WebSocket transport (which
 * the README names as a use of `connect()`) would.
 */
function createJsonTransportPair(): [Transport, Transport] {
  const [a, b] = createMemoryTransportPair({ clone: false });
  const wrap = (t: Transport): Transport => ({
    send: (message) => t.send(JSON.stringify(message)),
    onMessage: (listener) =>
      t.onMessage((data) => listener(JSON.parse(data as string))),
    onClose: (listener) => t.onClose(listener),
    close: () => t.close(),
    get closed() {
      return t.closed;
    }
  });
  return [wrap(a), wrap(b)];
}

describe('custom transports that encode with JSON (WebSocket, worker with JSON)', () => {
  // https://github.com/yukiyokotani/inter-window-procedure-call/issues/40
  // Fixed (#40): the callee answers `null`, the `void` schema reads it back.
  it('a request whose result is undefined (void) resolves instead of hanging until the timeout', async () => {
    const c = defineContract({
      save: { params: z.object({ x: z.number() }), result: z.void() }
    });
    const [a, b] = createJsonTransportPair();
    const callee = make(window, {
      serve: implement(c, { save: () => {} })
    });
    const errors: string[] = [];
    const caller = make(window, {
      timeout: 300,
      onProtocolError: (e) => errors.push(e.reason)
    });
    const [peer] = await Promise.all([
      caller.connect(a, { remote: c, role: 'parent' }),
      callee.connect(b, { remote: noApi, role: 'child' })
    ]);
    // Before #40 the response was `{ result: undefined }`, which JSON.stringify
    // turned into `{"jsonrpc":"2.0","id":…}`: invalid, dropped, a timeout.
    const outcome = await peer.call.save({ x: 1 }).then(
      () => 'resolved',
      (e: unknown) => (e as Error).name
    );
    expect({ outcome, errors }).toEqual({ outcome: 'resolved', errors: [] });
  });

  it('control: the same call over a structured-clone transport resolves', async () => {
    const c = defineContract({
      save: { params: z.object({ x: z.number() }), result: z.void() }
    });
    const [a, b] = createMemoryTransportPair();
    const callee = make(window, { serve: implement(c, { save: () => {} }) });
    const caller = make(window, { timeout: 300 });
    const [peer] = await Promise.all([
      caller.connect(a, { remote: c, role: 'parent' }),
      callee.connect(b, { remote: noApi, role: 'child' })
    ]);
    await expect(peer.call.save({ x: 1 })).resolves.toBeUndefined();
  });
});
