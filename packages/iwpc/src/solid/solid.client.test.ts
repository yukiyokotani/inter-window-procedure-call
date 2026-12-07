import * as solid from 'solid-js';
import { createRoot, createSignal } from 'solid-js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createBus,
  createBusListener,
  createChildren,
  createCloseGuard,
  createParent,
  createPeerState,
  createWindowIwpc,
  createWindowTree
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
import { watch } from './source';

/**
 * Runs in two projects (vitest.config.ts): against the browser development
 * build of Solid 2 and of Solid 1. A component is a function run once under
 * an owner, which is what `createRoot` gives: `dispose` is the unmount.
 */
const SOLID_2 = 'flush' in solid;
/** Runs pending effects: Solid 2 queues them, Solid 1 ran them already. */
const flush = (): void => {
  if (SOLID_2) solid.flush();
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount<T>(component: () => T): {
  readonly result: T;
  readonly unmount: () => void;
} {
  const mounted = createRoot((dispose) => ({
    result: component(),
    unmount: dispose
  }));
  flush();
  return mounted;
}

it('runs against the Solid major the project names', () => {
  expect(SOLID_2 ? '2' : '1').toBe(process.env['IWPC_SOLID_MAJOR']);
});

describe('createWindowIwpc', () => {
  it('is null in the component body, an instance after mount, disposed with the owner', () => {
    const removed = vi.spyOn(window, 'removeEventListener');
    let inBody: Iwpc | null | undefined;
    const { result, unmount } = createRoot((dispose) => {
      const iwpc = createWindowIwpc();
      inBody = solid.untrack(iwpc);
      return { result: iwpc, unmount: dispose };
    });
    expect(inBody).toBeNull();
    flush();
    const iwpc = result() as Iwpc;
    expect(iwpc).not.toBeNull();
    expect(isDisposed(iwpc)).toBe(false);
    unmount();
    flush();
    expect(removed).toHaveBeenCalledWith('pagehide', expect.any(Function));
    expect(isDisposed(iwpc)).toBe(true);
  });

  it('a re-mount makes a new instance and the old one stays disposed', () => {
    const first = mount(() => createWindowIwpc());
    const a = first.result() as Iwpc;
    first.unmount();
    const second = mount(() => createWindowIwpc());
    const b = second.result() as Iwpc;
    expect(b).not.toBe(a);
    expect(isDisposed(a)).toBe(true);
    expect(isDisposed(b)).toBe(false);
    second.unmount();
    expect(isDisposed(b)).toBe(true);
  });

  it('keeps one instance while signals around it change', () => {
    const [count, setCount] = createSignal(0);
    const seen: (Iwpc | null)[] = [];
    const { result, unmount } = mount(() => {
      const iwpc = createWindowIwpc();
      watch(
        () => [count(), iwpc()] as const,
        ([, instance]) => void seen.push(instance)
      );
      return iwpc;
    });
    const first = result();
    setCount(1);
    flush();
    setCount(2);
    flush();
    expect(result()).toBe(first);
    expect(seen.filter((instance) => instance !== null)).toEqual(
      seen.filter((instance) => instance !== null).map(() => first)
    );
    expect(seen.length).toBeGreaterThanOrEqual(3);
    unmount();
  });

  it('serves the contract it was given', async () => {
    const [a, b] = createMemoryTransportPair();
    const { result, unmount } = mount(() =>
      createWindowIwpc({
        serve: implement(childApi, { echo: ({ text }) => text })
      })
    );
    const other = createIwpc(window);
    const mine = (result() as Iwpc).connect(a, {
      remote: parentApi,
      role: 'child'
    });
    const theirs = other.connect(b, { remote: childApi, role: 'parent' });
    const [, peer] = await Promise.all([mine, theirs]);
    await expect(peer.call.echo({ text: 'x' })).resolves.toBe('x');
    unmount();
    other.dispose();
  });
});

describe('createPeerState', () => {
  it('is undefined without a peer and follows the accessor afterwards', () => {
    const fake = fakePeer('connecting');
    const [peer, setPeer] = createSignal<typeof fake.peer | null>(null);
    const { result, unmount } = mount(() => createPeerState(peer));
    expect(result()).toBeUndefined();
    setPeer(fake.peer);
    flush();
    expect(result()).toBe('connecting');
    fake.set('connected');
    flush();
    expect(result()).toBe('connected');
    fake.set('reconnecting');
    flush();
    expect(result()).toBe('reconnecting');
    // One subscription per peer object.
    expect(fake.listeners.size).toBe(1);
    setPeer(null);
    flush();
    expect(result()).toBeUndefined();
    expect(fake.listeners.size).toBe(0);
    unmount();
  });

  it('accepts a peer itself, and unsubscribes when the owner is disposed', () => {
    const fake = fakePeer('connected');
    const { result, unmount } = mount(() => createPeerState(fake.peer));
    expect(result()).toBe('connected');
    expect(fake.listeners.size).toBe(1);
    unmount();
    flush();
    expect(fake.listeners.size).toBe(0);
    fake.set('closed');
    flush();
    expect(result()).toBe('connected');
  });

  it('re-runs an effect across a reload of the other window', async () => {
    const { peer, pair } = await reloadablePeer();
    const seen: (string | undefined)[] = [];
    const { unmount } = mount(() => {
      const state = createPeerState(peer);
      watch(state, (current) => void seen.push(current));
    });
    await vi.waitFor(() => expect(seen.at(-1)).toBe('connected'));
    pair.reload();
    await vi.waitFor(() => expect(seen).toContain('reconnecting'));
    await vi.waitFor(() => expect(seen.at(-1)).toBe('connected'));
    expect(seen.indexOf('reconnecting')).toBeGreaterThan(
      seen.indexOf('connected')
    );
    unmount();
    pair.parent.close();
    pair.child.close();
  });
});

describe('createParent', () => {
  it('connects to the parent, follows its state, and ends with the instance', async () => {
    const { parentIwpc, host, child: childPeer } = openNoopenerParent();
    const { result, unmount } = mount(() => {
      const iwpc = createWindowIwpc({
        host,
        serve: implement(childApi, { echo: ({ text }) => text })
      });
      return createParent(iwpc, { remote: parentApi });
    });
    expect(result.state()).toBe('connecting');
    expect(result.peer()).toBeNull();
    await vi.waitFor(() => expect(result.state()).toBe('connected'), {
      timeout: 3000
    });
    const peer = result.peer() as Peer<typeof parentApi>;
    await expect(peer.call.hello()).resolves.toBe('hi');
    expect(result.error()).toBeNull();
    const child = await childPeer;
    await expect(child.call.echo({ text: 'ping' })).resolves.toBe('ping');

    unmount();
    await vi.waitFor(() => expect(child.state).not.toBe('connected'));
    parentIwpc.dispose();
  });

  it('reports a handshake failure as `error`', async () => {
    // happy-dom: no opener, no parent frame, no channel in the URL.
    const { result, unmount } = mount(() =>
      createParent(createWindowIwpc(), { remote: parentApi })
    );
    await vi.waitFor(() => expect(result.error()).not.toBeNull());
    expect(result.error()).toMatchObject({ name: 'IwpcHandshakeError' });
    expect(result.peer()).toBeNull();
    expect(result.state()).toBe('closed');
    unmount();
  });

  it('the connection outlives an owner that only called createParent', async () => {
    const { parentIwpc, host, child: childPeer } = openNoopenerParent();
    const root = mount(() => createWindowIwpc({ host }));
    const inner = mount(() => createParent(root.result, { remote: parentApi }));
    await vi.waitFor(() => expect(inner.result.state()).toBe('connected'), {
      timeout: 3000
    });
    const child = await childPeer;
    inner.unmount();
    await tick(30);
    expect(child.state).toBe('connected');
    root.unmount();
    await vi.waitFor(() => expect(child.state).not.toBe('connected'));
    parentIwpc.dispose();
  });
});

describe('createParent while parent() is pending', () => {
  it('disposing first leaves nothing on the peer that arrives later', async () => {
    const pending = pendingParent();
    const { result, unmount } = mount(() =>
      createParent(pending.iwpc, { remote: parentApi })
    );
    expect(pending.calls).toHaveLength(1);
    unmount();
    flush();
    const fake = fakePeer('connected');
    pending.calls[0]?.resolve(fake.peer);
    await tick();
    flush();
    expect(fake.listeners.size).toBe(0);
    expect(result.state()).toBe('connecting');
    expect(result.peer()).toBeNull();
  });

  // #82: the parent page reloaded or went away.
  it('connects anew when the peer closes for a reason other than dispose', async () => {
    const pending = pendingParent();
    const { result, unmount } = mount(() =>
      createParent(pending.iwpc, { remote: parentApi })
    );
    flush();
    const first = fakePeer('connected');
    pending.calls[0]?.resolve(first.peer);
    await tick();
    flush();
    expect(result.peer()).toBe(first.peer);
    first.set('closed', 'bye');
    flush();
    expect(result.peer()).toBeNull();
    expect(result.state()).toBe('connecting');
    expect(pending.calls).toHaveLength(2);
    const second = fakePeer('connected');
    pending.calls[1]?.resolve(second.peer);
    await tick();
    flush();
    expect(result.peer()).toBe(second.peer);
    expect(result.state()).toBe('connected');
    // Its own dispose does not connect anew.
    second.set('closed', 'disposed');
    flush();
    expect(result.peer()).toBe(second.peer);
    expect(result.state()).toBe('closed');
    expect(pending.calls).toHaveLength(2);
    unmount();
  });

  it('swapping the instance ignores the answer of the previous one', async () => {
    const a = pendingParent();
    const b = pendingParent();
    const [iwpc, setIwpc] = createSignal<Iwpc | null>(a.iwpc);
    const { result, unmount } = mount(() =>
      createParent(iwpc, { remote: parentApi })
    );
    setIwpc(() => b.iwpc);
    flush();
    const stale = fakePeer('connected');
    a.calls[0]?.resolve(stale.peer);
    await tick();
    flush();
    expect(stale.listeners.size).toBe(0);
    expect(result.state()).toBe('connecting');
    expect(result.peer()).toBeNull();

    const live = fakePeer('connected');
    b.calls[0]?.resolve(live.peer);
    await tick();
    flush();
    expect(result.peer()).toBe(live.peer);
    expect(result.state()).toBe('connected');
    live.set('reconnecting');
    flush();
    expect(result.state()).toBe('reconnecting');
    unmount();
    flush();
    expect(live.listeners.size).toBe(0);
  });
});

describe('createBus and createBusListener', () => {
  it('delivers emits from another window while the owner lives', async () => {
    const received: number[] = [];
    const { result, unmount } = mount(() => {
      const iwpc = createWindowIwpc();
      const bus = createBus(iwpc, 'solid-test', events);
      createBusListener(bus, 'tick', ({ n }) => received.push(n));
      return bus;
    });
    await vi.waitFor(() => expect(result()).not.toBeNull());
    const other = createIwpc(window);
    const sender = other.bus('solid-test', events);
    await tick(20);
    sender.emit.tick({ n: 1 });
    await vi.waitFor(() => expect(received).toEqual([1]));
    unmount();
    sender.emit.tick({ n: 2 });
    await tick(30);
    expect(received).toEqual([1]);
    other.dispose();
  });

  it('a name change opens the new bus before closing the old one', () => {
    const [name, setName] = createSignal('a');
    const log: string[] = [];
    const iwpc = {
      bus: (busName: string) => {
        log.push(`open ${busName}`);
        return { name: busName, close: () => log.push(`close ${busName}`) };
      }
    } as unknown as Iwpc;
    const seen: (string | null)[] = [];
    const { unmount } = mount(() => {
      const bus = createBus(iwpc, name, events);
      watch(
        bus,
        (current) =>
          void seen.push(
            (current as unknown as { name: string } | null)?.name ?? null
          )
      );
    });
    flush();
    setName('b');
    flush();
    expect(log).toEqual(['open a', 'open b', 'close a']);
    expect(seen.slice(-2)).toEqual(['a', 'b']);
    unmount();
    expect(log).toEqual(['open a', 'open b', 'close a', 'close b']);
  });

  // #82 finding 26.
  it('a name change after the instance was disposed gives null and does not throw', () => {
    const iwpc = createIwpc(window);
    const [name, setName] = createSignal('a');
    const { result, unmount } = mount(() => createBus(iwpc, name, events));
    flush();
    expect(result()).not.toBeNull();
    iwpc.dispose();
    expect(() => {
      setName('b');
      flush();
    }).not.toThrow();
    expect(result()).toBeNull();
    unmount();
    // Opened on a disposed instance from the start.
    const late = mount(() => createBus(iwpc, 'c', events));
    flush();
    expect(late.result()).toBeNull();
    late.unmount();
  });

  // #82 finding 20(5): the `bus()` calls of one `Iwpc` with one name share
  // one channel, so two components of one window that each open the bus do
  // not hear each other: a window does not receive its own emits.
  it('an emit does not reach a listener of another component in the same window', async () => {
    const iwpc = createIwpc(window);
    const received: number[] = [];
    const a = mount(() => createBus(iwpc, 'solid-same-window', events));
    const b = mount(() => {
      const bus = createBus(iwpc, 'solid-same-window', events);
      createBusListener(bus, 'tick', ({ n }) => received.push(n));
    });
    flush();
    try {
      a.result()?.emit.tick({ n: 1 });
      await tick(30);
      expect(received).toEqual([]);
    } finally {
      a.unmount();
      b.unmount();
      iwpc.dispose();
    }
  });

  // Review of #79. In Solid 2 a write made in an effect is not readable
  // until the flush ends, so another effect of the same flush still reads
  // the previous bus: it must not be closed yet.
  it('no effect ever reads a closed bus when the name or the instance changes', () => {
    const fakeIwpc = (tag: string) =>
      ({
        bus: (busName: string) => {
          const bus = {
            name: `${tag}:${busName}`,
            closed: false,
            close: () => (bus.closed = true)
          };
          return bus;
        }
      }) as unknown as Iwpc;
    type FakeBus = { name: string; closed: boolean };
    const [name, setName] = createSignal('a');
    const [iwpc, setIwpc] = createSignal(fakeIwpc('one'));
    const read: string[] = [];
    const { result, unmount } = mount(() => {
      const bus = createBus(iwpc, name, events);
      // Runs after createBus's effect in the same flush.
      watch(
        () => [name(), iwpc()] as const,
        () => {
          const current = solid.untrack(bus) as unknown as FakeBus | null;
          if (current !== null) {
            read.push(`${current.name}:${current.closed ? 'closed' : 'open'}`);
          }
        }
      );
      return bus;
    });
    const first = result() as unknown as FakeBus;
    setName('b');
    flush();
    const second = result() as unknown as FakeBus;
    expect(second.name).toBe('one:b');
    setIwpc(() => fakeIwpc('two'));
    flush();
    const third = result() as unknown as FakeBus;
    expect(third.name).toBe('two:b');
    expect(read.filter((entry) => entry.endsWith(':closed'))).toEqual([]);
    // Once the new bus is what the accessor returns, the old one is closed.
    expect([first.closed, second.closed, third.closed]).toEqual([
      true,
      true,
      false
    ]);
    unmount();
    flush();
    expect(third.closed).toBe(true);
  });

  it('after the owner is disposed the accessors return null', () => {
    const { result, unmount } = mount(() => {
      const iwpc = createWindowIwpc();
      return { iwpc, bus: createBus(iwpc, 'solid-null', events) };
    });
    flush();
    expect(result.iwpc()).not.toBeNull();
    expect(result.bus()).not.toBeNull();
    unmount();
    flush();
    expect(result.iwpc()).toBeNull();
    expect(result.bus()).toBeNull();
  });

  it('fast mount and unmount leaks no BroadcastChannel', () => {
    const channels = trackChannels();
    for (let i = 0; i < 20; i++) {
      const { unmount } = mount(() => {
        const iwpc = createWindowIwpc();
        const bus = createBus(iwpc, 'solid-leak', events);
        createBusListener(bus, 'tick', () => {});
      });
      flush();
      expect(channels.open).toBeGreaterThan(0);
      unmount();
      flush();
    }
    expect(channels.open).toBe(0);
  });
});

describe('the window tree (#73)', () => {
  it('createChildren follows the accessor and the children', () => {
    const fake = fakeTree();
    const [iwpc, setIwpc] = createSignal<Iwpc | null>(null);
    const { result, unmount } = mount(() => createChildren(iwpc));
    flush();
    expect(result()).toEqual([]);
    setIwpc(fake.iwpc);
    flush();
    fake.setChildren(['a']);
    flush();
    expect(result().map((c) => c.windowId)).toEqual(['a']);
    unmount();
    expect(fake.childListeners.size).toBe(0);
  });

  it('createWindowTree shows the latest answer', async () => {
    const fake = fakeTree();
    const { result, unmount } = mount(() => createWindowTree(fake.iwpc));
    flush();
    await tick();
    flush();
    expect(result()?.windowId).toBe('root');
    unmount();
    expect(fake.childListeners.size).toBe(0);
  });

  it('createWindowTree follows options given as an accessor: a change asks anew (#95 review, B5)', async () => {
    const fake = fakeTree();
    const [timeout, setTimeoutOption] = createSignal(1_000);
    const { result, unmount } = mount(() =>
      createWindowTree(fake.iwpc, () => ({ timeout: timeout() }))
    );
    flush();
    await tick();
    flush();
    expect(result()?.windowId).toBe('root');
    const asked = fake.asked();
    setTimeoutOption(2_000);
    flush();
    await tick();
    flush();
    expect(fake.asked()).toBe(asked + 1);
    unmount();
    expect(fake.childListeners.size).toBe(0);
  });

  it('createCloseGuard holds the guard for the life of the owner', async () => {
    const fake = fakeTree();
    const { unmount } = mount(() => createCloseGuard(fake.iwpc, () => false));
    flush();
    expect(await fake.ask()).toBe(false);
    unmount();
    expect(fake.guards.size).toBe(0);
  });
});
