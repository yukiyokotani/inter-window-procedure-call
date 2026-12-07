import * as v from 'valibot';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { defineContract, implement } from '../contract';
import type { ContractDefinition, Implementation } from '../contract';
import { IwpcHandshakeError } from '../errors';
import { createPeer } from '../peer';
import type { PeerHandle } from '../peer';
import { flush } from '../test-helpers/scripted';
import {
  CONNECT_KEY,
  OPAQUE_ORIGIN,
  checkOrigin,
  childWindowHandshake,
  parentWindowHandshake,
  wrapConnect
} from './window';
import type { HandshakeWindow, TargetWindow } from './window';

/**
 * Fake windows for the window handshake. As in a browser, the parent holds
 * a proxy of the child (`childRef`) and the child a proxy of its opener
 * (`openerRef`); a message the parent posts through `childRef` arrives at
 * the child with `source === openerRef`, and the other way round. A post is
 * dropped when its `targetOrigin` is neither `'*'` nor the receiver's origin. Delivery is
 * a macrotask, as for `postMessage`.
 */
class Host implements HandshakeWindow {
  readonly #listeners = new Set<(event: MessageEvent) => void>();
  constructor(readonly origin: string) {}
  addEventListener(_type: 'message', listener: (event: MessageEvent) => void) {
    this.#listeners.add(listener);
  }
  removeEventListener(
    _type: 'message',
    listener: (event: MessageEvent) => void
  ) {
    this.#listeners.delete(listener);
  }
  get listenerCount() {
    return this.#listeners.size;
  }
  dispatch(event: Partial<MessageEvent>) {
    for (const listener of [...this.#listeners])
      listener(event as MessageEvent);
  }
}

interface Posted {
  readonly data: unknown;
  readonly ports: readonly MessagePort[];
}

function ref(
  receiver: Host,
  sender: { origin: string; source: () => unknown },
  log: Posted[]
): TargetWindow {
  return {
    postMessage(data, options) {
      const ports = (options.transfer ?? []) as MessagePort[];
      log.push({ data, ports });
      if (
        options.targetOrigin !== '*' &&
        options.targetOrigin !== receiver.origin
      )
        return;
      setTimeout(() =>
        receiver.dispatch({
          data,
          origin: sender.origin,
          source: sender.source() as MessageEventSource,
          ports
        })
      );
    }
  };
}

function windows(
  parentOrigin = 'https://parent.test',
  childOrigin = 'https://child.test'
) {
  const parentHost = new Host(parentOrigin);
  const childHost = new Host(childOrigin);
  const toChild: Posted[] = [];
  const toParent: Posted[] = [];
  // eslint-disable-next-line prefer-const
  let childRef: TargetWindow;
  // eslint-disable-next-line prefer-const
  let openerRef: TargetWindow;
  childRef = ref(
    childHost,
    { origin: parentOrigin, source: () => openerRef },
    toChild
  );
  openerRef = ref(
    parentHost,
    { origin: childOrigin, source: () => childRef },
    toParent
  );
  return { parentHost, childHost, childRef, openerRef, toChild, toParent };
}

const api = defineContract({
  echo: { params: v.object({ s: v.string() }), result: v.string() }
});
const serve = implement(api, {
  echo: ({ s }) => s
}) as unknown as Implementation<ContractDefinition>;

const common = {
  remote: api,
  serve,
  timeout: 1_000,
  handshakeTimeout: 2_000,
  connectRetryInterval: 100
};

const handles: PeerHandle<ContractDefinition>[] = [];
function peer(config: Parameters<typeof createPeer>[0]) {
  const handle = createPeer(config);
  handles.push(handle);
  return handle;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  for (const h of handles.splice(0)) h.close();
  vi.useRealTimers();
});

function connectPair(w = windows()) {
  const parent = peer({
    ...common,
    role: 'parent',
    handshake: parentWindowHandshake(
      w.parentHost,
      w.childRef,
      'https://child.test'
    )
  });
  const child = peer({
    ...common,
    role: 'child',
    handshake: childWindowHandshake(
      w.childHost,
      w.openerRef,
      'https://parent.test'
    )
  });
  return { w, parent, child };
}

/** The `$/connect` inside a child's post (finding 7 wraps it). */
const connectOf = (data: unknown): unknown =>
  (data as Record<string, unknown> | undefined)?.[CONNECT_KEY];

describe('window handshake', () => {
  it('connects over a new MessageChannel and calls both ways', async () => {
    const { w, parent, child } = connectPair();
    await vi.advanceTimersByTimeAsync(10);
    expect(parent.peer.state).toBe('connected');
    expect(child.peer.state).toBe('connected');
    // The child posted $/connect with an explicit targetOrigin; the parent
    // answered with one port.
    expect(connectOf(w.toParent[0]?.data)).toMatchObject({
      method: '$/connect',
      id: expect.stringMatching(/:c1$/)
    });
    expect(w.toChild).toHaveLength(1);
    expect(w.toChild[0]?.ports).toHaveLength(1);
    vi.useRealTimers(); // MessagePort delivery is a real macrotask
    const remote = parent.peer as unknown as {
      call: { echo: (p: { s: string }) => Promise<string> };
    };
    await expect(remote.call.echo({ s: 'over the port' })).resolves.toBe(
      'over the port'
    );
  });

  it('ignores $/connect from another origin', async () => {
    const w = windows('https://parent.test', 'https://evil.test');
    const parent = peer({
      ...common,
      role: 'parent',
      handshake: parentWindowHandshake(
        w.parentHost,
        w.childRef,
        'https://child.test'
      )
    });
    peer({
      ...common,
      role: 'child',
      handshake: childWindowHandshake(
        w.childHost,
        w.openerRef,
        'https://parent.test'
      )
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(w.toParent.length).toBeGreaterThan(1); // retried, never answered
    expect(w.toChild).toEqual([]);
    expect(parent.peer.state).toBe('connecting');
  });

  it('ignores $/connect from a window it did not open', async () => {
    const w = windows();
    const parent = peer({
      ...common,
      role: 'parent',
      handshake: parentWindowHandshake(
        w.parentHost,
        w.childRef,
        'https://child.test'
      )
    });
    // Same origin as the child, but `event.source` is some other window.
    w.parentHost.dispatch({
      data: {
        jsonrpc: '2.0',
        id: 'x:1',
        method: '$/connect',
        params: { protocol: 1, epoch: 'x' }
      },
      origin: 'https://child.test',
      source: {} as MessageEventSource,
      ports: []
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(w.toChild).toEqual([]);
    expect(parent.peer.state).toBe('connecting');
  });

  it('the child ignores a result from the wrong window or origin', async () => {
    const w = windows();
    const child = peer({
      ...common,
      role: 'child',
      handshake: childWindowHandshake(
        w.childHost,
        w.openerRef,
        'https://parent.test'
      )
    });
    await vi.advanceTimersByTimeAsync(0);
    const id = (w.toParent[0]?.data as { id: string } | undefined)?.id ?? '';
    const result = { jsonrpc: '2.0', id, result: { protocol: 1, epoch: 'P' } };
    const { port1 } = new MessageChannel();
    w.childHost.dispatch({
      data: result,
      origin: 'https://evil.test',
      source: w.childRef as unknown as MessageEventSource,
      ports: [port1]
    });
    w.childHost.dispatch({
      data: result,
      origin: 'https://parent.test',
      source: {} as MessageEventSource,
      ports: [port1]
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(child.peer.state).toBe('connecting');
    port1.close();
  });

  it('retries the same $/connect id until the parent listens (R3)', async () => {
    const w = windows();
    const child = peer({
      ...common,
      role: 'child',
      handshake: childWindowHandshake(
        w.childHost,
        w.openerRef,
        'https://parent.test'
      )
    });
    await vi.advanceTimersByTimeAsync(750);
    // 0, 100, 300, 700 ms: each wait twice the one before (#82, finding 9).
    expect(w.toParent.length).toBe(4);
    const ids = new Set(
      w.toParent.map((p) => (connectOf(p.data) as { id: string }).id)
    );
    expect(ids.size).toBe(1);
    // The parent attaches late (an iframe that loaded first).
    peer({
      ...common,
      role: 'parent',
      handshake: parentWindowHandshake(
        w.parentHost,
        w.childRef,
        'https://child.test'
      )
    });
    // Found by the next repost (at 1,500 ms).
    await vi.advanceTimersByTimeAsync(800);
    expect(child.peer.state).toBe('connected');
  });

  it('answers a duplicate $/connect once: one MessageChannel per accepted id', async () => {
    const w = windows();
    const parent = peer({
      ...common,
      role: 'parent',
      handshake: parentWindowHandshake(
        w.parentHost,
        w.childRef,
        'https://child.test'
      )
    });
    const connect = {
      jsonrpc: '2.0',
      id: 'c:1',
      method: '$/connect',
      params: { protocol: 1, epoch: 'c' }
    };
    for (let i = 0; i < 3; i++) {
      w.parentHost.dispatch({
        data: wrapConnect(connect, 'secret'),
        origin: 'https://child.test',
        source: w.childRef as unknown as MessageEventSource,
        ports: []
      });
    }
    await flush();
    // No child took the port, so no $/ready: the parent waits (R20).
    expect(parent.peer.state).toBe('connecting');
    expect(w.toChild).toHaveLength(1);
  });

  it('heals when the previous page’s late $/connect is accepted after the new page connected (R7)', async () => {
    const w = windows();
    const parent = peer({
      ...common,
      role: 'parent',
      handshake: parentWindowHandshake(
        w.parentHost,
        w.childRef,
        'https://child.test'
      )
    });
    // Page 1's $/connect, held back by the test, arrives after page 2 connected.
    const late = {
      jsonrpc: '2.0',
      id: 'page1:1',
      method: '$/connect',
      params: { protocol: 1, epoch: 'page1' }
    };
    const page2 = peer({
      ...common,
      role: 'child',
      handshake: childWindowHandshake(
        w.childHost,
        w.openerRef,
        'https://parent.test'
      )
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(page2.peer.state).toBe('connected');
    w.parentHost.dispatch({
      data: wrapConnect(late, 'page1-secret'),
      origin: 'https://child.test',
      source: w.childRef as unknown as MessageEventSource,
      ports: []
    });
    await vi.advanceTimersByTimeAsync(1);
    // Page 2 saw a result that is not for its attempt: it starts a new one.
    expect(['reconnecting', 'connected']).toContain(page2.peer.state);
    await vi.advanceTimersByTimeAsync(20);
    expect(page2.peer.state).toBe('connected');
    expect(parent.peer.state).toBe('connected');
    const attempts = new Set(
      w.toParent
        .map((p) => (connectOf(p.data) as { id: string }).id)
        .filter((id) => !id.startsWith('page1'))
    );
    expect(attempts.size).toBe(2); // a second attempt with a new id
  });

  it('the parent times out when the child never connects (R4)', async () => {
    const w = windows();
    const parent = peer({
      ...common,
      role: 'parent',
      handshake: parentWindowHandshake(
        w.parentHost,
        w.childRef,
        'https://child.test'
      )
    });
    const rejected = expect(parent.ready).rejects.toBeInstanceOf(
      IwpcHandshakeError
    );
    await vi.advanceTimersByTimeAsync(2_000);
    await rejected;
    expect(parent.peer.state).toBe('closed');
    expect(w.parentHost.listenerCount).toBe(0); // stopped listening
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores traffic that is not JSON-RPC without reporting it', async () => {
    const w = windows();
    const errors: unknown[] = [];
    peer({
      ...common,
      role: 'parent',
      handshake: parentWindowHandshake(
        w.parentHost,
        w.childRef,
        'https://child.test'
      ),
      onProtocolError: (e) => errors.push(e)
    });
    for (const data of [
      'hello',
      { type: 'other-lib' },
      null,
      // Not wrapped: not from an iwpc child page.
      { jsonrpc: '2.0', id: 2, method: '$/connect' },
      wrapConnect({ jsonrpc: '2.0', id: 1, method: 'x' }, 'secret')
    ]) {
      w.parentHost.dispatch({
        data,
        origin: 'https://child.test',
        source: w.childRef as unknown as MessageEventSource,
        ports: []
      });
    }
    await flush();
    // Only the JSON-RPC message reached the peer (and is not a $/connect).
    expect(errors).toHaveLength(1);
  });
});

describe('sandboxed frame (opaque origin)', () => {
  const pair = (childOrigin: string) => {
    const w = windows('https://parent.test', childOrigin);
    const parent = peer({
      ...common,
      role: 'parent',
      pin: true,
      handshake: parentWindowHandshake(w.parentHost, w.childRef, OPAQUE_ORIGIN)
    });
    const child = peer({
      ...common,
      role: 'child',
      handshake: childWindowHandshake(
        w.childHost,
        w.openerRef,
        'https://parent.test'
      )
    });
    return { w, parent, child };
  };

  it("accepts the frame with origin 'null' and answers with targetOrigin '*'", async () => {
    const { w, parent, child } = pair('null');
    await vi.advanceTimersByTimeAsync(10);
    expect(parent.peer.state).toBe('connected');
    expect(child.peer.state).toBe('connected');
    expect(w.toChild).toHaveLength(1);
  });

  it('ignores the same frame when its origin is not opaque', async () => {
    const { w, parent } = pair('https://child.test');
    await vi.advanceTimersByTimeAsync(500);
    expect(w.toChild).toEqual([]);
    expect(parent.peer.state).toBe('connecting');
  });
});

describe('checkOrigin', () => {
  it('normalizes exact origins and refuses wildcards and opaque origins', () => {
    expect(checkOrigin('https://example.com/')).toBe('https://example.com');
    expect(checkOrigin('http://localhost:5173/path?q')).toBe(
      'http://localhost:5173'
    );
    for (const bad of ['*', 'null', '', 'not a url', 'data:text/plain,x']) {
      expect(() => checkOrigin(bad)).toThrow(TypeError);
    }
  });
});

describe('#82 finding 7: the session belongs to the page that asked for it', () => {
  /** A parent handshake fed by hand; returns the port posted with each result. */
  function parentSide(origin: string) {
    const host = new Host('https://parent.test');
    const ports: MessagePort[] = [];
    const delivered: unknown[] = [];
    const childWindow: TargetWindow = {
      postMessage(_data, options) {
        for (const p of (options.transfer ?? []) as MessagePort[])
          ports.push(p);
      }
    };
    const handshake = parentWindowHandshake(host, childWindow, origin);
    handshake.start((data) => delivered.push(data));
    const send = (data: unknown) =>
      host.dispatch({
        data,
        origin: origin === OPAQUE_ORIGIN ? 'null' : origin,
        source: childWindow as unknown as MessageEventSource,
        ports: []
      });
    const accept = (id: string) => {
      const session = handshake.createSession?.(id);
      if (session === undefined) throw new Error('no session');
      handshake.post({ jsonrpc: '2.0', id, result: {} } as never, session);
      const port = ports.at(-1);
      if (port === undefined) throw new Error('no port');
      return { session, port };
    };
    return { send, accept, delivered, handshake };
  }
  const connect = (id: string) => ({
    jsonrpc: '2.0',
    id,
    method: '$/connect',
    params: { protocol: 1, epoch: id.split(':')[0] }
  });
  const tick = () => new Promise((r) => setTimeout(r, 20));

  beforeEach(() => vi.useRealTimers());

  it('a page holding the port without the secret gets nothing and the session closes', async () => {
    const p = parentSide('https://child.test');
    p.send(wrapConnect(connect('e1:c1'), 'page-1-secret'));
    expect(p.delivered).toHaveLength(1);
    const { session, port } = p.accept('e1:c1');
    // The window now shows page 2, which got the port with the result.
    const got: unknown[] = [];
    port.onmessage = (event) => got.push(event.data);
    session.send({ jsonrpc: '2.0', method: 'secretData' });
    await tick();
    expect(got).toEqual([]);
    port.postMessage({ 'iwpc:proof': 'a guess' });
    await tick();
    expect(session.closed).toBe(true);
    expect(got).toEqual([]);
    port.close();
  });

  it('the page that asked proves its secret, then the queued messages flow', async () => {
    const p = parentSide('https://child.test');
    p.send(wrapConnect(connect('e1:c1'), 'page-1-secret'));
    const { session, port } = p.accept('e1:c1');
    const got: unknown[] = [];
    const received: unknown[] = [];
    port.onmessage = (event) => got.push(event.data);
    session.onMessage((data) => received.push(data));
    session.send({ jsonrpc: '2.0', method: 'first' });
    port.postMessage({ 'iwpc:proof': 'page-1-secret' });
    port.postMessage({ jsonrpc: '2.0', method: 'fromChild' });
    await tick();
    expect(got).toEqual([{ jsonrpc: '2.0', method: 'first' }]);
    expect(received).toEqual([{ jsonrpc: '2.0', method: 'fromChild' }]);
    expect(session.closed).toBe(false);
    session.close();
    port.close();
  });

  it('a pinned (sandboxed) parent ignores another page that reuses the first epoch', () => {
    const p = parentSide(OPAQUE_ORIGIN);
    p.send(wrapConnect(connect('e1:c1'), 'page-1-secret'));
    const { session, port } = p.accept('e1:c1');
    // Page 2 learned `e1` from the result's id and forges a $/connect.
    p.send(wrapConnect(connect('e1:c2'), 'page-2-secret'));
    expect(p.delivered).toHaveLength(1);
    // Page 1 itself may reconnect.
    p.send(wrapConnect(connect('e1:c3'), 'page-1-secret'));
    expect(p.delivered).toHaveLength(2);
    session.close();
    port.close();
    p.handshake.close();
  });
});
