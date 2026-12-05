import * as v from 'valibot';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { defineContract, implement } from '../contract';
import type { ContractDefinition, Implementation } from '../contract';
import { createIwpc } from '../iwpc';
import type { Peer } from '../peer';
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

function countingSignal(signal: AbortSignal) {
  let n = 0;
  const add = signal.addEventListener.bind(signal);
  const rem = signal.removeEventListener.bind(signal);
  signal.addEventListener = ((t: string, l: never, o: never) => {
    if (t === 'abort') n++;
    add(t, l, o);
  }) as never;
  signal.removeEventListener = ((t: string, l: never, o: never) => {
    if (t === 'abort') n--;
    rem(t, l, o);
  }) as never;
  return () => n;
}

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

async function pair(serveHang?: () => Promise<number>) {
  const [a, b] = createMemoryTransportPair();
  const childIwpc = createIwpc(window, {
    serve: implement(api, {
      add: ({ a: x, b: y }) => x + y,
      hang: () => (serveHang ?? (() => new Promise<number>(() => {})))(),
      tell: () => {}
    }) as unknown as Implementation<ContractDefinition>
  });
  const parentIwpc = createIwpc(window);
  const pp = parentIwpc.connect(a, { remote: api, role: 'parent' });
  const cp = childIwpc.connect(b, { remote: none, role: 'child' });
  await vi.advanceTimersByTimeAsync(0);
  const peer = (await pp) as Peer<typeof api>;
  const child = await cp;
  return { a, b, peer, child, parentIwpc, childIwpc };
}

describe('shell resources that held up', () => {
  it('timers back to zero after settles', async () => {
    const s = await pair();
    expect(vi.getTimerCount()).toBe(0);
    await Promise.all(
      Array.from({ length: 2000 }, (_, i) => s.peer.call.add({ a: i, b: 1 }))
    );
    expect(vi.getTimerCount()).toBe(0);
    s.parentIwpc.dispose();
    s.childIwpc.dispose();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reused signal across many calls leaves no listeners', async () => {
    const s = await pair();
    const c = new AbortController();
    const n = countingSignal(c.signal);
    await Promise.all(
      Array.from({ length: 500 }, (_, i) =>
        s.peer.call.add({ a: i, b: 1 }, { signal: c.signal })
      )
    );
    expect(n()).toBe(0);
    const hangs = Array.from({ length: 10 }, () =>
      s.peer.call.hang({ signal: c.signal, timeout: 100 }).catch((e) => e)
    );
    await vi.advanceTimersByTimeAsync(200);
    await Promise.all(hangs);
    expect(n()).toBe(0);
    c.abort();
    c.abort();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('connect on closed transport', async () => {
    const [a] = createMemoryTransportPair();
    a.close();
    const iwpc = createIwpc(window);
    const p = iwpc.connect(a, { remote: api, role: 'child' }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(0);
    const e = await Promise.race([p, Promise.resolve('pending')]);
    expect(e).not.toBe('pending');
    expect(vi.getTimerCount()).toBe(0);
    expect(unhandled).toEqual([]);
  });

  it('pagehide listener and watchClosed interval', async () => {
    let listeners = 0;
    const fakeTarget = {
      closed: false,
      postMessage: () => {}
    } as unknown as Window;
    const host = {
      location: window.location,
      addEventListener: (t: string) => {
        listeners += t === '' ? 0 : 1;
      },
      removeEventListener: () => {
        listeners--;
      },
      open: () => fakeTarget
    } as unknown as Window;
    const iwpc = createIwpc(host);
    const p = iwpc.attach(fakeTarget, { remote: api }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(0);
    iwpc.dispose();
    await vi.advanceTimersByTimeAsync(0);
    expect((await p).name).toBe('IwpcDisposedError');
    expect(listeners).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('unhandled rejections', async () => {
    const iwpc = createIwpc(window);
    const [a] = createMemoryTransportPair();
    void iwpc.connect(a, { remote: api, role: 'child', handshakeTimeout: 10 });
    await vi.advanceTimersByTimeAsync(100);
    expect(unhandled).toEqual([]);
  });
});
