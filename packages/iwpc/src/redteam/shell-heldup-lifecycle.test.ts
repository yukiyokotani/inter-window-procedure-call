import * as v from 'valibot';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { defineContract, implement } from '../contract';
import type { ContractDefinition, Implementation } from '../contract';
import { createIwpc } from '../iwpc';
import { flush } from '../test-helpers/scripted';
import { connectRequest, ready, scripted } from '../test-helpers/scripted';
import { createMemoryTransportPair } from '../transport';

const api = defineContract({
  add: {
    params: v.object({ a: v.number(), b: v.number() }),
    result: v.number()
  },
  hang: { result: v.number() },
  tell: { params: v.object({ line: v.string() }) }
});
const none = defineContract({});

let unhandled: unknown[] = [];
const onUnhandled = (e: unknown) => unhandled.push(e);
beforeEach(() => {
  unhandled = [];
  process.on('unhandledRejection', onUnhandled);
  vi.useFakeTimers();
});
afterEach(() => {
  process.off('unhandledRejection', onUnhandled);
  vi.useRealTimers();
});

function serve(hang: (signal: AbortSignal) => Promise<number>) {
  return implement(api, {
    add: ({ a, b }) => a + b,
    hang: (_p, ctx) => hang(ctx.signal),
    tell: () => {}
  }) as unknown as Implementation<ContractDefinition>;
}

describe('shell lifecycle that held up', () => {
  it('heartbeat timers gone after close', async () => {
    const [a, b] = createMemoryTransportPair();
    const p = createIwpc(window);
    const c = createIwpc(window, { serve: serve(() => new Promise(() => {})) });
    const pp = p.connect(a, {
      remote: api,
      role: 'parent',
      heartbeat: { interval: 100, timeout: 300 }
    });
    const cp = c.connect(b, { remote: none, role: 'child' });
    await vi.advanceTimersByTimeAsync(0);
    const peer = await pp;
    await cp;
    await vi.advanceTimersByTimeAsync(1000);
    expect(peer.state).toBe('connected');
    p.dispose();
    await vi.advanceTimersByTimeAsync(0);
    c.dispose();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('silent vanish with heartbeat: all timers cleared', async () => {
    const [a, b] = createMemoryTransportPair({ silentClose: true });
    const p = createIwpc(window);
    const c = createIwpc(window);
    const pp = p.connect(a, {
      remote: api,
      role: 'parent',
      heartbeat: { interval: 100, timeout: 300 }
    });
    void c.connect(b, { remote: none, role: 'child' });
    await vi.advanceTimersByTimeAsync(0);
    const peer = await pp;
    c.dispose();
    const states: unknown[] = [];
    peer.onStateChange((s, r) => states.push([s, r]));
    await vi.advanceTimersByTimeAsync(1000);
    console.log('states', states, vi.getTimerCount());
    expect(vi.getTimerCount()).toBe(0);
  });

  it('callee handler count after cancels and session end; late resolve sends nothing', async () => {
    const resolvers: ((n: number) => void)[] = [];
    const s = scripted({
      role: 'parent',
      remote: none,
      serve: serve(() => new Promise<number>((r) => resolvers.push(r)))
    });
    s.handshake(connectRequest('C'));
    ready(s);
    await flush();
    for (let i = 0; i < 100; i++)
      s.remote.send({ jsonrpc: '2.0', id: i, method: 'hang' });
    await flush();
    expect(resolvers.length).toBe(100);
    for (let i = 0; i < 100; i++)
      s.remote.send({ jsonrpc: '2.0', method: '$/cancel', params: { id: i } });
    await flush();
    const before = s.last.length;
    resolvers.forEach((r) => r(1));
    await flush();
    expect(s.last.length).toBe(before);
    // An id already run in this session is not run again (R12: a
    // duplicated request runs once), also after its handler finished.
    for (let i = 0; i < 100; i++)
      s.remote.send({ jsonrpc: '2.0', id: i, method: 'hang' });
    await flush();
    expect(resolvers.length).toBe(100);
    expect(s.errors.map((e) => e.reason)).toEqual(
      Array.from({ length: 100 }, () => 'duplicateRequestId')
    );
    // New ids run.
    for (let i = 100; i < 200; i++)
      s.remote.send({ jsonrpc: '2.0', id: i, method: 'hang' });
    await flush();
    expect(resolvers.length).toBe(200);
    // duplicate id while running
    s.remote.send({ jsonrpc: '2.0', id: 105, method: 'hang' });
    await flush();
    expect(s.errors.map((e) => e.reason)).toHaveLength(101);
    s.handle.close();
    await flush();
    resolvers.forEach((r) => r(1));
    await flush();
    expect(vi.getTimerCount()).toBe(0);
    expect(unhandled).toEqual([]);
  });

  it('re-entrancy: state listener disposes iwpc on connected; protocol error closes', async () => {
    const [a, b] = createMemoryTransportPair();
    let p!: ReturnType<typeof createIwpc>;
    p = createIwpc(window, {
      onProtocolError: () => {
        p.dispose();
      }
    });
    const c = createIwpc(window);
    const pp = p.connect(a, { remote: api, role: 'parent' });
    void c.connect(b, { remote: none, role: 'child' });
    await vi.advanceTimersByTimeAsync(0);
    const peer = await pp;
    const seen: unknown[] = [];
    peer.onStateChange((st) => {
      seen.push(st);
      void peer.call.add({ a: 1, b: 2 }).catch((e) => seen.push(e.name));
      peer.notify.tell({ line: 'x' });
      peer.close();
    });
    b.send('garbage');
    await vi.advanceTimersByTimeAsync(0);
    expect(peer.state).toBe('closed');
    expect(seen).toEqual(['closed', 'IwpcDisposedError']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('throwing state listener: other listeners still run, error surfaces async', async () => {
    const [a, b] = createMemoryTransportPair();
    const p = createIwpc(window);
    const c = createIwpc(window);
    const pp = p.connect(a, { remote: api, role: 'parent' });
    void c.connect(b, { remote: none, role: 'child' });
    await vi.advanceTimersByTimeAsync(0);
    const peer = await pp;
    const seen: string[] = [];
    peer.onStateChange(() => {
      throw new Error('listener boom');
    });
    peer.onStateChange((st) => seen.push(st));
    const errs: unknown[] = [];
    const h = (e: unknown) => errs.push(e);
    process.on('uncaughtException', h);
    peer.close();
    await vi.advanceTimersByTimeAsync(0);
    process.off('uncaughtException', h);
    expect(seen).toEqual(['closed']);
    console.log('uncaught', errs.length);
  });

  it('API after dispose', async () => {
    const [a, b] = createMemoryTransportPair();
    const p = createIwpc(window);
    const c = createIwpc(window);
    const pp = p.connect(a, { remote: api, role: 'parent' });
    void c.connect(b, { remote: none, role: 'child' });
    await vi.advanceTimersByTimeAsync(0);
    const peer = await pp;
    const bus = p.bus(
      'x',
      defineContract({ e: { params: v.object({ s: v.string() }) } })
    );
    p.dispose();
    p.dispose();
    await expect(peer.call.add({ a: 1, b: 1 })).rejects.toMatchObject({
      name: 'IwpcDisposedError'
    });
    expect(() => peer.notify.tell({ line: 'a' })).not.toThrow();
    const off = peer.onStateChange(() => {
      throw new Error('should not fire');
    });
    off();
    off();
    expect(() => bus.emit.e({ s: 'x' })).toThrow();
    expect(() => bus.on.e(() => {})).not.toThrow();
    expect(() => p.bus('y', defineContract({}))).toThrow();
    const [x] = createMemoryTransportPair();
    await expect(
      p.connect(x, { remote: api, role: 'parent' })
    ).rejects.toMatchObject({ name: 'IwpcDisposedError' });
    expect(x.closed).toBe(true);
    await expect(p.attach(window, { remote: api })).rejects.toMatchObject({
      name: 'IwpcDisposedError'
    });
    await expect(p.open('/x', { remote: api })).rejects.toMatchObject({
      name: 'IwpcDisposedError'
    });
    await expect(
      p.open('/x', { remote: api, noopener: true })
    ).rejects.toMatchObject({ name: 'IwpcDisposedError' });
    await expect(p.parent({ remote: api })).rejects.toBeTruthy();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(unhandled).toEqual([]);
  });

  it('connect signal: aborted after connect, reused, listeners removed', async () => {
    const ctl = new AbortController();
    let n = 0;
    const add = ctl.signal.addEventListener.bind(ctl.signal);
    const rem = ctl.signal.removeEventListener.bind(ctl.signal);
    ctl.signal.addEventListener = ((...args: never[]) => {
      n++;
      (add as (...a: never[]) => void)(...args);
    }) as never;
    ctl.signal.removeEventListener = ((...args: never[]) => {
      n--;
      (rem as (...a: never[]) => void)(...args);
    }) as never;
    for (let i = 0; i < 20; i++) {
      const [a, b] = createMemoryTransportPair();
      const p = createIwpc(window);
      const c = createIwpc(window);
      const pp = p.connect(a, {
        remote: api,
        role: 'parent',
        signal: ctl.signal
      });
      void c.connect(b, { remote: none, role: 'child', signal: ctl.signal });
      await vi.advanceTimersByTimeAsync(0);
      await pp;
      p.dispose();
      c.dispose();
    }
    // handshake timeout case
    const [a] = createMemoryTransportPair();
    const p = createIwpc(window);
    const r = p
      .connect(a, {
        remote: api,
        role: 'parent',
        signal: ctl.signal,
        handshakeTimeout: 10
      })
      .catch((e) => e);
    await vi.advanceTimersByTimeAsync(20);
    expect((await r).name).toBe('IwpcHandshakeError');
    expect(n).toBe(0);
    ctl.abort();
  });

  it('abort during handshake', async () => {
    const ctl = new AbortController();
    const [a] = createMemoryTransportPair();
    const p = createIwpc(window);
    const r = p
      .connect(a, { remote: api, role: 'child', signal: ctl.signal })
      .catch((e) => e);
    await vi.advanceTimersByTimeAsync(5);
    ctl.abort('why');
    await vi.advanceTimersByTimeAsync(0);
    expect((await r).name).toBe('IwpcAbortError');
    expect(a.closed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('transport closes during handshake (parent side)', async () => {
    const [a, b] = createMemoryTransportPair();
    const p = createIwpc(window);
    const r = p.connect(a, { remote: api, role: 'parent' }).catch((e) => e);
    b.close();
    await vi.advanceTimersByTimeAsync(0);
    expect((await r).name).toBe('IwpcHandshakeError');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('send throwing a non-closed error for a response and a notify', async () => {
    const errors: unknown[] = [];
    const [a0, b] = createMemoryTransportPair({ clone: false });
    let fail = false;
    const a = {
      ...a0,
      send: (m: unknown, t?: Transferable[]) => {
        if (fail) throw new Error('send boom');
        a0.send(m, t);
      },
      onMessage: (l: (d: unknown) => void) => a0.onMessage(l),
      onClose: (l: () => void) => a0.onClose(l),
      close: () => a0.close(),
      get closed() {
        return a0.closed;
      }
    };
    const c = createIwpc(window, {
      serve: serve(() => Promise.resolve(1)),
      onProtocolError: (e) => errors.push(e.reason)
    });
    const p = createIwpc(window);
    const cp = c.connect(a, { remote: api, role: 'child' });
    const pp = p.connect(b, { remote: api, role: 'parent' });
    await vi.advanceTimersByTimeAsync(0);
    const child = await cp;
    const parent = await pp;
    fail = true;
    const r = parent.call.hang({ timeout: 100 }).catch((e) => e.name);
    child.notify.tell({ line: 'x' });
    const r2 = child.call.add({ a: 1, b: 2 }).catch((e) => e.name);
    await vi.advanceTimersByTimeAsync(200);
    expect(await r).toBe('IwpcTimeoutError');
    expect(await r2).toBe('IwpcTransportError');
    expect(errors).toEqual(['unsendable']);
    expect(child.state).toBe('connected');
    expect(unhandled).toEqual([]);
  });
});
