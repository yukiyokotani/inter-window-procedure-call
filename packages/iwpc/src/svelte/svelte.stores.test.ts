import * as store from 'svelte/store';
import { derived, get, writable } from 'svelte/store';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  busStore,
  childrenStore,
  closeGuardStore,
  iwpcStore,
  onBus,
  parentStore,
  peerStateStore,
  windowTreeStore
} from '.';
import { implement } from '../contract';
import { createIwpc } from '../iwpc';
import type { Iwpc } from '../iwpc';
import type { Peer } from '../peer';
import {
  childApi,
  events,
  fakePeer,
  fakeTree,
  isDisposed,
  openNoopenerParent,
  parentApi,
  pendingParent,
  reloadablePeer,
  tick,
  trackChannels
} from '../test-helpers/binding';
import { createMemoryTransportPair } from '../transport';

/**
 * The stores, used through the store contract only (`subscribe`, and
 * `get` / `derived` / `writable` of `svelte/store`). Runs in two projects
 * (vitest.config.ts): on the `svelte/store` of Svelte 5 and of Svelte 4.
 * With compiled components: svelte.client.test.ts.
 */
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('runs against the Svelte major the project names', () => {
  // `fromStore` came with Svelte 5.
  expect('fromStore' in store ? '5' : '4').toBe(
    process.env['IWPC_SVELTE_MAJOR']
  );
});

/** Subscribes like a component does; `values` is everything the store emitted. */
function watch<T>(readable: store.Readable<T>): {
  readonly values: T[];
  readonly current: () => T;
  readonly stop: () => void;
} {
  const values: T[] = [];
  const stop = readable.subscribe((value) => values.push(value));
  return { values, current: () => values.at(-1) as T, stop };
}

describe('iwpcStore', () => {
  it('creates nothing until subscribed; the instance lives while subscribed', async () => {
    const added = vi.spyOn(window, 'addEventListener');
    const removed = vi.spyOn(window, 'removeEventListener');
    const iwpc = iwpcStore();
    expect(added).not.toHaveBeenCalledWith('pagehide', expect.any(Function));

    const first = watch(iwpc);
    // The first render sees null, as a server render does.
    expect(first.values).toEqual([null]);
    await tick();
    const instance = first.current() as Iwpc;
    expect(instance).not.toBeNull();
    expect(isDisposed(instance)).toBe(false);

    // A second subscriber shares the instance and gets it at once.
    const second = watch(iwpc);
    expect(second.values).toEqual([instance]);
    first.stop();
    expect(isDisposed(instance)).toBe(false);
    second.stop();
    expect(isDisposed(instance)).toBe(true);
    expect(removed).toHaveBeenCalledWith('pagehide', expect.any(Function));
  });

  it('subscribing again makes a new instance and the old one stays disposed', async () => {
    const iwpc = iwpcStore();
    const first = watch(iwpc);
    await tick();
    const a = first.current() as Iwpc;
    first.stop();
    const second = watch(iwpc);
    expect(second.values).toEqual([null]);
    await tick();
    const b = second.current() as Iwpc;
    expect(b).not.toBe(a);
    expect(isDisposed(a)).toBe(true);
    expect(isDisposed(b)).toBe(false);
    second.stop();
    expect(isDisposed(b)).toBe(true);
  });

  it('a subscriber that leaves at once (`get`) creates nothing', async () => {
    const added = vi.spyOn(window, 'addEventListener');
    const iwpc = iwpcStore();
    expect(get(iwpc)).toBeNull();
    await tick();
    expect(added).not.toHaveBeenCalledWith('pagehide', expect.any(Function));
  });

  it('serves the contract it was given', async () => {
    const [a, b] = createMemoryTransportPair();
    const iwpc = watch(
      iwpcStore({ serve: implement(childApi, { echo: ({ text }) => text }) })
    );
    await tick();
    const other = createIwpc(window);
    const mine = (iwpc.current() as Iwpc).connect(a, {
      remote: parentApi,
      role: 'child'
    });
    const theirs = other.connect(b, { remote: childApi, role: 'parent' });
    const [, peer] = await Promise.all([mine, theirs]);
    await expect(peer.call.echo({ text: 'x' })).resolves.toBe('x');
    iwpc.stop();
    other.dispose();
  });

  it('works with `derived`', async () => {
    const ready = watch(derived(iwpcStore(), ($iwpc) => $iwpc !== null));
    expect(ready.values).toEqual([false]);
    await tick();
    expect(ready.values).toEqual([false, true]);
    ready.stop();
  });

  it('with no `window` (a server render) it stays null', async () => {
    const host = window;
    vi.stubGlobal('window', undefined);
    const withHost = watch(iwpcStore({ host }));
    const iwpc = watch(iwpcStore());
    const parent = watch(parentStore(iwpcStore(), { remote: parentApi }));
    const bus = watch(busStore(iwpcStore(), 'ssr', events));
    const fake = fakePeer('connected');
    const state = watch(peerStateStore(fake.peer));
    await tick();
    expect(iwpc.values).toEqual([null]);
    // Not with an explicit host either.
    expect(withHost.values).toEqual([null]);
    withHost.stop();
    expect(parent.values).toEqual([
      { peer: null, state: 'connecting', error: null }
    ]);
    expect(bus.values).toEqual([null]);
    expect(state.values).toEqual([undefined]);
    expect(fake.listeners.size).toBe(0);
    for (const watched of [iwpc, parent, bus, state]) watched.stop();
  });
});

describe('peerStateStore', () => {
  it('is undefined without a peer and follows a store of one', () => {
    const fake = fakePeer('connecting');
    const peer = writable<typeof fake.peer | null>(null);
    const state = watch(peerStateStore(peer));
    expect(state.current()).toBeUndefined();
    peer.set(fake.peer);
    expect(state.current()).toBe('connecting');
    fake.set('connected');
    fake.set('reconnecting');
    expect(state.values).toEqual([
      undefined,
      'connecting',
      'connected',
      'reconnecting'
    ]);
    // One subscription per peer object.
    expect(fake.listeners.size).toBe(1);
    peer.set(null);
    expect(state.current()).toBeUndefined();
    expect(fake.listeners.size).toBe(0);
    state.stop();
  });

  it('accepts a peer itself, and unsubscribes with its last subscriber', () => {
    const fake = fakePeer('connected');
    const store = peerStateStore(fake.peer);
    expect(fake.listeners.size).toBe(0);
    const state = watch(store);
    expect(state.current()).toBe('connected');
    expect(fake.listeners.size).toBe(1);
    state.stop();
    expect(fake.listeners.size).toBe(0);
    fake.set('closed');
    expect(state.values).toEqual(['connected']);
    // A later subscriber starts from the peer's state then.
    expect(get(store)).toBe('closed');
  });

  it('follows a real peer across a reload of the other window', async () => {
    const { peer, pair } = await reloadablePeer();
    const state = watch(peerStateStore(peer));
    expect(state.values).toEqual(['connected']);
    pair.reload();
    await vi.waitFor(() =>
      expect(state.values).toEqual(['connected', 'reconnecting', 'connected'])
    );
    state.stop();
    pair.parent.close();
    pair.child.close();
  });
});

describe('parentStore', () => {
  it('connects to the parent, follows its state, and ends with the instance', async () => {
    const { parentIwpc, host, child: childPeer } = openNoopenerParent();
    const iwpc = iwpcStore({
      host,
      serve: implement(childApi, { echo: ({ text }) => text })
    });
    // Subscribing to the parent store alone keeps the instance alive.
    const parent = watch(parentStore(iwpc, { remote: parentApi }));
    expect(parent.current()).toEqual({
      peer: null,
      state: 'connecting',
      error: null
    });
    await vi.waitFor(() => expect(parent.current().state).toBe('connected'), {
      timeout: 3000
    });
    const peer = parent.current().peer as Peer<typeof parentApi>;
    await expect(peer.call.hello()).resolves.toBe('hi');
    expect(parent.current().error).toBeNull();
    const child = await childPeer;
    await expect(child.call.echo({ text: 'ping' })).resolves.toBe('ping');

    parent.stop();
    await vi.waitFor(() => expect(child.state).not.toBe('connected'));
    parentIwpc.dispose();
  });

  it('reports a handshake failure as `error`', async () => {
    // happy-dom: no opener, no parent frame, no channel in the URL.
    const parent = watch(parentStore(iwpcStore(), { remote: parentApi }));
    await vi.waitFor(() => expect(parent.current().error).not.toBeNull());
    expect(parent.current()).toMatchObject({
      peer: null,
      state: 'closed',
      error: { name: 'IwpcHandshakeError' }
    });
    parent.stop();
  });

  it('the connection outlives the parent store while the instance has a subscriber', async () => {
    const { parentIwpc, host, child: childPeer } = openNoopenerParent();
    const iwpc = iwpcStore({ host });
    const root = watch(iwpc);
    const store = parentStore(iwpc, { remote: parentApi });
    const parent = watch(store);
    await vi.waitFor(() => expect(parent.current().state).toBe('connected'), {
      timeout: 3000
    });
    const child = await childPeer;
    const peer = parent.current().peer;
    parent.stop();
    await tick(30);
    expect(child.state).toBe('connected');
    // A new subscriber finds the same peer, still connected, with no
    // 'connecting' in between.
    const again = watch(store);
    await tick();
    expect(again.values.map((value) => value.state)).not.toContain(
      'connecting'
    );
    expect(again.current().peer).toBe(peer);
    again.stop();
    root.stop();
    await vi.waitFor(() => expect(child.state).not.toBe('connected'));
    parentIwpc.dispose();
  });
});

describe('parentStore and what happens while nobody is subscribed', () => {
  // Review of #80.
  it('a later subscriber sees the state the peer has then, not the one it had', async () => {
    const pending = pendingParent();
    const store = parentStore(pending.iwpc, { remote: parentApi });
    const first = watch(store);
    const fake = fakePeer('connected');
    pending.calls[0]?.resolve(fake.peer);
    await tick();
    expect(first.current()).toMatchObject({
      peer: fake.peer,
      state: 'connected'
    });
    first.stop();

    // The peer changes while the store has no subscriber.
    fake.set('reconnecting');
    expect(get(store)).toEqual({
      peer: fake.peer,
      state: 'reconnecting',
      error: null
    });
    fake.set('closed');
    // A subscriber starts a new connection: it sees 'connecting', not the
    // closed peer (#82).
    const second = watch(store);
    expect(second.values).toEqual([
      { peer: null, state: 'connecting', error: null }
    ]);
    const next = fakePeer('connected');
    pending.calls.at(-1)?.resolve(next.peer);
    await tick();
    expect(second.current()).toEqual({
      peer: next.peer,
      state: 'connected',
      error: null
    });
    second.stop();
    expect(fake.listeners.size).toBe(0);
    expect(next.listeners.size).toBe(0);
  });

  // #82: the parent page reloaded or went away.
  it('connects anew when the peer closes for a reason other than dispose', async () => {
    const pending = pendingParent();
    const store = parentStore(pending.iwpc, { remote: parentApi });
    const seen = watch(store);
    const first = fakePeer('connected');
    pending.calls[0]?.resolve(first.peer);
    await tick();
    first.set('closed', 'bye');
    expect(seen.current()).toEqual({
      peer: null,
      state: 'connecting',
      error: null
    });
    expect(pending.calls).toHaveLength(2);
    const second = fakePeer('connected');
    pending.calls[1]?.resolve(second.peer);
    await tick();
    expect(seen.current()).toEqual({
      peer: second.peer,
      state: 'connected',
      error: null
    });
    // Its own dispose does not connect anew.
    second.set('closed', 'disposed');
    expect(seen.current()).toMatchObject({
      peer: second.peer,
      state: 'closed'
    });
    expect(pending.calls).toHaveLength(2);
    seen.stop();
  });

  it('a subscriber that leaves when it sees the peer leaves no listener on it', async () => {
    const pending = pendingParent();
    const store = parentStore(pending.iwpc, { remote: parentApi });
    const off = store.subscribe((connection) => {
      if (connection.peer !== null) off();
    });
    const fake = fakePeer('connected');
    pending.calls[0]?.resolve(fake.peer);
    await tick();
    expect(fake.listeners.size).toBe(0);
    const again = watch(store);
    pending.calls.at(-1)?.resolve(fake.peer);
    await tick();
    expect(fake.listeners.size).toBe(1);
    again.stop();
    expect(fake.listeners.size).toBe(0);
  });

  it('unsubscribing while parent() is pending leaves nothing on the peer that arrives later', async () => {
    const pending = pendingParent();
    const parent = watch(parentStore(pending.iwpc, { remote: parentApi }));
    expect(pending.calls).toHaveLength(1);
    parent.stop();
    const fake = fakePeer('connected');
    pending.calls[0]?.resolve(fake.peer);
    await tick();
    expect(fake.listeners.size).toBe(0);
    expect(parent.values).toEqual([
      { peer: null, state: 'connecting', error: null }
    ]);
  });

  it('swapping the instance ignores the answer of the previous one', async () => {
    const a = pendingParent();
    const b = pendingParent();
    const iwpc = writable<Iwpc | null>(a.iwpc);
    const parent = watch(parentStore(iwpc, { remote: parentApi }));
    iwpc.set(b.iwpc);
    const stale = fakePeer('connected');
    a.calls[0]?.resolve(stale.peer);
    await tick();
    expect(stale.listeners.size).toBe(0);
    expect(parent.current()).toEqual({
      peer: null,
      state: 'connecting',
      error: null
    });

    const live = fakePeer('connected');
    b.calls[0]?.resolve(live.peer);
    await tick();
    expect(parent.current()).toMatchObject({
      peer: live.peer,
      state: 'connected'
    });
    live.set('reconnecting');
    expect(parent.current().state).toBe('reconnecting');
    parent.stop();
    expect(live.listeners.size).toBe(0);
  });
});

describe('busStore and onBus', () => {
  it('delivers emits from another window while subscribed', async () => {
    const received: number[] = [];
    const bus = busStore(iwpcStore(), 'svelte-test', events);
    const stop = onBus(bus, 'tick', ({ n }) => received.push(n));
    await tick();
    expect(get(bus)).not.toBeNull();
    const other = createIwpc(window);
    const sender = other.bus('svelte-test', events);
    await tick(20);
    sender.emit.tick({ n: 1 });
    await vi.waitFor(() => expect(received).toEqual([1]));
    stop();
    sender.emit.tick({ n: 2 });
    await tick(30);
    expect(received).toEqual([1]);
    other.dispose();
  });

  it('a name change opens the new bus before closing the old one', () => {
    const log: string[] = [];
    const iwpc = {
      bus: (busName: string) => {
        log.push(`open ${busName}`);
        return { name: busName, close: () => log.push(`close ${busName}`) };
      }
    } as unknown as Iwpc;
    const name = writable('a');
    const bus = watch(busStore(iwpc, name, events));
    name.set('b');
    expect(log).toEqual(['open a', 'open b', 'close a']);
    expect(
      bus.values.map((value) => (value as unknown as { name: string }).name)
    ).toEqual(['a', 'b']);
    bus.stop();
    expect(log).toEqual(['open a', 'open b', 'close a', 'close b']);
  });

  // #82 finding 26.
  it('a name change after the instance was disposed gives null and does not throw', () => {
    const iwpc = createIwpc(window);
    const name = writable('a');
    const bus = watch(busStore(iwpc, name, events));
    expect(bus.current()).not.toBeNull();
    iwpc.dispose();
    expect(() => name.set('b')).not.toThrow();
    expect(bus.current()).toBeNull();
    bus.stop();
    // Opened on a disposed instance from the start.
    expect(get(busStore(iwpc, 'c', events))).toBeNull();
  });

  // #82 finding 20(5): `iwpc.bus()` opens a channel of its own per call, so
  // two buses of one name in one window hear each other, against "a window
  // does not receive its own emits". The fix belongs in the core (one
  // channel per name per instance); when it lands this test passes and
  // `.fails` must go.
  it('an emit does not reach a listener of another store in the same window', async () => {
    const iwpc = createIwpc(window);
    const received: number[] = [];
    const a = watch(busStore(iwpc, 'svelte-same-window', events));
    const stop = onBus(
      busStore(iwpc, 'svelte-same-window', events),
      'tick',
      ({ n }) => received.push(n)
    );
    try {
      a.current()?.emit.tick({ n: 1 });
      await tick(30);
      expect(received).toEqual([]);
    } finally {
      a.stop();
      stop();
      iwpc.dispose();
    }
  });

  it('fast subscribe and unsubscribe leaks no BroadcastChannel', async () => {
    const channels = trackChannels();
    for (let i = 0; i < 20; i++) {
      const iwpc = iwpcStore();
      const bus = busStore(iwpc, 'svelte-leak', events);
      const stop = onBus(bus, 'tick', () => {});
      if (i % 2 === 0) {
        await tick();
        expect(channels.open).toBeGreaterThan(0);
      }
      stop();
    }
    await tick();
    expect(channels.open).toBe(0);
  });
});

describe('the window tree (#73)', () => {
  it('childrenStore follows the instance store and its children', () => {
    const fake = fakeTree();
    const iwpc = writable<Iwpc | null>(null);
    const children = watch(childrenStore(iwpc));
    expect(children.current()).toEqual([]);
    iwpc.set(fake.iwpc);
    fake.setChildren(['a']);
    expect(children.current().map((c) => c.windowId)).toEqual(['a']);
    children.stop();
    expect(fake.childListeners.size).toBe(0);
  });

  it('windowTreeStore asks while subscribed', async () => {
    const fake = fakeTree();
    const tree = windowTreeStore(fake.iwpc);
    expect(fake.asked()).toBe(0);
    const watched = watch(tree);
    await tick();
    expect(watched.current()?.windowId).toBe('root');
    watched.stop();
    expect(fake.childListeners.size).toBe(0);
  });

  it('closeGuardStore holds the guard while subscribed', async () => {
    const fake = fakeTree();
    const guard = closeGuardStore(fake.iwpc, () => false);
    expect(fake.guards.size).toBe(0);
    const watched = watch(guard);
    expect(watched.current()).toBe(true);
    expect(await fake.ask()).toBe(false);
    watched.stop();
    expect(fake.guards.size).toBe(0);
    // `get` subscribes for a moment: the guard is held only then.
    expect(get(guard)).toBe(true);
    expect(fake.guards.size).toBe(0);
  });

  it('with no `window` (a server render) they give their fallbacks', () => {
    vi.stubGlobal('window', undefined);
    const fake = fakeTree();
    const children = watch(childrenStore(fake.iwpc));
    const tree = watch(windowTreeStore(fake.iwpc));
    const guard = watch(closeGuardStore(fake.iwpc, () => false));
    expect(children.values).toEqual([[]]);
    expect(tree.values).toEqual([undefined]);
    expect(guard.values).toEqual([false]);
    expect(fake.guards.size).toBe(0);
    for (const watched of [children, tree, guard]) watched.stop();
  });
});
