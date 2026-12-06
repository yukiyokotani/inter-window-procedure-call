import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { StrictMode, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import * as v from 'valibot';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  useBus,
  useBusListener,
  useChildren,
  useCloseGuard,
  useIwpc,
  useParent,
  usePeerState,
  useWindowTree
} from '.';
import { defineContract, implement } from '../contract';
import { createIwpc } from '../iwpc';
import type { Iwpc } from '../iwpc';
import type { Peer, PeerStatus, StateListener } from '../peer';
import {
  fakePeer as scriptedPeer,
  fakeTree,
  pendingParent,
  tick
} from '../test-helpers/binding';
import { createMemoryTransportPair } from '../transport';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const childApi = defineContract({
  echo: { params: v.object({ text: v.string() }), result: v.string() }
});
const parentApi = defineContract({
  hello: { result: v.literal('hi') }
});
const events = defineContract({
  tick: { params: v.object({ n: v.number() }) }
});

const strict = ({ children }: { children: ReactNode }) => (
  <StrictMode>{children}</StrictMode>
);

describe('useIwpc', () => {
  it('is null on the server and during the first render', () => {
    let seen: Iwpc | null | undefined;
    function Probe() {
      seen = useIwpc();
      return null;
    }
    renderToString(<Probe />);
    expect(seen).toBeNull();
  });

  it('creates an instance after mount and disposes it on unmount', async () => {
    const removed = vi.spyOn(window, 'removeEventListener');
    const { result, unmount } = renderHook(() => useIwpc());
    await waitFor(() => expect(result.current).not.toBeNull());
    const iwpc = result.current as Iwpc;
    unmount();
    // dispose() unregisters its `pagehide` listener and refuses new work.
    expect(removed).toHaveBeenCalledWith('pagehide', expect.any(Function));
    const [a] = createMemoryTransportPair();
    await expect(
      iwpc.connect(a, { remote: parentApi, role: 'child' })
    ).rejects.toMatchObject({ name: 'IwpcDisposedError' });
  });

  it('under StrictMode: the discarded instance is disposed, the one in use is live', async () => {
    const { result, unmount } = renderHook(() => useIwpc(), {
      wrapper: strict
    });
    await waitFor(() => expect(result.current).not.toBeNull());
    const live = result.current as Iwpc;
    // A live instance accepts new connections.
    const [a] = createMemoryTransportPair();
    const connecting = live.connect(a, { remote: childApi, role: 'parent' });
    connecting.catch(() => {});
    unmount();
    await expect(connecting).rejects.toMatchObject({
      name: 'IwpcDisposedError'
    });
  });

  it('serves the contract it was given', async () => {
    const [a, b] = createMemoryTransportPair();
    const { result } = renderHook(
      () =>
        useIwpc({
          serve: implement(childApi, { echo: ({ text }) => text })
        }),
      { wrapper: strict }
    );
    await waitFor(() => expect(result.current).not.toBeNull());
    const iwpc = result.current as Iwpc;
    const other = createIwpc(window);
    const mine = iwpc.connect(a, { remote: parentApi, role: 'child' });
    const theirs = other.connect(b, { remote: childApi, role: 'parent' });
    const [, peer] = await Promise.all([mine, theirs]);
    await expect(peer.call.echo({ text: 'x' })).resolves.toBe('x');
    other.dispose();
  });
});

describe('usePeerState', () => {
  function fakePeer(initial: PeerStatus) {
    const listeners = new Set<StateListener>();
    const peer = {
      state: initial,
      onStateChange(listener: StateListener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      }
    };
    return {
      peer,
      set(state: PeerStatus) {
        peer.state = state;
        for (const l of [...listeners]) l(state);
      },
      listeners
    };
  }

  it('is undefined without a peer and follows the peer afterwards', () => {
    const fake = fakePeer('connecting');
    const { result, rerender } = renderHook(
      ({ peer }: { peer: typeof fake.peer | null }) => usePeerState(peer),
      { initialProps: { peer: null as typeof fake.peer | null } }
    );
    expect(result.current).toBeUndefined();
    rerender({ peer: fake.peer });
    expect(result.current).toBe('connecting');
    act(() => fake.set('connected'));
    expect(result.current).toBe('connected');
    act(() => fake.set('reconnecting'));
    expect(result.current).toBe('reconnecting');
  });

  it('unsubscribes on unmount and does not update afterwards', () => {
    const fake = fakePeer('connected');
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { unmount } = renderHook(() => usePeerState(fake.peer), {
      wrapper: strict
    });
    expect(fake.listeners.size).toBe(1);
    unmount();
    expect(fake.listeners.size).toBe(0);
    fake.set('closed');
    expect(errors).not.toHaveBeenCalled();
  });

  it('renders undefined on the server', () => {
    const fake = fakePeer('connected');
    let seen: PeerStatus | undefined = 'closed';
    function Probe() {
      seen = usePeerState(fake.peer);
      return null;
    }
    renderToString(<Probe />);
    expect(seen).toBeUndefined();
  });
});

describe('useParent and useBus', () => {
  /** A child page of the `noopener` kind: it learns its parent from the URL. */
  function childHost(connectionId: string): Window {
    return {
      location: new URL(`https://app.test/child/?__iwpc=${connectionId}`),
      addEventListener() {},
      removeEventListener() {}
    } as unknown as Window;
  }

  it('connects to the parent, follows its state and survives StrictMode', async () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    const parentIwpc = createIwpc(window, {
      serve: implement(parentApi, { hello: () => 'hi' as const })
    });
    const childPeer = parentIwpc.open(`${window.location.origin}/child/`, {
      remote: childApi,
      noopener: true
    });
    const url = new URL(String(opened.mock.calls[0]?.[0]));
    const connectionId = url.searchParams.get('__iwpc') as string;

    const host = childHost(connectionId);
    const { result, unmount } = renderHook(
      () => {
        const iwpc = useIwpc({
          host,
          serve: implement(childApi, { echo: ({ text }) => text })
        });
        return useParent(iwpc, { remote: parentApi });
      },
      { wrapper: strict }
    );
    await waitFor(() => expect(result.current.state).toBe('connected'), {
      timeout: 3000
    });
    const peer = result.current.peer as Peer<typeof parentApi>;
    await expect(peer.call.hello()).resolves.toBe('hi');
    const child = await childPeer;
    await expect(child.call.echo({ text: 'ping' })).resolves.toBe('ping');

    unmount();
    await waitFor(() => expect(child.state).not.toBe('connected'));
    parentIwpc.dispose();
  });

  it('reports a handshake failure as `error`', async () => {
    const { result } = renderHook(
      () => {
        const iwpc = useIwpc();
        return useParent(iwpc, { remote: parentApi });
      },
      { wrapper: strict }
    );
    // happy-dom: no opener, no parent frame, no channel in the URL.
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.error).toMatchObject({ name: 'IwpcHandshakeError' });
    expect(result.current.peer).toBeNull();
    expect(result.current.state).toBe('closed');
  });

  it('useBus delivers emits from another window to useBusListener', async () => {
    const received: number[] = [];
    const { result, unmount } = renderHook(
      () => {
        const iwpc = useIwpc();
        const bus = useBus(iwpc, 'hooks-test', events);
        useBusListener(bus, 'tick', ({ n }) => received.push(n));
        return bus;
      },
      { wrapper: strict }
    );
    await waitFor(() => expect(result.current).not.toBeNull());
    const other = createIwpc(window);
    const sender = other.bus('hooks-test', events);
    await new Promise((r) => setTimeout(r, 20));
    sender.emit.tick({ n: 1 });
    await waitFor(() => expect(received).toEqual([1]));
    unmount();
    sender.emit.tick({ n: 2 });
    await new Promise((r) => setTimeout(r, 30));
    expect(received).toEqual([1]);
    other.dispose();
  });
});

// #82 finding 20: the parent page reloaded or went away.
describe('useParent when the peer closes', () => {
  it('connects anew for a reason other than dispose, and exposes the new peer', async () => {
    const pending = pendingParent();
    const { result, unmount } = renderHook(
      () => useParent(pending.iwpc, { remote: parentApi }),
      { wrapper: strict }
    );
    const first = scriptedPeer('connected');
    // StrictMode subscribes twice: answer every call made so far.
    for (const call of pending.calls) call.resolve(first.peer);
    await waitFor(() => expect(result.current.peer).toBe(first.peer));
    const calls = pending.calls.length;

    act(() => first.set('closed', 'bye'));
    expect(result.current).toEqual({
      peer: null,
      state: 'connecting',
      error: null
    });
    expect(pending.calls).toHaveLength(calls + 1);
    const second = scriptedPeer('connected');
    pending.calls.at(-1)?.resolve(second.peer);
    await waitFor(() => expect(result.current.peer).toBe(second.peer));
    expect(result.current.state).toBe('connected');

    // Its own dispose does not connect anew.
    act(() => second.set('closed', 'disposed'));
    expect(result.current).toEqual({
      peer: second.peer,
      state: 'closed',
      error: null
    });
    expect(pending.calls).toHaveLength(calls + 1);
    unmount();
    expect(first.listeners.size).toBe(0);
    expect(second.listeners.size).toBe(0);
  });

  it('after a failed handshake a changed channel tries again; a new `remote` object does not', async () => {
    const pending = pendingParent();
    const { result, rerender } = renderHook(
      ({ channel }: { channel: string }) =>
        // An inline contract: a new object on every render.
        useParent(pending.iwpc, {
          remote: defineContract({ hello: { result: v.literal('hi') } }),
          channel
        }),
      { initialProps: { channel: 'a' } }
    );
    pending.calls[0]?.reject(new Error('no parent'));
    await waitFor(() => expect(result.current.state).toBe('closed'));
    rerender({ channel: 'a' });
    expect(pending.calls).toHaveLength(1);
    rerender({ channel: 'b' });
    expect(pending.calls).toHaveLength(2);
    expect(result.current.state).toBe('connecting');
  });
});

describe('#82: server render, disposed instances and the bus', () => {
  // Finding 20(4): the claim was that an explicit `host` makes React create
  // an instance on a server. It does not: the instance is created in the
  // subscribe function of `useSyncExternalStore`, which a server render
  // never calls.
  it('useIwpc with an explicit host creates nothing in a server render', () => {
    const listen = vi.fn();
    const host = {
      addEventListener: listen,
      removeEventListener: vi.fn()
    } as unknown as Window;
    let seen: Iwpc | null | undefined;
    function Probe() {
      seen = useIwpc({ host });
      useParent(seen, { remote: parentApi });
      useBus(seen, 'ssr', events);
      return null;
    }
    renderToString(<Probe />);
    expect(seen).toBeNull();
    expect(listen).not.toHaveBeenCalled();
  });

  // Finding 26.
  it('useBus: a name change after the instance was disposed gives null and does not throw', () => {
    const iwpc = createIwpc(window);
    const { result, rerender, unmount } = renderHook(
      ({ name }: { name: string }) => useBus(iwpc, name, events),
      { initialProps: { name: 'a' } }
    );
    expect(result.current).not.toBeNull();
    iwpc.dispose();
    expect(() => rerender({ name: 'b' })).not.toThrow();
    expect(result.current).toBeNull();
    unmount();
    // Opened on a disposed instance from the start.
    const late = renderHook(() => useBus(iwpc, 'c', events));
    expect(late.result.current).toBeNull();
    late.unmount();
  });

  // #82 finding 20(5): the `bus()` calls of one `Iwpc` with one name share
  // one channel, so two components of one window that each open the bus do
  // not hear each other: a window does not receive its own emits.
  it('an emit does not reach a listener of another component in the same window', async () => {
    const iwpc = createIwpc(window);
    const received: number[] = [];
    const a = renderHook(() => useBus(iwpc, 'react-same-window', events));
    const b = renderHook(() => {
      const bus = useBus(iwpc, 'react-same-window', events);
      useBusListener(bus, 'tick', ({ n }) => received.push(n));
    });
    try {
      a.result.current?.emit.tick({ n: 1 });
      await tick(30);
      expect(received).toEqual([]);
    } finally {
      a.unmount();
      b.unmount();
      iwpc.dispose();
    }
  });
});

describe('the window tree (#73)', () => {
  it('useChildren re-renders when a child joins or leaves, [] without an instance', () => {
    const fake = fakeTree();
    const { result, rerender, unmount } = renderHook(
      ({ iwpc }: { iwpc: Iwpc | null }) => useChildren(iwpc),
      { initialProps: { iwpc: null as Iwpc | null } }
    );
    expect(result.current).toEqual([]);
    rerender({ iwpc: fake.iwpc });
    act(() => fake.setChildren(['a', 'b']));
    expect(result.current.map((c) => c.windowId)).toEqual(['a', 'b']);
    unmount();
    expect(fake.childListeners.size).toBe(0);
  });

  it('useWindowTree reports a rejected tree() to the latest onError (#95 review, B4, B5)', async () => {
    const listeners = new Set<() => void>();
    const failing = {
      tree: () => Promise.reject(new Error('disposed')),
      onChildrenChange: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }
    } as unknown as Pick<Iwpc, 'tree' | 'onChildrenChange'>;
    const first = vi.fn();
    const second = vi.fn();
    const { rerender, unmount } = renderHook(
      ({ onError }: { onError: (error: unknown) => void }) =>
        useWindowTree(failing, { onError }),
      { initialProps: { onError: first } }
    );
    await waitFor(() => expect(first).toHaveBeenCalledTimes(1));
    rerender({ onError: second });
    // The same source asks again: the new onError hears it, not the old.
    act(() => {
      for (const listener of [...listeners]) listener();
    });
    await waitFor(() => expect(second).toHaveBeenCalledTimes(1));
    expect(first).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('useWindowTree shows the latest answer', async () => {
    const fake = fakeTree();
    const { result, unmount } = renderHook(() => useWindowTree(fake.iwpc), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <StrictMode>{children}</StrictMode>
      )
    });
    await waitFor(() => expect(result.current?.windowId).toBe('root'));
    act(() => fake.setChildren(['a']));
    await waitFor(() =>
      expect(result.current?.children.map((c) => c.windowId)).toEqual(['a'])
    );
    unmount();
    expect(fake.childListeners.size).toBe(0);
  });

  it('useCloseGuard asks the latest guard while mounted, under StrictMode', async () => {
    const fake = fakeTree();
    const { rerender, unmount } = renderHook(
      ({ dirty }: { dirty: boolean }) => useCloseGuard(fake.iwpc, () => !dirty),
      {
        initialProps: { dirty: true },
        wrapper: ({ children }: { children: ReactNode }) => (
          <StrictMode>{children}</StrictMode>
        )
      }
    );
    expect(fake.guards.size).toBe(1);
    expect(await fake.ask()).toBe(false);
    rerender({ dirty: false });
    expect(await fake.ask()).toBe(true);
    unmount();
    expect(fake.guards.size).toBe(0);
  });

  it('renders [] and undefined on the server, adding no guard', () => {
    const fake = fakeTree();
    function View() {
      const children = useChildren(fake.iwpc);
      const tree = useWindowTree(fake.iwpc);
      useCloseGuard(fake.iwpc, () => false);
      return (
        <p>{`${children.length} ${tree === undefined ? 'undefined' : 'tree'}`}</p>
      );
    }
    expect(renderToString(<View />)).toContain('0 undefined');
    expect(fake.guards.size).toBe(0);
  });
});
