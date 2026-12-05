import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { StrictMode, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import * as v from 'valibot';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useBus, useBusListener, useIwpc, useParent, usePeerState } from '.';
import { defineContract, implement } from '../contract';
import { createIwpc } from '../iwpc';
import type { Iwpc } from '../iwpc';
import type { Peer, PeerStatus, StateListener } from '../peer';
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
    const childPeer = parentIwpc.open('https://app.test/child/', {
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
