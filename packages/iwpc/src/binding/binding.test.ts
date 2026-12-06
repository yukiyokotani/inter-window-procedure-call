import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  CONNECTING,
  childrenSource,
  closeGuardSource,
  constantSource,
  createHostIwpc,
  openBus,
  parentSource,
  peerStateSource,
  windowTreeSource
} from '.';
import { IwpcHandshakeError } from '../errors';
import { createIwpc } from '../iwpc';
import type { Iwpc } from '../iwpc';
import type { Peer } from '../peer';
import {
  events,
  fakePeer,
  fakeTree,
  isDisposed,
  openNoopenerParent,
  parentApi,
  pendingParent,
  reloadablePeer,
  tick
} from '../test-helpers/binding';
import type { ChildInfo, WindowNode } from '../tree/types';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('constantSource', () => {
  it('holds its value and never announces a change', () => {
    const source = constantSource(1);
    const onChange = vi.fn();
    const off = source.subscribe(onChange);
    expect(source.get()).toBe(1);
    off();
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('openBus', () => {
  it('opens the bus, and gives null once the instance was disposed', () => {
    const iwpc = createIwpc(window);
    const bus = openBus(iwpc, 'binding-open-bus', events);
    expect(bus).not.toBeNull();
    bus?.close();
    iwpc.dispose();
    expect(openBus(iwpc, 'binding-open-bus', events)).toBeNull();
  });

  it('passes every other error on', () => {
    const failure = new TypeError('not a contract');
    const iwpc = {
      bus: () => {
        throw failure;
      }
    } as unknown as Iwpc;
    expect(() => openBus(iwpc, 'x', events)).toThrow(failure);
  });
});

describe('createHostIwpc', () => {
  it('serves from the given host, or from the global window', () => {
    const added = vi.spyOn(window, 'addEventListener');
    const iwpc = createHostIwpc();
    expect(added).toHaveBeenCalledWith('pagehide', expect.any(Function));
    iwpc.dispose();
    expect(isDisposed(iwpc)).toBe(true);

    const addEventListener = vi.fn();
    const host = {
      location: new URL('https://app.test/'),
      addEventListener,
      removeEventListener: vi.fn()
    } as unknown as Window;
    createHostIwpc({ host }).dispose();
    expect(addEventListener).toHaveBeenCalledWith(
      'pagehide',
      expect.any(Function)
    );
  });
});

describe('peerStateSource', () => {
  it('reads the state and announces every change until unsubscribed', () => {
    const fake = fakePeer('connecting');
    const source = peerStateSource(fake.peer);
    const seen: string[] = [];
    const off = source.subscribe(() => seen.push(source.get()));
    expect(source.get()).toBe('connecting');
    fake.set('connected');
    fake.set('reconnecting');
    expect(seen).toEqual(['connected', 'reconnecting']);
    off();
    expect(fake.listeners.size).toBe(0);
    fake.set('closed');
    expect(seen).toEqual(['connected', 'reconnecting']);
  });

  it('follows a real peer across a reload of the other window', async () => {
    const { peer, pair } = await reloadablePeer();
    const source = peerStateSource(peer);
    const seen: string[] = [];
    source.subscribe(() => seen.push(source.get()));
    expect(source.get()).toBe('connected');
    pair.reload();
    await vi.waitFor(() => expect(seen).toEqual(['reconnecting', 'connected']));
    pair.parent.close();
    pair.child.close();
  });
});

describe('parentSource', () => {
  it('is CONNECTING and calls nothing until it has a subscriber', () => {
    const parent = vi.fn(() => new Promise<Peer<typeof parentApi>>(() => {}));
    const source = parentSource(
      { parent: parent as unknown as Iwpc['parent'] },
      { remote: parentApi }
    );
    expect(source.get()).toBe(CONNECTING);
    expect(parent).not.toHaveBeenCalled();
    const off = source.subscribe(() => {});
    source.subscribe(() => {})();
    expect(parent).toHaveBeenCalledTimes(1);
    off();
  });

  it('connects, follows the peer and keeps one snapshot per change', async () => {
    const { parentIwpc, host, child } = openNoopenerParent();
    const iwpc = createIwpc(host);
    const source = parentSource(iwpc, { remote: parentApi });
    const onChange = vi.fn();
    const off = source.subscribe(onChange);
    await vi.waitFor(() => expect(source.get().state).toBe('connected'), {
      timeout: 3000
    });
    const snapshot = source.get();
    expect(source.get()).toBe(snapshot);
    expect(snapshot.error).toBeNull();
    await expect(snapshot.peer?.call.hello()).resolves.toBe('hi');

    // The connection belongs to the instance: unsubscribing keeps it.
    off();
    await tick(20);
    expect((await child).state).toBe('connected');
    expect(snapshot.peer?.state).toBe('connected');

    // Subscribing again finds the same peer.
    const again = source.subscribe(() => {});
    await tick();
    expect(source.get().peer).toBe(snapshot.peer);

    iwpc.dispose();
    await vi.waitFor(() => expect(source.get().state).toBe('closed'));
    expect(source.get().peer).toBe(snapshot.peer);
    again();
    parentIwpc.dispose();
  });

  it('reports a failed handshake as `error` with state closed', async () => {
    // happy-dom: no opener, no parent frame, no channel in the URL.
    const iwpc = createIwpc(window);
    const source = parentSource(iwpc, { remote: parentApi });
    const off = source.subscribe(() => {});
    await vi.waitFor(() => expect(source.get().error).not.toBeNull());
    expect(source.get()).toMatchObject({ peer: null, state: 'closed' });
    expect(source.get().error).toBeInstanceOf(IwpcHandshakeError);
    off();
    iwpc.dispose();
  });

  it('ignores an answer that arrives after the last unsubscribe', async () => {
    let resolve: (peer: Peer<typeof parentApi>) => void = () => {};
    const parent = vi.fn(
      () => new Promise<Peer<typeof parentApi>>((r) => (resolve = r))
    );
    const source = parentSource(
      { parent: parent as unknown as Iwpc['parent'] },
      { remote: parentApi }
    );
    const onChange = vi.fn();
    source.subscribe(onChange)();
    const fake = fakePeer('connected');
    resolve(fake.peer as unknown as Peer<typeof parentApi>);
    await tick();
    expect(onChange).not.toHaveBeenCalled();
    expect(source.get()).toBe(CONNECTING);
    expect(fake.listeners.size).toBe(0);
  });

  // Review of #77: the listener that unsubscribes when it sees the peer.
  it('a listener that unsubscribes when the peer arrives leaves nothing on the peer', async () => {
    const pending = pendingParent();
    const source = parentSource(pending.iwpc, { remote: parentApi });
    const off = source.subscribe(() => {
      if (source.get().peer !== null) off();
    });
    const fake = fakePeer('connected');
    pending.calls[0]?.resolve(fake.peer);
    await tick();
    expect(source.get().peer).toBe(fake.peer);
    expect(fake.listeners.size).toBe(0);

    // A second subscription listens once.
    const again = source.subscribe(() => {});
    pending.calls[1]?.resolve(fake.peer);
    await tick();
    expect(fake.listeners.size).toBe(1);
    again();
    expect(fake.listeners.size).toBe(0);
  });

  // Review of #80: what the peer did while nobody listened.
  it('a snapshot read or subscribed to later shows the state the peer has then', async () => {
    const pending = pendingParent();
    const source = parentSource(pending.iwpc, { remote: parentApi });
    const off = source.subscribe(() => {});
    const fake = fakePeer('connected');
    pending.calls[0]?.resolve(fake.peer);
    await tick();
    off();
    const before = source.get();
    expect(before).toMatchObject({ peer: fake.peer, state: 'connected' });
    expect(source.get()).toBe(before);

    fake.set('closed');
    expect(source.get()).toEqual({
      peer: fake.peer,
      state: 'closed',
      error: null
    });
    expect(source.get()).toBe(source.get());

    // A new subscriber starts a new attempt, so it starts from CONNECTING
    // (#82: not from the closed peer), and then follows the attempt.
    const seen: string[] = [];
    const again = source.subscribe(() => seen.push(source.get().state));
    expect(source.get()).toBe(CONNECTING);
    const next = fakePeer('connected');
    pending.calls[1]?.resolve(next.peer);
    await tick();
    expect(source.get()).toMatchObject({ peer: next.peer, state: 'connected' });
    expect(seen).toEqual(['connected']);
    again();
  });

  // #82 finding 20: the parent page went away (R15 closes the peer for good).
  describe('when the peer closes', () => {
    const connected = async () => {
      const pending = pendingParent();
      const source = parentSource(pending.iwpc, { remote: parentApi });
      const seen: (typeof CONNECTING)[] = [];
      const off = source.subscribe(() => seen.push(source.get() as never));
      const first = fakePeer('connected');
      pending.calls[0]?.resolve(first.peer);
      await tick();
      expect(source.get().peer).toBe(first.peer);
      seen.length = 0;
      return { pending, source, seen, off, first };
    };

    it.each(['bye', 'attemptsExhausted', 'transportClosed'] as const)(
      'for the reason %s: connects anew and announces the new peer',
      async (reason) => {
        const { pending, source, seen, off, first } = await connected();
        first.set('closed', reason);
        expect(source.get()).toBe(CONNECTING);
        expect(pending.calls).toHaveLength(2);
        // The closed peer is let go of.
        expect(first.listeners.size).toBe(0);

        const second = fakePeer('connected');
        pending.calls[1]?.resolve(second.peer);
        await tick();
        expect(source.get()).toEqual({
          peer: second.peer,
          state: 'connected',
          error: null
        });
        expect(seen.map((snapshot) => snapshot.state)).toEqual([
          'connecting',
          'connected'
        ]);

        // And again when that one closes.
        second.set('closed', 'bye');
        expect(pending.calls).toHaveLength(3);
        off();
      }
    );

    it('by dispose (or with no reason): stays closed, no new attempt', async () => {
      for (const reason of ['disposed', undefined] as const) {
        const { pending, source, off, first } = await connected();
        first.set('closed', reason);
        expect(source.get()).toEqual({
          peer: first.peer,
          state: 'closed',
          error: null
        });
        expect(pending.calls).toHaveLength(1);
        off();
      }
    });

    it('a new attempt that fails ends it: closed with the error', async () => {
      const { pending, source, off, first } = await connected();
      first.set('closed', 'bye');
      const failure = new IwpcHandshakeError('no parent');
      pending.calls[1]?.reject(failure);
      await tick();
      expect(source.get()).toEqual({
        peer: null,
        state: 'closed',
        error: failure
      });
      expect(pending.calls).toHaveLength(2);
      off();
    });

    it('with no subscriber left: no new attempt', async () => {
      const { pending, source, off, first } = await connected();
      off();
      first.set('closed', 'bye');
      expect(pending.calls).toHaveLength(1);
      expect(source.get().state).toBe('closed');
    });

    it('options given as a function are read at every attempt', async () => {
      const calls: (string | undefined)[] = [];
      const peers: ReturnType<typeof fakePeer>[] = [];
      const iwpc = {
        parent: (options: { channel?: string }) => {
          calls.push(options.channel);
          const peer = fakePeer('connected');
          peers.push(peer);
          return Promise.resolve(peer.peer);
        }
      } as unknown as Iwpc;
      let channel = 'a';
      const source = parentSource(iwpc, () => ({ remote: parentApi, channel }));
      const off = source.subscribe(() => {});
      await tick();
      channel = 'b';
      peers[0]?.set('closed', 'bye');
      await tick();
      expect(calls).toEqual(['a', 'b']);
      expect(source.get().peer).toBe(peers[1]?.peer);
      off();
    });

    it('a real parent that goes away: the child connects anew, and fails when nothing answers', async () => {
      const { host, child } = openNoopenerParent();
      const iwpc = createIwpc(host);
      const source = parentSource(iwpc, {
        remote: parentApi,
        handshakeTimeout: 200
      });
      const states: string[] = [];
      const off = source.subscribe(() => states.push(source.get().state));
      await vi.waitFor(() => expect(source.get().state).toBe('connected'), {
        timeout: 3000
      });
      const first = source.get().peer;
      await child;
      states.length = 0;

      // The parent page reloads: its `pagehide` ends its instance. (An
      // explicit `dispose()` with the page alive would release the child
      // instead, and it would not look for a parent again.)
      window.dispatchEvent(new Event('pagehide'));
      await vi.waitFor(() => expect(first?.state).toBe('closed'));
      await vi.waitFor(() => expect(states[0]).toBe('connecting'));
      expect(source.get().peer).toBeNull();
      // No page re-attaches this window, so the new attempt times out.
      await vi.waitFor(
        () => expect(source.get().error).toBeInstanceOf(IwpcHandshakeError),
        { timeout: 3000 }
      );
      expect(states).toEqual(['connecting', 'closed']);
      off();
      iwpc.dispose();
    });
  });
});

describe('the window tree (#73)', () => {
  it('childrenSource follows iwpc.children, one snapshot per change', () => {
    const fake = fakeTree();
    const source = childrenSource(fake.iwpc);
    const onChange = vi.fn();
    const off = source.subscribe(onChange);
    const before = source.get();
    expect(before).toEqual([]);
    expect(source.get()).toBe(before);
    fake.setChildren(['a']);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(source.get().map((c) => c.windowId)).toEqual(['a']);
    off();
    expect(fake.childListeners.size).toBe(0);
  });

  it('windowTreeSource asks while subscribed: at first, on child changes and on its interval', async () => {
    vi.useFakeTimers();
    try {
      const fake = fakeTree();
      const source = windowTreeSource(fake.iwpc, { interval: 1_000 });
      expect(fake.asked()).toBe(0);
      const onChange = vi.fn();
      const off = source.subscribe(onChange);
      await vi.advanceTimersByTimeAsync(0);
      expect(source.get()?.children).toEqual([]);
      fake.setChildren(['a']);
      await vi.advanceTimersByTimeAsync(0);
      expect(source.get()?.children.map((c) => c.windowId)).toEqual(['a']);
      expect(fake.asked()).toBe(2);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(fake.asked()).toBe(3);
      expect(onChange).toHaveBeenCalledTimes(3);
      off();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(fake.asked()).toBe(3);
      expect(fake.childListeners.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  /** A `tree()` that answers after `delay` ms, or rejects with `fail`. */
  function slowTree(delay: number, fail?: () => unknown) {
    let n = 0;
    const listeners = new Set<(children: readonly ChildInfo[]) => void>();
    return {
      asked: () => n,
      changeChildren: () => {
        for (const l of [...listeners]) l([]);
      },
      iwpc: {
        tree: () => {
          const id = `answer-${++n}`;
          return new Promise<WindowNode>((resolve, reject) =>
            setTimeout(() => {
              if (fail === undefined)
                resolve({
                  windowId: id,
                  children: []
                } as unknown as WindowNode);
              else reject(fail());
            }, delay)
          );
        },
        onChildrenChange: (
          listener: (children: readonly ChildInfo[]) => void
        ) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        }
      }
    };
  }

  it('windowTreeSource is not starved by a tree slower than its interval; changes meanwhile ask once more (#95 review, B1)', async () => {
    vi.useFakeTimers();
    try {
      const fake = slowTree(1_500);
      const source = windowTreeSource(fake.iwpc, { interval: 1_000 });
      const off = source.subscribe(() => {});
      await vi.advanceTimersByTimeAsync(1_600);
      expect(source.get()?.windowId).toBe('answer-1');
      // One question at a time: the ticks while it was out asked once more.
      expect(fake.asked()).toBe(2);
      fake.changeChildren();
      fake.changeChildren();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(source.get()?.windowId).toMatch(/^answer-/);
      const latest: string = source.get()?.windowId ?? '';
      expect(Number(latest.slice(7))).toBeGreaterThan(2);
      off();
    } finally {
      vi.useRealTimers();
    }
  });

  it('windowTreeSource checks interval and timeout (B1)', () => {
    const fake = slowTree(1);
    for (const bad of [0, -1, Number.NaN]) {
      expect(() => windowTreeSource(fake.iwpc, { interval: bad })).toThrow(
        RangeError
      );
      expect(() => windowTreeSource(fake.iwpc, { timeout: bad })).toThrow(
        RangeError
      );
    }
  });

  it('windowTreeSource forgets its value when the last subscriber leaves, and reports a rejected tree() to onError (B4)', async () => {
    vi.useFakeTimers();
    try {
      const fake = slowTree(10);
      const source = windowTreeSource(fake.iwpc);
      const off = source.subscribe(() => {});
      await vi.advanceTimersByTimeAsync(20);
      expect(source.get()).toBeDefined();
      off();
      expect(source.get()).toBeUndefined();

      const failing = slowTree(10, () => new Error('disposed'));
      const errors: unknown[] = [];
      const other = windowTreeSource(failing.iwpc, {
        onError: (error) => errors.push(error)
      });
      const offOther = other.subscribe(() => {});
      await vi.advanceTimersByTimeAsync(20);
      expect(errors).toHaveLength(1);
      expect(other.get()).toBeUndefined();
      offOther();
      // Without onError the rejection is ignored (no unhandled rejection).
      const quiet = windowTreeSource(failing.iwpc);
      const offQuiet = quiet.subscribe(() => {});
      await vi.advanceTimersByTimeAsync(20);
      offQuiet();
    } finally {
      vi.useRealTimers();
    }
  });

  it('closeGuardSource holds the guard while subscribed, once for every subscriber', async () => {
    const fake = fakeTree();
    const source = closeGuardSource(fake.iwpc, () => false);
    expect(source.get()).toBe(false);
    const a = source.subscribe(() => {});
    const b = source.subscribe(() => {});
    expect(source.get()).toBe(true);
    expect(fake.guards.size).toBe(1);
    expect(await fake.ask()).toBe(false);
    a();
    a();
    expect(fake.guards.size).toBe(1);
    b();
    expect(fake.guards.size).toBe(0);
    expect(source.get()).toBe(false);
    expect(await fake.ask()).toBe(true);
  });

  it('a guard held by closeGuardSource refuses a real close request', async () => {
    const iwpc = createIwpc(window);
    const off = closeGuardSource(iwpc, () => false).subscribe(() => {});
    const result = await iwpc.closeWindow();
    expect(result).toMatchObject({ closed: false, reason: 'refused' });
    off();
    iwpc.dispose();
  });
});
