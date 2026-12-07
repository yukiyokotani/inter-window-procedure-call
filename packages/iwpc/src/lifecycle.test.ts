import * as v from 'valibot';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBus } from './bus';
import { defineContract, implement } from './contract';
import type { ContractDefinition, Implementation } from './contract';
import { IwpcConnectionLostError, IwpcHandshakeError } from './errors';
import { createIwpc } from './iwpc';
import type { Peer } from './peer';
import { flush } from './test-helpers/scripted';
import { windowPair } from './test-helpers/windows';
import type { Transport } from './transport';

/**
 * The page lifecycle beyond a plain reload (#26, R12–R15): the
 * back/forward cache, a duplicated request, `parent()` after its connection
 * is over, one peer per window, sandboxed frames. Real browsers:
 * `browser/lifecycle.spec.ts`.
 */

const parentApi = defineContract({
  add: {
    params: v.object({ a: v.number(), b: v.number() }),
    result: v.number()
  }
});
const childApi = defineContract({
  echo: { params: v.object({ text: v.string() }), result: v.string() },
  slow: { result: v.number() }
});

function setup(slow: (signal: AbortSignal) => Promise<number>) {
  const pair = windowPair({
    parentServe: implement(parentApi, {
      add: ({ a, b }) => a + b
    }) as unknown as Implementation<ContractDefinition>,
    childServe: implement(childApi, {
      echo: ({ text }) => text,
      slow: (_p, ctx) => slow(ctx.signal)
    }) as unknown as Implementation<ContractDefinition>,
    parentRemote: parentApi,
    childRemote: childApi
  });
  return {
    ...pair,
    get toChild() {
      return pair.parent.peer as unknown as Peer<typeof childApi>;
    },
    get toParent() {
      return pair.child.peer as unknown as Peer<typeof parentApi>;
    }
  };
}

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
  await flush(10);
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('back/forward cache (R13)', () => {
  it('a suspended child ends its session, waits, and reconnects on resume', async () => {
    let handlerSignal: AbortSignal | undefined;
    const p = setup(
      (signal) => ((handlerSignal = signal), new Promise<number>(() => {}))
    );
    await settle();
    const parentStates: string[] = [];
    p.parent.peer.onStateChange((s) => parentStates.push(s));
    const childStates: string[] = [];
    p.child.peer.onStateChange((s) => childStates.push(s));
    const inFlight = p.toChild.call.slow();
    await flush(10);
    expect(handlerSignal?.aborted).toBe(false);

    p.child.suspend();
    // The page holds no session: its handler is aborted, the parent's call
    // ends, and the parent waits for the page to come back.
    expect(handlerSignal?.aborted).toBe(true);
    await expect(inFlight).rejects.toBeInstanceOf(IwpcConnectionLostError);
    await flush(10);
    expect(childStates).toEqual(['reconnecting']);
    expect(parentStates).toEqual(['reconnecting']);
    // No attempt runs while suspended: not even the handshake timeout.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(p.child.peer.state).toBe('reconnecting');

    p.child.resume();
    await settle();
    expect(childStates).toEqual(['reconnecting', 'connected']);
    expect(parentStates).toEqual(['reconnecting', 'connected']);
    await expect(p.toParent.call.add({ a: 1, b: 2 })).resolves.toBe(3);
    await expect(p.toChild.call.echo({ text: 'back' })).resolves.toBe('back');
  });

  it('a child told the parent was suspended starts a new attempt instead of closing', async () => {
    const p = setup(() => new Promise<number>(() => {}));
    await settle();
    const childStates: string[] = [];
    p.child.peer.onStateChange((s) => childStates.push(s));
    p.parent.suspend();
    await flush(10);
    expect(childStates).toEqual(['reconnecting']);
    p.parent.resume();
    await settle();
    expect(childStates).toEqual(['reconnecting', 'connected']);
    await expect(p.toParent.call.add({ a: 2, b: 2 })).resolves.toBe(4);
  });

  it('resume without a suspend, and suspend when closed, change nothing', async () => {
    const p = setup(() => new Promise<number>(() => {}));
    await settle();
    p.child.resume();
    p.parent.resume();
    await settle();
    expect(p.child.peer.state).toBe('connected');
    p.child.close();
    await flush(10);
    p.child.suspend();
    p.child.resume();
    await settle();
    expect(p.child.peer.state).toBe('closed');
  });
});

describe('duplicated request (R12)', () => {
  it('runs the handler once and answers once', async () => {
    let runs = 0;
    const p = setup(() => ((runs += 1), Promise.resolve(7)));
    await settle();
    const session = p.sessions[0];
    if (session === undefined) throw new Error('no session');
    session.control.hold();
    const call = p.toChild.call.slow();
    const [request] = session.control.pending('a->b');
    session.control.duplicate('a->b', request?.id ?? 0);
    session.control.deliverAll('a->b');
    await flush(10);
    expect(runs).toBe(1);
    expect(session.control.pending('b->a')).toHaveLength(1);
    expect(p.childErrors.map((e) => e.reason)).toEqual(['duplicateRequestId']);
    session.control.release();
    await expect(call).resolves.toBe(7);
  });
});

/** A window as `createIwpc` sees it, with an opener that records posts. */
function fakeWindow(origin = 'https://child.example') {
  const listeners = new Map<string, Set<(event: Event) => void>>();
  const posted: unknown[] = [];
  const opener = {
    closed: false,
    postMessage: (message: unknown) => void posted.push(message)
  };
  const host = {
    origin,
    location: {
      href: `${origin === 'null' ? 'https://x.example' : origin}/`,
      origin
    },
    opener,
    addEventListener(type: string, listener: (event: Event) => void) {
      let set = listeners.get(type);
      if (set === undefined) listeners.set(type, (set = new Set()));
      set.add(listener);
    },
    removeEventListener(type: string, listener: (event: Event) => void) {
      listeners.get(type)?.delete(listener);
    },
    dispatch(type: string, init: { persisted?: boolean } = {}) {
      const event = Object.assign(new Event(type), init);
      for (const listener of [...(listeners.get(type) ?? [])]) listener(event);
    }
  };
  (host as unknown as { parent: unknown }).parent = host;
  return { host, posted, opener, window: host as unknown as Window };
}

const connectIds = (posted: unknown[]): string[] => [
  ...new Set(
    posted.map(
      (m) =>
        String(
          ((m as Record<string, unknown>)['iwpc:connect'] as { id?: unknown })
            .id
        ).split(':')[0] ?? ''
    )
  )
];

describe('parent() (#26)', () => {
  it('returns the same promise while live, and connects anew once it failed', async () => {
    const { window, posted } = fakeWindow();
    const iwpc = createIwpc(window, { handshakeTimeout: 1_000 });
    const first = iwpc.parent({ remote: parentApi });
    expect(iwpc.parent({ remote: parentApi })).toBe(first);
    const rejected = expect(first).rejects.toBeInstanceOf(IwpcHandshakeError);
    await vi.advanceTimersByTimeAsync(1_500);
    await rejected;
    const firstEpochs = connectIds(posted);
    expect(firstEpochs).toHaveLength(1);

    const second = iwpc.parent({ remote: parentApi });
    expect(second).not.toBe(first);
    await vi.advanceTimersByTimeAsync(10);
    // A new peer with a new epoch: the model's child reload.
    expect(connectIds(posted)).toHaveLength(2);
    iwpc.dispose();
    await expect(second).rejects.toBeInstanceOf(Error);
  });

  it('a popup stops looking for an opener that closed (#82, finding 9)', async () => {
    const { window, posted, opener } = fakeWindow();
    const iwpc = createIwpc(window, { handshakeTimeout: 60_000 });
    const peer = iwpc.parent({ remote: parentApi });
    const rejected = expect(peer).rejects.toBeInstanceOf(Error);
    await vi.advanceTimersByTimeAsync(1_000);
    opener.closed = true;
    await vi.advanceTimersByTimeAsync(300);
    await rejected;
    const count = posted.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(posted).toHaveLength(count);
    iwpc.dispose();
  });

  it.each([0, -1, 1.5, Number.NaN])(
    "'maxAttempts' %s is refused",
    async (maxAttempts) => {
      const { window } = fakeWindow();
      const iwpc = createIwpc(window);
      await expect(
        iwpc.parent({ remote: parentApi, maxAttempts })
      ).rejects.toBeInstanceOf(TypeError);
      iwpc.dispose();
    }
  );

  it('a page with an opaque origin must name the parent origin', async () => {
    const { window } = fakeWindow('null');
    const iwpc = createIwpc(window);
    await expect(iwpc.parent({ remote: parentApi })).rejects.toBeInstanceOf(
      TypeError
    );
    iwpc.dispose();
  });
});

describe('one peer per window', () => {
  it('a second attach() of the same window is refused until the first closes', async () => {
    const iwpc = createIwpc(window, { handshakeTimeout: 1_000 });
    const target = {
      postMessage: () => {},
      closed: false
    } as unknown as Window;
    const origin = 'https://frame.example';
    const first = iwpc.attach(target, { remote: childApi, origin });
    await expect(
      iwpc.attach(target, { remote: childApi, origin })
    ).rejects.toBeInstanceOf(IwpcHandshakeError);
    const failed = expect(first).rejects.toBeInstanceOf(IwpcHandshakeError);
    await vi.advanceTimersByTimeAsync(1_500);
    await failed;
    // The first peer closed: the window can be attached again.
    const again = iwpc.attach(target, { remote: childApi, origin });
    iwpc.dispose();
    await expect(again).rejects.toBeInstanceOf(Error);
  });

  it('an attach() that throws for its origin does not take the window', async () => {
    const iwpc = createIwpc(window, { handshakeTimeout: 1_000 });
    const target = {
      postMessage: () => {},
      closed: false
    } as unknown as Window;
    // Refused through the promise, as every refusal (#82, finding 17).
    await expect(
      iwpc.attach(target, { remote: childApi, origin: '*' })
    ).rejects.toBeInstanceOf(TypeError);
    // The window is free: this attach runs (and times out), it is not
    // refused as a second peer.
    const next = iwpc.attach(target, {
      remote: childApi,
      origin: 'https://frame.example'
    });
    const failed = expect(next).rejects.toThrow(/timeout|did not|time/i);
    await vi.advanceTimersByTimeAsync(1_500);
    await failed;
    iwpc.dispose();
  });

  it('sandboxed and origin together are refused', async () => {
    const iwpc = createIwpc(window);
    const target = {
      postMessage: () => {},
      closed: false
    } as unknown as Window;
    await expect(
      iwpc.attach(target, {
        remote: childApi,
        sandboxed: true,
        origin: 'https://frame.example'
      })
    ).rejects.toBeInstanceOf(TypeError);
    iwpc.dispose();
  });
});

describe('createIwpc and the page lifecycle', () => {
  it('pagehide with persisted suspends, pageshow resumes, a plain pagehide disposes', async () => {
    const { host, window } = fakeWindow();
    const iwpc = createIwpc(window);
    const other = createIwpc(fakeWindow('https://other.example').window, {
      serve: implement(parentApi, { add: ({ a, b }) => a + b })
    });
    const { createMemoryTransportPair } = await import('./transport');
    const [up, down] = createMemoryTransportPair();
    const childSide = iwpc.connect(up, { remote: parentApi, role: 'child' });
    void other.connect(down, { remote: childApi, role: 'parent' });
    await settle();
    const peer = await childSide;
    const states: string[] = [];
    peer.onStateChange((s, r) =>
      states.push(r === undefined ? s : `${s}:${r}`)
    );

    host.dispatch('pagehide', { persisted: true });
    await flush(10);
    // Suspended: the session ended. A transport given to connect() carries
    // one session, so ending it closes this peer for good (a window's peer
    // waits for `pageshow`, as above), without a `reconnecting` it would
    // never leave (#82, finding 12).
    expect(states).toEqual(['closed:transportClosed']);
    // Not disposed: the instance still works.
    const bus = iwpc.bus('lifecycle', defineContract({ hi: {} }));
    host.dispatch('pageshow', { persisted: true });
    await settle();
    bus.emit.hi();

    host.dispatch('pagehide', { persisted: false });
    expect(() => iwpc.bus('x', defineContract({ hi: {} }))).toThrow();
    other.dispose();
  });
});

describe('bus and the back/forward cache', () => {
  it('a suspended bus receives nothing; after resume it receives again', async () => {
    vi.useRealTimers();
    const name = crypto.randomUUID();
    const contract = defineContract({
      n: { params: v.object({ n: v.number() }) }
    });
    const a = createBus(name, contract);
    const b = createBus(name, contract);
    const seen: number[] = [];
    b.on.n(({ n }) => seen.push(n));
    b.suspend();
    a.emit.n({ n: 1 });
    b.emit.n({ n: 99 }); // dropped: the page is leaving
    await new Promise((r) => setTimeout(r, 30));
    b.resume();
    a.emit.n({ n: 2 });
    await new Promise((r) => setTimeout(r, 30));
    expect(seen).toEqual([2]);
    a.close();
    b.close();
  });
});

describe('connect(): one transport, one session (#82, finding 12)', () => {
  /** `down`, except that it can stop delivering (a page that hangs). */
  const mutable = (inner: Transport) => {
    let muted = false;
    const transport: Transport = {
      send: (m, t) => inner.send(m, t),
      onMessage: (listener) =>
        inner.onMessage((data) => {
          if (!muted) listener(data);
        }),
      onClose: (listener) => inner.onClose(listener),
      close: () => inner.close(),
      get closed() {
        return inner.closed;
      }
    };
    return { transport, mute: () => (muted = true) };
  };

  const pair = async (heartbeat?: { interval: number; timeout: number }) => {
    const { createMemoryTransportPair } = await import('./transport');
    const [up, down] = createMemoryTransportPair();
    const gate = mutable(down);
    const a = createIwpc(fakeWindow().window);
    const b = createIwpc(fakeWindow('https://other.example').window, {
      serve: implement(parentApi, { add: ({ a: x, b: y }) => x + y })
    });
    const child = a.connect(up, {
      remote: parentApi,
      role: 'child',
      heartbeat
    });
    const parent = b.connect(gate.transport, {
      remote: childApi,
      role: 'parent',
      heartbeat
    });
    await settle();
    const log = (peer: {
      onStateChange: Peer<ContractDefinition>['onStateChange'];
    }): string[] => {
      const states: string[] = [];
      peer.onStateChange((s, r) =>
        states.push(r === undefined ? s : `${s}:${r}`)
      );
      return states;
    };
    return {
      a,
      b,
      mute: gate.mute,
      child: await child,
      parent: await parent,
      log
    };
  };

  it('an already closed transport is refused at once', async () => {
    const { createMemoryTransportPair } = await import('./transport');
    const [up] = createMemoryTransportPair();
    up.close();
    const iwpc = createIwpc(fakeWindow().window);
    await expect(
      iwpc.connect(up, { remote: parentApi, role: 'child' })
    ).rejects.toBeInstanceOf(IwpcHandshakeError);
    iwpc.dispose();
  });

  it('the other side closes: closed, never reconnecting', async () => {
    const p = await pair();
    const parentStates = p.log(p.parent);
    p.child.close();
    await settle();
    // `bye` or `transportClosed`, whichever arrives first: a memory pair
    // reports the close before it delivers the goodbye.
    expect(parentStates).toHaveLength(1);
    expect(parentStates[0]).toMatch(/^closed:(bye|transportClosed)$/);
    p.a.dispose();
    p.b.dispose();
  });

  it('a heartbeat that goes unanswered: closed, never reconnecting', async () => {
    const p = await pair({ interval: 100, timeout: 300 });
    const childStates = p.log(p.child);
    p.mute();
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(childStates).toEqual(['closed:transportClosed']);
    p.a.dispose();
    p.b.dispose();
  });
});

describe('options are checked before anything opens, and refused through the promise (#82, finding 17)', () => {
  const opener = () => {
    const opened: unknown[] = [];
    const { window: host } = fakeWindow();
    (host as unknown as { open: unknown }).open = (...args: unknown[]) => {
      opened.push(args);
      return null;
    };
    return { host, opened };
  };

  it.each([
    [
      'a heartbeat timeout not above its interval',
      { heartbeat: { interval: 1_000, timeout: 500 } },
      RangeError
    ],
    ['a NaN timeout', { timeout: Number.NaN }, RangeError],
    ['a zero handshake timeout', { handshakeTimeout: 0 }, RangeError],
    [
      'a noopener child on another origin',
      { noopener: true, url: 'https://other.example/child' },
      TypeError
    ],
    [
      'a noopener child with another origin',
      { noopener: true, origin: 'https://other.example' },
      TypeError
    ]
  ] as const)('open(): %s', async (_, given, error) => {
    const { host, opened } = opener();
    const iwpc = createIwpc(host);
    const { url, ...rest } = given as { url?: string };
    await expect(
      iwpc.open(url ?? '/child', { remote: childApi, ...rest })
    ).rejects.toBeInstanceOf(error);
    expect(opened).toEqual([]);
    iwpc.dispose();
  });

  it('attach(), connect() and parent(): a bad duration is a rejection, and the window stays free', async () => {
    const iwpc = createIwpc(window);
    const target = {
      postMessage: () => {},
      closed: false
    } as unknown as Window;
    await expect(
      iwpc.attach(target, { remote: childApi, timeout: -1 })
    ).rejects.toBeInstanceOf(RangeError);
    const { createMemoryTransportPair } = await import('./transport');
    const [up] = createMemoryTransportPair();
    await expect(
      iwpc.connect(up, {
        remote: parentApi,
        role: 'child',
        handshakeTimeout: Number.NaN
      })
    ).rejects.toBeInstanceOf(RangeError);
    await expect(
      iwpc.parent({ remote: parentApi, heartbeat: { interval: 0, timeout: 1 } })
    ).rejects.toBeInstanceOf(RangeError);
    // Not taken by the refused attach().
    const next = iwpc.attach(target, {
      remote: childApi,
      origin: 'https://frame.example'
    });
    iwpc.dispose();
    await expect(next).rejects.toBeInstanceOf(Error);
  });

  it('createIwpc() refuses a bad default duration; a call refuses a bad timeout', async () => {
    expect(() => createIwpc(window, { timeout: Number.NaN })).toThrow(
      RangeError
    );
    const p = setup(() => new Promise<number>(() => {}));
    await settle();
    await expect(
      p.toParent.call.add({ a: 1, b: 2 }, { timeout: Number.NaN })
    ).rejects.toBeInstanceOf(RangeError);
    await expect(p.toParent.call.add({ a: 1, b: 2 })).resolves.toBe(3);
  });
});
