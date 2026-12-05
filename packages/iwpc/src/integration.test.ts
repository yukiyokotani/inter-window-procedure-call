import * as v from 'valibot';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { defineContract, implement } from './contract';
import type { ContractDefinition, Implementation } from './contract';
import {
  IwpcAbortError,
  IwpcConnectionLostError,
  IwpcDisposedError,
  IwpcError,
  IwpcHandshakeError,
  IwpcInvalidParamsError,
  IwpcInvalidResultError,
  IwpcMethodNotFoundError,
  IwpcProtocolError,
  IwpcRemoteError,
  IwpcTimeoutError,
  IwpcTransportError
} from './errors';
import { createIwpc } from './iwpc';
import type { Peer } from './peer';
import { flush } from './test-helpers/scripted';
import { windowPair } from './test-helpers/windows';
import type { WindowPairOptions } from './test-helpers/windows';
import { createMemoryTransportPair } from './transport';

/**
 * Two real peers over in-memory transports: a parent and a child page
 * (`windowPair`, the window handshake without a DOM), or two `createIwpc`
 * instances joined by `connect()`.
 */

const parentApi = defineContract({
  add: {
    params: v.object({ a: v.number(), b: v.number() }),
    result: v.number()
  },
  log: { params: v.object({ line: v.string() }) }
});

const childApi = defineContract({
  echo: { params: v.object({ text: v.string() }), result: v.string() },
  slow: { result: v.number() },
  fail: { result: v.number() },
  lie: { result: v.number() },
  missing: { result: v.number() },
  ping: { result: v.literal('pong') },
  shout: { params: v.object({ text: v.string() }) }
});

type ChildPeer = Peer<typeof childApi>;
type ParentPeer = Peer<typeof parentApi>;

function setup(
  extra: Partial<WindowPairOptions> & {
    slow?: (signal: AbortSignal) => Promise<number>;
  } = {}
) {
  const parentLog: string[] = [];
  const childLog: string[] = [];
  const slow = extra.slow ?? (() => new Promise<number>(() => {}));
  const parentServe = implement(parentApi, {
    add: ({ a, b }) => a + b,
    log: ({ line }) => void parentLog.push(line)
  });
  // The child serves a contract that differs from what the parent expects
  // in two places: `lie` returns a string, `missing` is not served.
  const served = defineContract({
    echo: childApi.echo,
    slow: childApi.slow,
    fail: childApi.fail,
    lie: { result: v.string() },
    ping: childApi.ping,
    shout: childApi.shout
  });
  const childServe = implement(served, {
    echo: ({ text }) => text,
    slow: (_p, ctx) => slow(ctx.signal),
    fail: () => {
      throw new RangeError('nope');
    },
    lie: () => 'not a number',
    ping: () => 'pong',
    shout: ({ text }) => void childLog.push(text)
  });
  const pair = windowPair({
    parentServe: parentServe as unknown as Implementation<ContractDefinition>,
    childServe: childServe as unknown as Implementation<ContractDefinition>,
    parentRemote: parentApi,
    childRemote: childApi,
    ...extra
  });
  return {
    ...pair,
    parentLog,
    childLog,
    get childPeer() {
      return pair.parent.peer as unknown as ChildPeer;
    },
    get parentPeer() {
      return pair.child.peer as unknown as ParentPeer;
    }
  };
}

async function connected(p: ReturnType<typeof setup>) {
  await vi.advanceTimersByTimeAsync(0);
  await flush();
  expect(p.parent.peer.state).toBe('connected');
  expect(p.child.peer.state).toBe('connected');
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('happy path', () => {
  it('calls and notifies in both directions', async () => {
    const p = setup();
    await connected(p);
    await expect(p.childPeer.call.echo({ text: 'hi' })).resolves.toBe('hi');
    await expect(p.parentPeer.call.add({ a: 2, b: 3 })).resolves.toBe(5);
    p.childPeer.notify.shout({ text: 'x' });
    p.parentPeer.notify.log({ line: 'y' });
    await flush(10);
    expect(p.childLog).toEqual(['x']);
    expect(p.parentLog).toEqual(['y']);
    expect([...p.parentErrors, ...p.childErrors]).toEqual([]);
  });

  it('ready resolves with the same peer object', async () => {
    const p = setup();
    await connected(p);
    await expect(p.parent.ready).resolves.toBe(p.parent.peer);
    await expect(p.child.ready).resolves.toBe(p.child.peer);
  });
});

describe('every error class', () => {
  it('rejects with the class the design table names', async () => {
    const p = setup({ timeout: 100 });
    await connected(p);
    const c = p.childPeer;
    const errors: unknown[] = [];
    const take = (promise: Promise<unknown>) =>
      promise.catch((e: unknown) => errors.push(e));

    await take(c.call.missing());
    await take(c.call.echo({ text: 1 as unknown as string }));
    await take(c.call.lie());
    await take(c.call.fail());
    const timeout = take(c.call.slow());
    await vi.advanceTimersByTimeAsync(100);
    await timeout;
    const controller = new AbortController();
    const aborted = take(c.call.slow({ signal: controller.signal }));
    controller.abort();
    await aborted;
    await take(c.call.echo({ text: (() => '') as unknown as string }));

    expect(errors.map((e) => (e as Error).constructor)).toEqual([
      IwpcMethodNotFoundError,
      IwpcInvalidParamsError,
      IwpcInvalidResultError,
      IwpcRemoteError,
      IwpcTimeoutError,
      IwpcAbortError,
      IwpcTransportError
    ]);
    for (const error of errors) expect(error).toBeInstanceOf(IwpcError);
    expect((errors[1] as IwpcInvalidParamsError).issues[0]?.path).toEqual([
      'text'
    ]);
    expect((errors[3] as IwpcRemoteError).remoteName).toBe('RangeError');

    // Connection lost, then disposed (R5).
    const lost = take(c.call.slow());
    p.child.close();
    await flush(10);
    await lost;
    await take(c.call.echo({ text: 'a' }));
    p.parent.close();
    await take(c.call.echo({ text: 'a' }));
    expect(errors.slice(-3).map((e) => (e as Error).constructor)).toEqual([
      IwpcConnectionLostError,
      IwpcConnectionLostError,
      IwpcDisposedError
    ]);
  });

  it('IwpcHandshakeError when nobody answers (R4)', async () => {
    const p = setup({ holdHandshake: true, handshakeTimeout: 500 });
    const parentReady = expect(p.parent.ready).rejects.toBeInstanceOf(
      IwpcHandshakeError
    );
    const childReady = expect(p.child.ready).rejects.toBeInstanceOf(
      IwpcHandshakeError
    );
    await vi.advanceTimersByTimeAsync(500);
    await parentReady;
    await childReady;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('IwpcProtocolError when the other side answers -32600', async () => {
    // A hostile or foreign callee, played by hand over a custom transport.
    const [ours, theirs] = createMemoryTransportPair();
    theirs.onMessage((data) => {
      const m = data as { id?: unknown; method?: string };
      if (m.method === '$/connect') {
        theirs.send({
          jsonrpc: '2.0',
          id: m.id,
          result: { protocol: 1, epoch: 'X' }
        });
      } else if (m.id !== undefined) {
        theirs.send({
          jsonrpc: '2.0',
          id: m.id,
          error: { code: -32600, message: 'bad' }
        });
      }
    });
    const iwpc = createIwpc(window);
    const connecting = iwpc.connect(ours, { remote: childApi, role: 'child' });
    await vi.advanceTimersByTimeAsync(0);
    const peer = await connecting;
    await expect(peer.call.echo({ text: 'a' })).rejects.toBeInstanceOf(
      IwpcProtocolError
    );
    iwpc.dispose();
  });
});

describe('abort', () => {
  it("fires the remote handler's ctx.signal and ignores its late result", async () => {
    let remoteSignal: AbortSignal | undefined;
    let finish: (n: number) => void = () => {};
    const p = setup({
      slow: (signal) => {
        remoteSignal = signal;
        return new Promise<number>((resolve) => (finish = resolve));
      }
    });
    await connected(p);
    const controller = new AbortController();
    const call = p.childPeer.call.slow({ signal: controller.signal });
    await flush(10);
    expect(remoteSignal?.aborted).toBe(false);
    controller.abort();
    await expect(call).rejects.toBeInstanceOf(IwpcAbortError);
    await flush(10);
    expect(remoteSignal?.aborted).toBe(true);
    finish(42);
    await flush(10);
    expect(p.parentErrors).toEqual([]);
    // The session is fine afterwards.
    await expect(p.childPeer.call.echo({ text: 'still' })).resolves.toBe(
      'still'
    );
  });
});

describe('dispose mid-call', () => {
  it('on the caller side: the call rejects with IwpcDisposedError, the callee is told $/bye', async () => {
    let remoteSignal: AbortSignal | undefined;
    const p = setup({
      slow: (signal) => ((remoteSignal = signal), new Promise<number>(() => {}))
    });
    await connected(p);
    const call = p.childPeer.call.slow();
    await flush(10);
    p.parent.close();
    await expect(call).rejects.toBeInstanceOf(IwpcDisposedError);
    await flush(10);
    expect(p.child.peer.state).toBe('closed'); // $/bye from the parent (R9)
    expect(remoteSignal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('on the callee side: the call rejects with IwpcConnectionLostError, the parent waits', async () => {
    const p = setup();
    await connected(p);
    const call = p.childPeer.call.slow();
    await flush(10);
    p.child.close();
    await expect(call).rejects.toBeInstanceOf(IwpcConnectionLostError);
    expect(p.parent.peer.state).toBe('reconnecting');
  });
});

describe('silent death', () => {
  it('without heartbeat: calls end by their timeout, the parent stays connected', async () => {
    const p = setup({ session: { silentClose: true }, timeout: 200 });
    await connected(p);
    p.vanish();
    const call = p.childPeer.call.echo({ text: 'a' });
    const settled = expect(call).rejects.toBeInstanceOf(IwpcTimeoutError);
    await vi.advanceTimersByTimeAsync(200);
    await settled;
    expect(p.parent.peer.state).toBe('connected');
  });

  it('with heartbeat: the parent notices and waits for a reconnect', async () => {
    const p = setup({
      session: { silentClose: true },
      timeout: 10_000,
      heartbeat: { interval: 100, timeout: 350 }
    });
    await connected(p);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(p.parent.peer.state).toBe('connected'); // answers keep it alive
    p.vanish();
    const call = p.childPeer.call.slow();
    const settled = expect(call).rejects.toBeInstanceOf(
      IwpcConnectionLostError
    );
    await vi.advanceTimersByTimeAsync(400);
    await settled;
    expect(p.parent.peer.state).toBe('reconnecting');
  });
});

describe('faults on the session (memory pair control)', () => {
  it('a held and reordered pair of responses settles each call with its own answer', async () => {
    const p = setup();
    await connected(p);
    const session = p.sessions[0];
    if (session === undefined) throw new Error('no session');
    session.control.hold();
    const a = p.childPeer.call.echo({ text: 'a' });
    const b = p.childPeer.call.echo({ text: 'b' });
    session.control.deliverAll('a->b');
    await flush(10);
    const answers = session.control.pending('b->a');
    expect(answers).toHaveLength(2);
    session.control.reorder('b->a', [answers[1]?.id ?? 0, answers[0]?.id ?? 0]);
    session.control.release();
    await expect(a).resolves.toBe('a');
    await expect(b).resolves.toBe('b');
  });

  it('a duplicated response and a duplicated $/cancel change nothing', async () => {
    const p = setup();
    await connected(p);
    const session = p.sessions[0];
    if (session === undefined) throw new Error('no session');
    session.control.hold();
    const a = p.childPeer.call.echo({ text: 'a' });
    session.control.deliverAll('a->b');
    await flush(10);
    const [answer] = session.control.pending('b->a');
    session.control.duplicate('b->a', answer?.id ?? 0);
    session.control.release();
    await expect(a).resolves.toBe('a');

    session.control.hold();
    const controller = new AbortController();
    const c = p.childPeer.call.slow({ signal: controller.signal });
    controller.abort();
    await expect(c).rejects.toBeInstanceOf(IwpcAbortError);
    const pending = session.control.pending('a->b');
    const cancel = pending[pending.length - 1];
    session.control.duplicate('a->b', cancel?.id ?? 0);
    session.control.release();
    await flush(10);
    // One -32001 for the request, however many $/cancel arrived; ignored
    // by the caller (it rejected already).
    expect([...p.parentErrors, ...p.childErrors]).toEqual([]);
    await expect(p.childPeer.call.echo({ text: 'ok' })).resolves.toBe('ok');
  });

  it('a dropped request ends by timeout; the next call works', async () => {
    const p = setup({ timeout: 100 });
    await connected(p);
    const session = p.sessions[0];
    if (session === undefined) throw new Error('no session');
    session.control.hold();
    const lost = p.childPeer.call.echo({ text: 'lost' });
    const [request] = session.control.pending('a->b');
    session.control.drop('a->b', request?.id ?? 0);
    session.control.release();
    const settled = expect(lost).rejects.toBeInstanceOf(IwpcTimeoutError);
    await vi.advanceTimersByTimeAsync(100);
    await settled;
    await expect(p.childPeer.call.echo({ text: 'next' })).resolves.toBe('next');
  });
});

describe('reload mid-call', () => {
  it('pending calls reject, handlers abort, the same Peer reconnects to the new epoch', async () => {
    let childSignal: AbortSignal | undefined;
    const p = setup({
      slow: (signal) => ((childSignal = signal), new Promise<number>(() => {}))
    });
    await connected(p);
    const parentPeer = p.parent.peer;
    const states: string[] = [];
    parentPeer.onStateChange((s) => states.push(s));

    // Both directions in flight when the child reloads.
    const toChild = p.childPeer.call.slow();
    const fromChild = p.parentPeer.call.add({ a: 1, b: 1 });
    await flush(10);
    await expect(fromChild).resolves.toBe(2);

    const oldChild = p.child;
    const newChild = p.reload();
    await expect(toChild).rejects.toBeInstanceOf(IwpcConnectionLostError);
    expect(childSignal?.aborted).toBe(true);
    expect(oldChild.peer.state).toBe('closed');

    await vi.advanceTimersByTimeAsync(0);
    await flush(10);
    expect(newChild.peer.state).toBe('connected');
    expect(p.parent.peer).toBe(parentPeer);
    expect(states).toEqual(['reconnecting', 'connected']);
    await expect(p.childPeer.call.echo({ text: 'new page' })).resolves.toBe(
      'new page'
    );
    await expect(
      (newChild.peer as unknown as ParentPeer).call.add({ a: 2, b: 2 })
    ).resolves.toBe(4);
  });

  it('a late $/connect from the previous page heals instead of stranding the new one (R7)', async () => {
    const p = setup({ holdHandshake: true });
    await vi.advanceTimersByTimeAsync(0);
    // Page 1 posts $/connect; it reloads before the parent reads it.
    expect(p.toParent).toHaveLength(1);
    const page2 = p.reload();
    await vi.advanceTimersByTimeAsync(0);
    // Page 2's $/connect is delivered first, then page 1's late one.
    p.deliverToParent(p.toParent.length - 1);
    p.deliverToChild();
    await flush(10);
    expect(page2.peer.state).toBe('connected');
    p.deliverToParent(0);
    await flush(10);
    // The parent moved to page 1's (dead) session; its result reaches page 2.
    p.deliverToChild();
    await flush(10);
    expect(page2.peer.state).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(0);
    while (p.toParent.length > 0) p.deliverToParent();
    await flush(10);
    while (p.toChild.length > 0) p.deliverToChild();
    await flush(10);
    expect(page2.peer.state).toBe('connected');
    expect(p.parent.peer.state).toBe('connected');
    await expect(p.childPeer.call.echo({ text: 'healed' })).resolves.toBe(
      'healed'
    );
  });
});

describe('hostile inbound data', () => {
  const hostile: unknown[] = [
    null,
    undefined,
    42,
    'text',
    [],
    [{ jsonrpc: '2.0', method: 'echo' }],
    {},
    { jsonrpc: '2.0' },
    { jsonrpc: '2.0', id: {}, method: 'echo' },
    { jsonrpc: '2.0', id: 1, method: 7 },
    { jsonrpc: '2.0', id: 1, method: 'echo', params: 3 },
    { jsonrpc: '2.0', id: 1, method: 'echo', params: { text: 5 } },
    { jsonrpc: '2.0', id: 'nope', result: 1 },
    { jsonrpc: '2.0', id: null, error: { code: 1, message: 'x' } },
    { jsonrpc: '2.0', method: '$/cancel', params: { id: {} } },
    { jsonrpc: '2.0', method: '$/cancel' },
    {
      jsonrpc: '2.0',
      id: 3,
      method: '$/connect',
      params: { protocol: 1, epoch: 'x' }
    },
    { jsonrpc: '2.0', method: 'shout', params: { text: 1 } },
    { jsonrpc: '2.0', method: 'unknown' },
    { jsonrpc: '2.0', method: '$/whatever' },
    new Proxy(
      {},
      {
        get() {
          throw new Error('trap');
        },
        has() {
          throw new Error('trap');
        }
      }
    ),
    Object.defineProperty({ jsonrpc: '2.0', id: 1 }, 'method', {
      get() {
        throw new Error('getter');
      }
    })
  ];

  it('never crashes or changes state, and the session keeps working', async () => {
    const p = setup();
    await connected(p);
    const session = p.sessions[0];
    if (session === undefined) throw new Error('no session');
    // Raw access to the parent's end, bypassing cloning: as if a hostile
    // page wrote straight into the port.
    const theirs = session[1];
    const states: string[] = [];
    p.parent.peer.onStateChange((s) => states.push(s));
    p.child.peer.onStateChange((s) => states.push(s));
    for (const data of hostile) {
      try {
        theirs.send(data);
      } catch {
        // Not cloneable by the memory transport: skip.
      }
    }
    await flush(20);
    await vi.advanceTimersByTimeAsync(10);
    expect(states).toEqual([]);
    expect(p.parent.peer.state).toBe('connected');
    expect(p.parentErrors.length).toBeGreaterThan(0);
    for (const error of p.parentErrors)
      expect(error).toBeInstanceOf(IwpcProtocolError);
    await expect(p.childPeer.call.echo({ text: 'fine' })).resolves.toBe('fine');
  });

  it('a hostile object delivered without cloning is survived as well', async () => {
    const [ours, theirs] = createMemoryTransportPair({ clone: false });
    const iwpc = createIwpc(window);
    const errors: unknown[] = [];
    const other = createIwpc(window, {
      onProtocolError: (e) => errors.push(e)
    });
    const ready = other.connect(ours, { remote: childApi, role: 'parent' });
    const child = iwpc.connect(theirs, { remote: parentApi, role: 'child' });
    await vi.advanceTimersByTimeAsync(0);
    await flush(10);
    const peer = await ready;
    await child;
    for (const data of hostile) theirs.send(data);
    await flush(20);
    expect(peer.state).toBe('connected');
    expect(errors.length).toBeGreaterThan(0);
    iwpc.dispose();
    other.dispose();
  });
});

describe('connect() over a custom transport', () => {
  it('connects, serves both ways and closes both sides when the transport closes', async () => {
    const [a, b] = createMemoryTransportPair();
    const parentIwpc = createIwpc(window, {
      serve: implement(parentApi, {
        add: ({ a, b }) => a + b,
        log: () => {}
      }) as unknown as Implementation<ContractDefinition>
    });
    const childIwpc = createIwpc(window, {
      serve: implement(defineContract({ echo: childApi.echo }), {
        echo: ({ text }) => text
      }) as unknown as Implementation<ContractDefinition>
    });
    const parentSide = parentIwpc.connect(a, {
      remote: childApi,
      role: 'parent'
    });
    const childSide = childIwpc.connect(b, {
      remote: parentApi,
      role: 'child'
    });
    await vi.advanceTimersByTimeAsync(0);
    const [child, parent] = await Promise.all([parentSide, childSide]);
    await expect(child.call.echo({ text: 't' })).resolves.toBe('t');
    await expect(parent.call.add({ a: 1, b: 2 })).resolves.toBe(3);
    const reasons: unknown[] = [];
    child.onStateChange((s, r) => reasons.push([s, r]));
    a.close();
    await flush(10);
    expect(child.state).toBe('closed');
    expect(parent.state).toBe('closed');
    expect(reasons).toEqual([
      ['reconnecting', undefined],
      ['closed', 'transportClosed']
    ]);
  });

  it('dispose() closes every peer and refuses new ones', async () => {
    const [a, b] = createMemoryTransportPair();
    const one = createIwpc(window);
    const two = createIwpc(window);
    const p1 = one.connect(a, { remote: childApi, role: 'parent' });
    const p2 = two.connect(b, { remote: parentApi, role: 'child' });
    await vi.advanceTimersByTimeAsync(0);
    const [child, parent] = await Promise.all([p1, p2]);
    one.dispose();
    await flush(10);
    expect(child.state).toBe('closed');
    expect(parent.state).toBe('closed');
    await expect(
      one.connect(createMemoryTransportPair()[0], {
        remote: childApi,
        role: 'parent'
      })
    ).rejects.toBeInstanceOf(IwpcDisposedError);
  });

  it('a signal aborts the handshake', async () => {
    const [a] = createMemoryTransportPair();
    const iwpc = createIwpc(window);
    const controller = new AbortController();
    const pending = iwpc.connect(a, {
      remote: childApi,
      role: 'parent',
      signal: controller.signal
    });
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(IwpcAbortError);
    iwpc.dispose();
  });
});
